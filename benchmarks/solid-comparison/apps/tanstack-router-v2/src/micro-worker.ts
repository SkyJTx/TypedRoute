/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { bench, group, run } from "mitata";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "../dist/server/router-api.js";
import * as v from "valibot";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateRouteSpecs, getScaleTestUrls } from "../../../fixtures/route-specs";
import { expectedParams, expectedSearch, parseStrictInt, urls } from "../../../fixtures/payloads";
import { extractMitataMetrics, JSON_RESULT_MARKER } from "../../../src/subprocess";

const appDir = resolve(import.meta.dir, "..");
const solidVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/solid-js/package.json"), "utf8"),
).version;
const routerVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/@tanstack/solid-router/package.json"), "utf8"),
).version;

const userSearchSchema = v.object({
  tab: v.optional(v.string(), "overview"),
});
const itemsSearchSchema = v.object({
  category: v.optional(v.string(), "all"),
  limit: v.optional(v.pipe(v.unknown(), v.transform(parseStrictInt), v.number()), 50),
});
const issueSearchSchema = v.object({
  status: v.optional(v.string(), "open"),
  page: v.optional(v.pipe(v.unknown(), v.transform(parseStrictInt), v.number()), 1),
  sort: v.optional(v.picklist(["asc", "desc"]), "desc"),
});

function buildRouterForScale(scale: number) {
  const specs = generateRouteSpecs(scale);
  const rootRoute = createRootRoute({});
  const children = specs.map((spec) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: spec.tanstackPattern,
      ...(spec.numberParams.length > 0
        ? {
            params: {
              parse: (raw: Record<string, string>) => {
                const out: Record<string, unknown> = { ...raw };
                for (const p of spec.numberParams) {
                  out[p] = parseStrictInt(raw[p]);
                }
                return out;
              },
              stringify: (parsed: Record<string, unknown>) => {
                const out: Record<string, string> = {};
                for (const k of Object.keys(parsed)) {
                  out[k] = String(parsed[k]);
                }
                return out;
              },
            },
          }
        : {}),
      ...(spec.id === "usersDetail" ? { validateSearch: userSearchSchema } : {}),
      ...(spec.id === "items" ? { validateSearch: itemsSearchSchema } : {}),
      ...(spec.id === "orgProjectIssue" ? { validateSearch: issueSearchSchema } : {}),
    }),
  );
  const routeTree = rootRoute.addChildren(children);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const coreRoot = createRootRoute({});
const coreHome = createRoute({ getParentRoute: () => coreRoot, path: "/" });
const coreUsersNew = createRoute({ getParentRoute: () => coreRoot, path: "/users/new" });
const coreUsersDetail = createRoute({
  getParentRoute: () => coreRoot,
  path: "/users/$id",
  params: {
    parse: (raw) => ({ id: parseStrictInt(raw.id) }),
    stringify: ({ id }) => ({ id: String(id) }),
  },
  validateSearch: userSearchSchema,
});
const coreItems = createRoute({
  getParentRoute: () => coreRoot,
  path: "/items",
  validateSearch: itemsSearchSchema,
});
const coreIssue = createRoute({
  getParentRoute: () => coreRoot,
  path: "/orgs/$orgId/projects/$projectId/issues/$issueId",
  params: {
    parse: (raw) => ({
      orgId: raw.orgId,
      projectId: raw.projectId,
      issueId: parseStrictInt(raw.issueId),
    }),
    stringify: (p) => ({
      orgId: p.orgId,
      projectId: p.projectId,
      issueId: String(p.issueId),
    }),
  },
  validateSearch: issueSearchSchema,
});
const coreCatchAll = createRoute({ getParentRoute: () => coreRoot, path: "/$" });

