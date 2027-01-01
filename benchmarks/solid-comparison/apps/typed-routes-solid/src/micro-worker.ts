/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { bench, group, run } from "mitata";
import { int } from "@solidjs/router";
import {
  buildUrl,
  createRouter,
  defineRoute,
  evaluateRouteTarget,
  interceptFileRoutes,
  type FileRouteEntry,
} from "@skyjt/typed-routes-solid";
import { clearBuilderCache } from "@skyjt/typed-routes";
import * as v from "valibot";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateRouteSpecs, getScaleTestUrls } from "../../../fixtures/route-specs";
import { expectedParams, expectedSearch, urls } from "../../../fixtures/payloads";
import { extractMitataMetrics, JSON_RESULT_MARKER } from "../../../src/subprocess";

const appDir = resolve(import.meta.dir, "..");
const solidVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/solid-js/package.json"), "utf8"),
).version;
const routerVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/@skyjt/typed-routes-solid/package.json"), "utf8"),
).version;

const userParamsSchema = v.object({ id: v.number() });
const userSearchSchema = v.object({ tab: v.optional(v.string(), "overview") });
const itemsSearchSchema = v.object({
  category: v.optional(v.string(), "all"),
  limit: v.optional(v.number(), 50),
});
const issueParamsSchema = v.object({
  orgId: v.string(),
  projectId: v.string(),
  issueId: v.number(),
});
const issueSearchSchema = v.object({
  status: v.optional(v.string(), "open"),
  page: v.optional(v.number(), 1),
  sort: v.optional(v.picklist(["asc", "desc"]), "desc"),
});

const coreManifest = [
  { path: "/", page: true, $component: { require: () => ({ default: () => null }) } },
  { path: "/users/new", page: true, $component: { require: () => ({ default: () => null }) } },
  {
    path: "/users/:id",
    page: true,
    $$route: {
      require: () => ({ route: defineRoute({ params: userParamsSchema, search: userSearchSchema }) }),
    },
    $component: { require: () => ({ default: () => null }) },
  },
  {
    path: "/items",
    page: true,
    $$route: {
      require: () => ({ route: defineRoute({ search: itemsSearchSchema }) }),
    },
    $component: { require: () => ({ default: () => null }) },
  },
  {
    path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
    page: true,
    $$route: {
      require: () => ({ route: defineRoute({ params: issueParamsSchema, search: issueSearchSchema }) }),
    },
    $component: { require: () => ({ default: () => null }) },
  },
  { path: "/*rest", page: true, $component: { require: () => ({ default: () => null }) } },
] as const satisfies readonly FileRouteEntry[];

function buildRouterForScale(scale: number) {
  const specs = generateRouteSpecs(scale);
  const manifest: FileRouteEntry[] = specs.map((spec) => ({
    path: spec.pattern,
    page: true,
    ...(spec.id === "usersDetail"
      ? {
          $$route: {
            require: () => ({
              route: defineRoute({ params: userParamsSchema, search: userSearchSchema }),
            }),
          },
        }
      : {}),
    ...(spec.id === "items"
      ? {
          $$route: {
            require: () => ({
              route: defineRoute({ search: itemsSearchSchema }),
            }),
          },
        }
      : {}),
    ...(spec.id === "orgProjectIssue"
      ? {
          $$route: {
            require: () => ({
              route: defineRoute({ params: issueParamsSchema, search: issueSearchSchema }),
            }),
          },
        }
      : {}),
    $component: { require: () => ({ default: () => null }) },
  }));
  const routes = interceptFileRoutes(manifest).map((r, i) => {
    const spec = specs[i];
    if (spec.numberParams.length > 0) {
      const matchFilters: Record<string, typeof int> = {};
      for (const p of spec.numberParams) {
        matchFilters[p] = int;
      }
      return { ...r, matchFilters };
    }
    return r;
  });
  return createRouter<typeof manifest>({ routes });
}

const coreRouter = createRouter<typeof coreManifest>({
  routes: interceptFileRoutes(coreManifest),
});
const { paths } = coreRouter;

const router10 = buildRouterForScale(10);
const router50 = buildRouterForScale(50);
const router250 = buildRouterForScale(250);
const scaleUrls10 = getScaleTestUrls(generateRouteSpecs(10));
const scaleUrls50 = getScaleTestUrls(generateRouteSpecs(50));
const scaleUrls250 = getScaleTestUrls(generateRouteSpecs(250));

// --- Preflight correctness gate ---
const staticBuilt = paths.build("/users/new");
const singleBuilt = paths.build("/users/:id", { params: { id: 42 }, search: { tab: "settings" } });
const deepBuilt = paths.build("/orgs/:orgId/projects/:projectId/issues/:issueId", {
  params: { orgId: "acme", projectId: "web", issueId: 1024 },
  search: { status: "open", page: 3, sort: "desc" },
  hash: "comments",
});
const encodedBuilt = paths.build("/orgs/:orgId/projects/:projectId/issues/:issueId", {
  params: { orgId: "acme corp", projectId: "web+app", issueId: 77 },
  search: { status: "in progress", page: 1, sort: "asc" },
  hash: "sec-1",
});

if (staticBuilt !== "/users/new") {
  throw new Error(`Preflight static URL mismatch: ${staticBuilt}`);
}
if (singleBuilt !== "/users/42?tab=settings") {
  throw new Error(`Preflight single URL mismatch: ${singleBuilt}`);
}
if (deepBuilt !== urls.deepIssue) {
  throw new Error(`Preflight deep URL mismatch: ${deepBuilt} !== ${urls.deepIssue}`);
}
if (!encodedBuilt.startsWith("/orgs/acme%20corp/projects/web%2Bapp/issues/77?")) {
  throw new Error(`Preflight encoded URL mismatch: ${encodedBuilt}`);
}

