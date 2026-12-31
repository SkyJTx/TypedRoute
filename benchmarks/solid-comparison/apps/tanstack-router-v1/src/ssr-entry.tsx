/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { For } from "solid-js";
import { renderToString, renderToStringAsync } from "solid-js/web";
import {
  Link,
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/solid-router";
import * as v from "valibot";
import { navLinkIds, parseStrictInt, ssrMarkers, urls } from "../../../fixtures/payloads";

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

function buildRawRouteTree() {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const home = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <main>
        <h1>{ssrMarkers.home}</h1>
        <nav>
          <For each={navLinkIds}>
            {(id) => (
              <Link to="/users/$id" params={{ id: String(id) }} search={{ tab: "overview" } as any}>
                User {id}
              </Link>
            )}
          </For>
        </nav>
      </main>
    ),
  });
  const usersNew = createRoute({
    getParentRoute: () => rootRoute,
    path: "/users/new",
    component: () => <main><h1>{ssrMarkers.usersNew}</h1></main>,
  });
  const userDetail = createRoute({
    getParentRoute: () => rootRoute,
    path: "/users/$id",
    component: () => {
      const params = userDetail.useParams();
      const search = userDetail.useSearch() as () => Record<string, string | undefined>;
      return (
        <main>
          <h1>User Profile #{params().id}</h1>
          <p>Tab: {search().tab ?? "overview"}</p>
        </main>
      );
    },
  });
  const items = createRoute({
    getParentRoute: () => rootRoute,
    path: "/items",
    component: () => {
      const search = items.useSearch() as () => Record<string, string | undefined>;
      return (
        <main>
          <p>Category: {search().category ?? "all"}</p>
          <p>Limit: {search().limit ?? "50"}</p>
        </main>
      );
    },
  });
  const issue = createRoute({
    getParentRoute: () => rootRoute,
    path: "/orgs/$orgId/projects/$projectId/issues/$issueId",
    component: () => {
      const params = issue.useParams();
      const search = issue.useSearch() as () => Record<string, string | undefined>;
      return (
        <main>
          <h1>Issue #{params().issueId}</h1>
          <p>{params().orgId}/{params().projectId}</p>
          <p>Status: {search().status ?? "open"}</p>
        </main>
      );
    },
  });
  const catchAll = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$",
    component: () => <main><h1>{ssrMarkers.userDetailInvalid}</h1></main>,
  });
  return rootRoute.addChildren([home, usersNew, userDetail, items, issue, catchAll]);
}

function buildValidatedRouteTree() {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const home = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <main>
        <h1>{ssrMarkers.home}</h1>
        <nav>
          <For each={navLinkIds}>
            {(id) => (
              <Link to="/users/$id" params={{ id }} search={{ tab: "overview" }}>
                User {id}
              </Link>
            )}
          </For>
        </nav>
      </main>
    ),
  });
  const usersNew = createRoute({
    getParentRoute: () => rootRoute,
    path: "/users/new",
    component: () => <main><h1>{ssrMarkers.usersNew}</h1></main>,
  });
  const userDetail = createRoute({
    getParentRoute: () => rootRoute,
    path: "/users/$id",
    params: {
      parse: (raw) => ({ id: parseStrictInt(raw.id) }),
      stringify: ({ id }) => ({ id: String(id) }),
    },
    validateSearch: userSearchSchema,
    errorComponent: ({ error }) => <main><h1>{ssrMarkers.userDetailInvalid}</h1><p>{error.message}</p></main>,
    component: () => {
      const params = userDetail.useParams();
      const search = userDetail.useSearch();
      return (
        <main>
          <h1>User Profile #{params().id}</h1>
          <p>Tab: {search().tab}</p>
        </main>
      );
    },
  });
  const items = createRoute({
    getParentRoute: () => rootRoute,
    path: "/items",
    validateSearch: itemsSearchSchema,
    errorComponent: () => <main>Invalid Items</main>,
    component: () => {
      const search = items.useSearch();
      return (
        <main>
          <p>Category: {search().category}</p>
          <p>Limit: {search().limit}</p>
        </main>
      );
    },
  });
  const issue = createRoute({
    getParentRoute: () => rootRoute,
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
    errorComponent: () => <main>Invalid Issue</main>,
    component: () => {
      const params = issue.useParams();
      const search = issue.useSearch();
      return (
        <main>
          <h1>Issue #{params().issueId}</h1>
          <p>{params().orgId}/{params().projectId}</p>
          <p>Status: {search().status}</p>
        </main>
      );
    },
  });
  const catchAll = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$",
    component: () => <main><h1>{ssrMarkers.userDetailInvalid}</h1></main>,
  });
  return rootRoute.addChildren([home, usersNew, userDetail, items, issue, catchAll]);
}

const rawRouteTree = buildRawRouteTree();
const validatedRouteTree = buildValidatedRouteTree();

export const asyncApiLabel = "renderToStringAsync";

export async function renderPageSync(
  url: string,
  mode: "raw" | "validated" = "validated",
): Promise<string> {
  const history = createMemoryHistory({ initialEntries: [url] });
  const router = createRouter({
    routeTree: mode === "raw" ? rawRouteTree : validatedRouteTree,
    history,
    isServer: true,
  });
  try {
    await router.load();
    return renderToString(() => <RouterProvider router={router} />);
  } finally {
    history.destroy();
  }
}

export async function renderPageAsync(
  url: string,
  mode: "raw" | "validated" = "validated",
): Promise<string> {
  const history = createMemoryHistory({ initialEntries: [url] });
  const router = createRouter({
    routeTree: mode === "raw" ? rawRouteTree : validatedRouteTree,
    history,
    isServer: true,
  });
  try {
    await router.load();
    return await renderToStringAsync(() => <RouterProvider router={router} />);
  } finally {
    history.destroy();
  }
}

export async function runSsrPreflight(mode: "raw" | "validated" = "validated"): Promise<void> {
  const stripComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");
  const home = stripComments(await renderPageSync(urls.home, mode));
  if (!home.includes(ssrMarkers.home)) {
    throw new Error(`SSR preflight failed for home: ${home}`);
  }
  const detail = stripComments(await renderPageSync(urls.userDetail, mode));
  if (!detail.includes(ssrMarkers.userDetail) || !detail.includes(ssrMarkers.userDetailTab)) {
    throw new Error(`SSR preflight failed for userDetail: ${detail}`);
  }
  const deep = stripComments(await renderPageSync(urls.deepIssueNoHash, mode));
  if (!deep.includes(ssrMarkers.deepIssue) || !deep.includes(ssrMarkers.deepIssueOrg)) {
    throw new Error(`SSR preflight failed for deepIssue: ${deep}`);
  }
  const invalid = stripComments(await renderPageSync(urls.userDetailInvalid, mode));
  if (!invalid.includes(ssrMarkers.userDetailInvalid)) {
    throw new Error(`SSR preflight failed for invalid param: ${invalid}`);
  }
  const items = stripComments(await renderPageSync(urls.items, mode));
  if (!items.includes(ssrMarkers.items) || !items.includes(ssrMarkers.itemsLimit)) {
    throw new Error(`SSR preflight failed for items: ${items}`);
  }
}
