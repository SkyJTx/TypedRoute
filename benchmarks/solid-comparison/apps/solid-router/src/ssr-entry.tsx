/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { For } from "solid-js";
import { renderToStream, renderToString } from "@solidjs/web";
import {
  createRouter,
  defineRoutes,
  int,
  useParams,
  useSearchParams,
} from "@solidjs/router";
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

function createRawRouter() {
  const Router = createRouter({
    routes: defineRoutes([
      {
        path: "/",
        component: () => (
          <main>
            <h1>{ssrMarkers.home}</h1>
            <nav>
              <For each={navLinkIds}>
                {(id) => <a href={Router.paths.users(id)({ tab: "overview" })}>User {id}</a>}
              </For>
            </nav>
          </main>
        ),
      },
      { path: "/users/new", component: () => <main><h1>{ssrMarkers.usersNew}</h1></main> },
      {
        path: "/users/:id",
        component: () => {
          const params = useParams<{ id: string }>();
          const [search] = useSearchParams();
          return (
            <main>
              <h1>User Profile #{params.id}</h1>
              <p>Tab: {search.tab ?? "overview"}</p>
            </main>
          );
        },
      },
      {
        path: "/items",
        component: () => {
          const [search] = useSearchParams();
          return (
            <main>
              <p>Category: {search.category ?? "all"}</p>
              <p>Limit: {search.limit ?? "50"}</p>
            </main>
          );
        },
      },
      {
        path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
        component: () => {
          const params = useParams<{ orgId: string; projectId: string; issueId: string }>();
          const [search] = useSearchParams();
          return (
            <main>
              <h1>Issue #{params.issueId}</h1>
              <p>{params.orgId}/{params.projectId}</p>
              <p>Status: {search.status ?? "open"}</p>
            </main>
          );
        },
      },
      {
        path: "/*rest",
        component: () => <main><h1>{ssrMarkers.userDetailInvalid}</h1></main>,
      },
    ]),
  });
  return Router;
}

function createValidatedRouter() {
  const Router = createRouter({
    routes: defineRoutes([
      {
        path: "/",
        component: () => (
          <main>
            <h1>{ssrMarkers.home}</h1>
            <nav>
              <For each={navLinkIds}>
                {(id) => <a href={Router.paths.users(id)({ tab: "overview" })}>User {id}</a>}
              </For>
            </nav>
          </main>
        ),
      },
      { path: "/users/new", component: () => <main><h1>{ssrMarkers.usersNew}</h1></main> },
      {
        path: "/users/:id",
        matchFilters: { id: int },
        search: userSearchSchema,
        component: () => {
          const params = useParams<{ id: string }>();
          const [search] = useSearchParams(Router.paths.users(1));
          const id = () => Number(params.id);
          return (
            <main>
              <h1>User Profile #{id()}</h1>
              <p>Tab: {search.tab}</p>
            </main>
          );
        },
      },
      {
        path: "/items",
        search: itemsSearchSchema,
        component: () => {
          const [search] = useSearchParams(Router.paths.items);
          return (
            <main>
              <p>Category: {search.category}</p>
              <p>Limit: {search.limit}</p>
            </main>
          );
        },
      },
      {
        path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
        matchFilters: { issueId: int },
        search: issueSearchSchema,
        component: () => {
          const params = useParams<{ orgId: string; projectId: string; issueId: string }>();
          const [search] = useSearchParams();
          const issueId = () => Number(params.issueId);
          return (
            <main>
              <h1>Issue #{issueId()}</h1>
              <p>{params.orgId}/{params.projectId}</p>
              <p>Status: {String(search.status ?? "open")}</p>
            </main>
          );
        },
      },
      {
        path: "/*rest",
        component: () => <main><h1>{ssrMarkers.userDetailInvalid}</h1></main>,
      },
    ]),
  });
  return Router;
}

const RawRouter = createRawRouter();
const ValidatedRouter = createValidatedRouter();

export const asyncApiLabel = "await renderToStream";

export function renderPageSync(url: string, mode: "raw" | "validated" = "validated"): string {
  const R = mode === "raw" ? RawRouter : ValidatedRouter;
  return renderToString(() => <R url={url}>{(props) => props.children}</R>);
}

export async function renderPageAsync(
  url: string,
  mode: "raw" | "validated" = "validated",
): Promise<string> {
  const R = mode === "raw" ? RawRouter : ValidatedRouter;
  return await renderToStream(() => <R url={url}>{(props) => props.children}</R>);
}

export function runSsrPreflight(mode: "raw" | "validated" = "validated"): void {
  const stripComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");
  const home = stripComments(renderPageSync(urls.home, mode));
  if (!home.includes(ssrMarkers.home)) {
    throw new Error(`SSR preflight failed for home: ${home}`);
  }
  const detail = stripComments(renderPageSync(urls.userDetail, mode));
  if (!detail.includes(ssrMarkers.userDetail) || !detail.includes(ssrMarkers.userDetailTab)) {
    throw new Error(`SSR preflight failed for userDetail: ${detail}`);
  }
  const deep = stripComments(renderPageSync(urls.deepIssueNoHash, mode));
  if (!deep.includes(ssrMarkers.deepIssue) || !deep.includes(ssrMarkers.deepIssueOrg)) {
    throw new Error(`SSR preflight failed for deepIssue: ${deep}`);
  }
  const invalid = stripComments(renderPageSync(urls.userDetailInvalid, mode));
  if (!invalid.includes(ssrMarkers.userDetailInvalid)) {
    throw new Error(`SSR preflight failed for invalid param: ${invalid}`);
  }
  const items = stripComments(renderPageSync(urls.items, mode));
  if (!items.includes(ssrMarkers.items) || !items.includes(ssrMarkers.itemsLimit)) {
    throw new Error(`SSR preflight failed for items: ${items}`);
  }
}
