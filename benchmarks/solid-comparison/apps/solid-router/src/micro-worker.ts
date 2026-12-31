/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { bench, group, run } from "mitata";
import { createRouter, defineRoutes, int } from "@solidjs/router";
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
  readFileSync(resolve(appDir, "node_modules/@solidjs/router/package.json"), "utf8"),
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
  const routeDefs = specs.map((spec) => {
    const matchFilters: Record<string, typeof int> = {};
    for (const p of spec.numberParams) {
      matchFilters[p] = int;
    }
    return {
      path: spec.pattern,
      ...(Object.keys(matchFilters).length > 0 ? { matchFilters } : {}),
      ...(spec.id === "usersDetail" ? { search: userSearchSchema } : {}),
      ...(spec.id === "items" ? { search: itemsSearchSchema } : {}),
      ...(spec.id === "orgProjectIssue" ? { search: issueSearchSchema } : {}),
      component: () => null,
    };
  });
  return createRouter({ routes: routeDefs as any });
}

const coreRoutes = defineRoutes([
  { path: "/", component: () => null },
  { path: "/users/new", component: () => null },
  {
    path: "/users/:id",
    matchFilters: { id: int },
    search: userSearchSchema,
    component: () => null,
  },
  {
    path: "/items",
    search: itemsSearchSchema,
    component: () => null,
  },
  {
    path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
    matchFilters: { issueId: int },
    search: issueSearchSchema,
    component: () => null,
  },
  { path: "/*rest", component: () => null },
]);

const coreRouter = createRouter({ routes: coreRoutes });
const { paths } = coreRouter;

const router10 = buildRouterForScale(10);
const router50 = buildRouterForScale(50);
const router250 = buildRouterForScale(250);
const scaleUrls10 = getScaleTestUrls(generateRouteSpecs(10));
const scaleUrls50 = getScaleTestUrls(generateRouteSpecs(50));
const scaleUrls250 = getScaleTestUrls(generateRouteSpecs(250));

// --- Preflight correctness gate ---
const staticBuilt = paths.users.new();
const singleBuilt = paths.users(42)({ tab: "settings" });
const deepBuilt = paths.orgs("acme").projects("web").issues(1024)(
  { status: "open", page: 3, sort: "desc" },
  "comments",
);
const encodedBuilt = paths.orgs("acme corp").projects("web+app").issues(77)(
  { status: "in progress", page: 1, sort: "asc" },
  "sec-1",
);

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
const coercedItems = v.parse(itemsSearchSchema, { category: "tools", limit: "50" });
if (coercedItems.category !== expectedSearch.items.category || coercedItems.limit !== expectedSearch.items.limit) {
  throw new Error(`Preflight search coercion failed: ${JSON.stringify(coercedItems)}`);
}

const paramsValSchema = v.object({
  id: v.pipe(v.unknown(), v.transform(parseStrictInt), v.number()),
});
const validParamsOut = v.parse(paramsValSchema, { id: "42" });
if (validParamsOut.id !== expectedParams.userDetail.id) {
  throw new Error(`Preflight param coercion failed`);
}

let sink: unknown;

// 1. Typed URL Building
group("URL", () => {
  bench("url.static", () => {
    sink = paths.users.new();
  });
  bench("url.single_dynamic", () => {
    sink = paths.users(42)();
  });
  bench("url.single_dynamic_search", () => {
    sink = paths.users(42)({ tab: "settings" });
  });
  bench("url.deep_search_hash", () => {
    sink = paths.orgs("acme").projects("web").issues(1024)(
      { status: "open", page: 3, sort: "desc" },
      "comments",
    );
  });
  bench("url.encoded", () => {
    sink = paths.orgs("acme corp").projects("web+app").issues(77)(
      { status: "in progress", page: 1, sort: "asc" },
      "sec-1",
    );
  });
  bench("url.cold_build", () => {
    const r = createRouter({
      routes: defineRoutes([{ path: "/cold/:orgId/items/:itemId", component: () => null }]),
    });
    sink = r.paths.cold("acme").items(99)();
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
    const p = int("42") ? { id: Number("42") } : undefined;
    const s = itemsSearchSchema["~standard"].validate({ category: "tools", limit: "50" });
    sink = [p, s];
  });
  bench("validate.invalid_param", () => {
    const ok = int("invalid");
    sink = ok ? { id: Number("invalid") } : null;
  });
  bench("validate.lazy_params_only", () => {
    // Solid 2 native runs matchFilter eagerly and only invokes search schema when useSearchParams(path) is read
    sink = int("42") ? { id: Number("42") } : null;
  });
});

const raw = await run({ format: "quiet" });
const metrics = extractMitataMetrics(raw);

if (sink === Symbol("never")) {
  console.log("unreachable");
}

console.log(
  `${JSON_RESULT_MARKER}${JSON.stringify({
    targetId: "solid-router",
    targetName: "Solid 2 Native (@solidjs/router)",
    solidVersion,
    routerVersion,
    preflightPassed: true,
    metrics,
  })}`,
);