const matchDetail = coreRouter.match(urls.userDetailPath);
if (!matchDetail.length || matchDetail[matchDetail.length - 1].params.id !== "42") {
  throw new Error(`Preflight match failed for ${urls.userDetailPath}`);
}

const [pValid, pErr] = evaluateRouteTarget("params", userParamsSchema, { id: "42" }, {
  rawParams: { id: "42" },
  rawSearch: {},
});
const [sValid, sErr] = evaluateRouteTarget("search", itemsSearchSchema, { category: "tools", limit: "50" }, {
  rawParams: {},
  rawSearch: { category: "tools", limit: "50" },
});
if (pErr || pValid?.id !== expectedParams.userDetail.id) {
  throw new Error(`Preflight params validation failed: ${JSON.stringify([pValid, pErr?.message])}`);
}
if (sErr || sValid?.category !== expectedSearch.items.category || sValid?.limit !== expectedSearch.items.limit) {
  throw new Error(`Preflight search validation failed: ${JSON.stringify([sValid, sErr?.message])}`);
}

let sink: unknown;

// 1. Typed URL Building
group("URL", () => {
  bench("url.static", () => {
    sink = paths.build("/users/new");
  });
  bench("url.single_dynamic", () => {
    sink = paths.build("/users/:id", { params: { id: 42 } });
  });
  bench("url.single_dynamic_search", () => {
    sink = paths.build("/users/:id", { params: { id: 42 }, search: { tab: "settings" } });
  });
  bench("url.deep_search_hash", () => {
    sink = paths.build("/orgs/:orgId/projects/:projectId/issues/:issueId", {
      params: { orgId: "acme", projectId: "web", issueId: 1024 },
      search: { status: "open", page: 3, sort: "desc" },
      hash: "comments",
    });
  });
  bench("url.encoded", () => {
    sink = paths.build("/orgs/:orgId/projects/:projectId/issues/:issueId", {
      params: { orgId: "acme corp", projectId: "web+app", issueId: 77 },
      search: { status: "in progress", page: 1, sort: "asc" },
      hash: "sec-1",
    });
  });
  bench("url.cold_build", () => {
    clearBuilderCache();
    sink = buildUrl("/cold/:orgId/items/:itemId", {
      params: { orgId: "acme", itemId: 99 },
    });
  });
});

// 2. Route Matching Scaling (N = 10, 50, 250)
group("Match", () => {
  bench("match.10.static_head", () => {
    sink = router10.match(scaleUrls10.staticHead);
  });
  bench("match.10.static_tail", () => {
    sink = router10.match(scaleUrls10.staticTail);
  });
  bench("match.10.deep_dynamic", () => {
    sink = router10.match(scaleUrls10.deepDynamic);
  });
  bench("match.10.static_sibling", () => {
    sink = router10.match(scaleUrls10.staticSibling);
  });
  bench("match.10.not_found", () => {
    sink = router10.match(scaleUrls10.notFound);
  });

  bench("match.50.static_head", () => {
    sink = router50.match(scaleUrls50.staticHead);
  });
  bench("match.50.static_tail", () => {
    sink = router50.match(scaleUrls50.staticTail);
  });
  bench("match.50.deep_dynamic", () => {
    sink = router50.match(scaleUrls50.deepDynamic);
  });
  bench("match.50.static_sibling", () => {
    sink = router50.match(scaleUrls50.staticSibling);
  });
  bench("match.50.not_found", () => {
    sink = router50.match(scaleUrls50.notFound);
  });

  bench("match.250.static_head", () => {
    sink = router250.match(scaleUrls250.staticHead);
  });
  bench("match.250.static_tail", () => {
    sink = router250.match(scaleUrls250.staticTail);
  });
  bench("match.250.deep_dynamic", () => {
    sink = router250.match(scaleUrls250.deepDynamic);
  });
  bench("match.250.static_sibling", () => {
    sink = router250.match(scaleUrls250.staticSibling);
  });
  bench("match.250.not_found", () => {
    sink = router250.match(scaleUrls250.notFound);
  });
});

// 3. Validation Pipeline
group("Validation", () => {
  bench("validate.valid_params_search", () => {
    const p = evaluateRouteTarget("params", userParamsSchema, { id: "42" }, {
      rawParams: { id: "42" },
      rawSearch: {},
    });
    const s = evaluateRouteTarget("search", itemsSearchSchema, { category: "tools", limit: "50" }, {
      rawParams: {},
      rawSearch: { category: "tools", limit: "50" },
    });
    sink = [p, s];
  });
  bench("validate.invalid_param", () => {
    sink = evaluateRouteTarget("params", userParamsSchema, { id: "invalid" }, {
      rawParams: { id: "invalid" },
      rawSearch: {},
    });
  });
  bench("validate.lazy_params_only", () => {
    sink = evaluateRouteTarget("params", userParamsSchema, { id: "42" }, {
      rawParams: { id: "42" },
      rawSearch: {},
    });
  });
});

const raw = await run({ format: "quiet" });
const metrics = extractMitataMetrics(raw);

if (sink === Symbol("never")) {
  console.log("unreachable");
}

console.log(
  `${JSON_RESULT_MARKER}${JSON.stringify({
    targetId: "typed-routes-solid",
    targetName: "@skyjt/typed-routes-solid (Solid 2)",
    solidVersion,
    routerVersion,
    preflightPassed: true,
    metrics,
  })}`,
);