const coreTree = coreRoot.addChildren([
  coreHome,
  coreUsersNew,
  coreUsersDetail,
  coreItems,
  coreIssue,
  coreCatchAll,
]);
const coreRouter = createRouter({
  routeTree: coreTree,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const router10 = buildRouterForScale(10);
const router50 = buildRouterForScale(50);
const router250 = buildRouterForScale(250);
const scaleUrls10 = getScaleTestUrls(generateRouteSpecs(10));
const scaleUrls50 = getScaleTestUrls(generateRouteSpecs(50));
const scaleUrls250 = getScaleTestUrls(generateRouteSpecs(250));

// --- Preflight correctness gate ---
const staticBuilt = coreRouter.buildLocation({ to: "/users/new" }).href;
const singleBuilt = coreRouter.buildLocation({
  to: "/users/$id",
  params: { id: 42 },
  search: { tab: "settings" },
}).href;
const deepBuilt = coreRouter.buildLocation({
  to: "/orgs/$orgId/projects/$projectId/issues/$issueId",
  params: { orgId: "acme", projectId: "web", issueId: 1024 },
  search: { status: "open", page: 3, sort: "desc" },
  hash: "comments",
}).href;
const encodedBuilt = coreRouter.buildLocation({
  to: "/orgs/$orgId/projects/$projectId/issues/$issueId",
  params: { orgId: "acme corp", projectId: "web+app", issueId: 77 },
  search: { status: "in progress", page: 1, sort: "asc" },
  hash: "sec-1",
}).href;

if (staticBuilt !== "/users/new") {
  throw new Error(`Preflight static URL mismatch: ${staticBuilt}`);
}
if (singleBuilt !== "/users/42?tab=settings") {
  throw new Error(`Preflight single URL mismatch: ${singleBuilt}`);
}
if (!deepBuilt.startsWith("/orgs/acme/projects/web/issues/1024?") || !deepBuilt.endsWith("#comments")) {
  throw new Error(`Preflight deep URL mismatch: ${deepBuilt}`);
}
if (!encodedBuilt.startsWith("/orgs/acme%20corp/projects/web%2Bapp/issues/77?")) {
  throw new Error(`Preflight encoded URL mismatch: ${encodedBuilt}`);
}

const matchesDetail = coreRouter.matchRoutes(urls.userDetailPath, { tab: "settings" });
const lastMatch = matchesDetail[matchesDetail.length - 1];
if (!lastMatch || (lastMatch.params as any).id !== expectedParams.userDetail.id) {
  throw new Error(`Preflight match failed for ${urls.userDetailPath}: ${JSON.stringify(lastMatch?.params)}`);
}
const matchesItems = coreRouter.matchRoutes("/items", { category: "tools", limit: 50 });
const itemsMatch = matchesItems[matchesItems.length - 1];
if (
  !itemsMatch ||
  (itemsMatch.search as any).category !== expectedSearch.items.category ||
  (itemsMatch.search as any).limit !== expectedSearch.items.limit
) {
  throw new Error(`Preflight search validation failed: ${JSON.stringify(itemsMatch?.search)}`);
}

let sink: unknown;

// 1. Typed URL Building
group("URL", () => {
  bench("url.static", () => {
    sink = coreRouter.buildLocation({ to: "/users/new" }).href;
  });
  bench("url.single_dynamic", () => {
    sink = coreRouter.buildLocation({ to: "/users/$id", params: { id: 42 } }).href;
  });
  bench("url.single_dynamic_search", () => {
    sink = coreRouter.buildLocation({
      to: "/users/$id",
      params: { id: 42 },
      search: { tab: "settings" },
    }).href;
  });
  bench("url.deep_search_hash", () => {
    sink = coreRouter.buildLocation({
      to: "/orgs/$orgId/projects/$projectId/issues/$issueId",
      params: { orgId: "acme", projectId: "web", issueId: 1024 },
      search: { status: "open", page: 3, sort: "desc" },
      hash: "comments",
    }).href;
  });
  bench("url.encoded", () => {
    sink = coreRouter.buildLocation({
      to: "/orgs/$orgId/projects/$projectId/issues/$issueId",
      params: { orgId: "acme corp", projectId: "web+app", issueId: 77 },
      search: { status: "in progress", page: 1, sort: "asc" },
      hash: "sec-1",
    }).href;
  });
  bench("url.cold_build", () => {
    const rRoot = createRootRoute({});
    const rChild = createRoute({ getParentRoute: () => rRoot, path: "/cold/$orgId/items/$itemId" });
    const r = createRouter({
      routeTree: rRoot.addChildren([rChild]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    sink = r.buildLocation({
      to: "/cold/$orgId/items/$itemId",
      params: { orgId: "acme", itemId: "99" },
    }).href;
  });
});

// 2. Route Matching Scaling (N = 10, 50, 250)
group("Match", () => {
  bench("match.10.static_head", () => {
    sink = router10.matchRoutes(scaleUrls10.staticHead, {});
  });
  bench("match.10.static_tail", () => {
    sink = router10.matchRoutes(scaleUrls10.staticTail, {});
  });
  bench("match.10.deep_dynamic", () => {
    sink = router10.matchRoutes(scaleUrls10.deepDynamic, {});
  });
  bench("match.10.static_sibling", () => {
    sink = router10.matchRoutes(scaleUrls10.staticSibling, {});
  });
  bench("match.10.not_found", () => {
    sink = router10.matchRoutes(scaleUrls10.notFound, {});
  });

  bench("match.50.static_head", () => {
    sink = router50.matchRoutes(scaleUrls50.staticHead, {});
  });
  bench("match.50.static_tail", () => {
    sink = router50.matchRoutes(scaleUrls50.staticTail, {});
  });
  bench("match.50.deep_dynamic", () => {
    sink = router50.matchRoutes(scaleUrls50.deepDynamic, {});
  });
  bench("match.50.static_sibling", () => {
    sink = router50.matchRoutes(scaleUrls50.staticSibling, {});
  });
  bench("match.50.not_found", () => {
    sink = router50.matchRoutes(scaleUrls50.notFound, {});
  });

  bench("match.250.static_head", () => {
    sink = router250.matchRoutes(scaleUrls250.staticHead, {});
  });
  bench("match.250.static_tail", () => {
    sink = router250.matchRoutes(scaleUrls250.staticTail, {});
  });
  bench("match.250.deep_dynamic", () => {
    sink = router250.matchRoutes(scaleUrls250.deepDynamic, {});
  });
  bench("match.250.static_sibling", () => {
    sink = router250.matchRoutes(scaleUrls250.staticSibling, {});
  });
  bench("match.250.not_found", () => {
    sink = router250.matchRoutes(scaleUrls250.notFound, {});
  });
});

// 3. Validation Pipeline
group("Validation", () => {
  bench("validate.valid_params_search", () => {
    const m = coreRouter.matchRoutes("/users/42", { tab: "settings" });
    const s = itemsSearchSchema["~standard"].validate({ category: "tools", limit: "50" });
    sink = [m[m.length - 1].params, s];
  });
  bench("validate.invalid_param", () => {
    try {
      sink = parseStrictInt("invalid");
    } catch (e) {
      sink = e;
    }
  });
  bench("validate.lazy_params_only", () => {
    // TanStack runs both params.parse and validateSearch eagerly during matchRoutes
    sink = coreRouter.matchRoutes("/users/42", { tab: "settings" })[1].params;
  });
});

const raw = await run({ format: "quiet" });
const metrics = extractMitataMetrics(raw);

if (sink === Symbol("never")) {
  console.log("unreachable");
}

console.log(
  `${JSON_RESULT_MARKER}${JSON.stringify({
    targetId: "tanstack-router-v2",
    targetName: "TanStack Router v2 RC (Solid 2)",
    solidVersion,
    routerVersion,
    preflightPassed: true,
    metrics,
  })}`,
);
