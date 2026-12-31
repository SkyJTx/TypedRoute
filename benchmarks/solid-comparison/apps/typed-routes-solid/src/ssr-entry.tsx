/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { For, Show } from "solid-js";
import { renderToStream, renderToString } from "@solidjs/web";
import {
  createRouter,
  defineRoute,
  interceptFileRoutes,
  type FileRouteEntry,
} from "@skyjt/typed-routes-solid";
import * as v from "valibot";
import { navLinkIds, ssrMarkers, urls } from "../../../fixtures/payloads";

const routeManifestTypes = [
  { path: "/", page: true },
  { path: "/users/new", page: true },
  { path: "/users/:id", page: true },
  { path: "/items", page: true },
  { path: "/orgs/:orgId/projects/:projectId/issues/:issueId", page: true },
  { path: "/*rest", page: true },
] as const;

const userRoute = defineRoute({
  params: v.object({ id: v.number() }),
  search: v.object({ tab: v.optional(v.string(), "overview") }),
});
const itemsRoute = defineRoute({
  search: v.object({
    category: v.optional(v.string(), "all"),
    limit: v.optional(v.number(), 50),
  }),
});
const issueRoute = defineRoute({
  params: v.object({
    orgId: v.string(),
    projectId: v.string(),
    issueId: v.number(),
  }),
  search: v.object({
    status: v.optional(v.string(), "open"),
    page: v.optional(v.number(), 1),
    sort: v.optional(v.picklist(["asc", "desc"]), "desc"),
  }),
});
const rawUserRoute = defineRoute({});
const rawItemsRoute = defineRoute({});
const rawIssueRoute = defineRoute({});

function createRawRouter() {
  let LinkComp!: any;
  const manifest: FileRouteEntry[] = [
    {
      path: "/",
      page: true,
      $component: {
        require: () => ({
          default: () => (
            <main>
              <h1>{ssrMarkers.home}</h1>
              <nav>
                <For each={navLinkIds}>
                  {(id) => (
                    <LinkComp to="/users/:id" params={{ id }} search={{ tab: "overview" }}>
                      User {id}
                    </LinkComp>
                  )}
                </For>
              </nav>
            </main>
          ),
        }),
      },
    },
    {
      path: "/users/new",
      page: true,
      $component: { require: () => ({ default: () => <main><h1>{ssrMarkers.usersNew}</h1></main> }) },
    },
    {
      path: "/users/:id",
      page: true,
      $$route: { require: () => ({ route: rawUserRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [params] = rawUserRoute.useParams();
            const [search] = rawUserRoute.useSearch();
            const p = () => (params() ?? {}) as Record<string, string | undefined>;
            const s = () => (search() ?? {}) as Record<string, string | undefined>;
            return (
              <main>
                <h1>User Profile #{p().id}</h1>
                <p>Tab: {s().tab ?? "overview"}</p>
              </main>
            );
          },
        }),
      },
    },
    {
      path: "/items",
      page: true,
      $$route: { require: () => ({ route: rawItemsRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [search] = rawItemsRoute.useSearch();
            const s = () => (search() ?? {}) as Record<string, string | undefined>;
            return (
              <main>
                <p>Category: {s().category ?? "all"}</p>
                <p>Limit: {s().limit ?? "50"}</p>
              </main>
            );
          },
        }),
      },
    },
    {
      path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
      page: true,
      $$route: { require: () => ({ route: rawIssueRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [params] = rawIssueRoute.useParams();
            const [search] = rawIssueRoute.useSearch();
            const p = () => (params() ?? {}) as Record<string, string | undefined>;
            const s = () => (search() ?? {}) as Record<string, string | undefined>;
            return (
              <main>
                <h1>Issue #{p().issueId}</h1>
                <p>{p().orgId}/{p().projectId}</p>
                <p>Status: {s().status ?? "open"}</p>
              </main>
            );
          },
        }),
      },
    },
    {
      path: "/*rest",
      page: true,
      $component: { require: () => ({ default: () => <main><h1>{ssrMarkers.userDetailInvalid}</h1></main> }) },
    },
  ];
  const created = createRouter<typeof routeManifestTypes>({
    routes: interceptFileRoutes(manifest),
  });
  LinkComp = created.Link;
  return created.Router;
}

function createValidatedRouter() {
  let LinkComp!: any;
  const manifest: FileRouteEntry[] = [
    {
      path: "/",
      page: true,
      $component: {
        require: () => ({
          default: () => (
            <main>
              <h1>{ssrMarkers.home}</h1>
              <nav>
                <For each={navLinkIds}>
                  {(id) => (
                    <LinkComp to="/users/:id" params={{ id }} search={{ tab: "overview" }}>
                      User {id}
                    </LinkComp>
                  )}
                </For>
              </nav>
            </main>
          ),
        }),
      },
    },
    {
      path: "/users/new",
      page: true,
      $component: { require: () => ({ default: () => <main><h1>{ssrMarkers.usersNew}</h1></main> }) },
    },
    {
      path: "/users/:id",
      page: true,
      $$route: { require: () => ({ route: userRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [params, paramsError] = userRoute.useParams();
            const [search] = userRoute.useSearch();
            return (
              <Show
                when={params()}
                fallback={
                  <main>
                    <h1>{ssrMarkers.userDetailInvalid}</h1>
                    <p>{paramsError()?.rawParams.id}</p>
                  </main>
                }
              >
                {(valid) => (
                  <main>
                    <h1>User Profile #{valid().id}</h1>
                    <p>Tab: {search()?.tab}</p>
                  </main>
                )}
              </Show>
            );
          },
        }),
      },
    },
    {
      path: "/items",
      page: true,
      $$route: { require: () => ({ route: itemsRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [search] = itemsRoute.useSearch();
            return (
              <Show when={search()} fallback={<main>Invalid Items</main>}>
                {(valid) => (
                  <main>
                    <p>Category: {valid().category}</p>
                    <p>Limit: {valid().limit}</p>
                  </main>
                )}
              </Show>
            );
          },
        }),
      },
    },
    {
      path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
      page: true,
      $$route: { require: () => ({ route: issueRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [params] = issueRoute.useParams();
            const [search] = issueRoute.useSearch();
            return (
              <Show when={params()} fallback={<main>Invalid Issue</main>}>
                {(valid) => (
                  <main>
                    <h1>Issue #{valid().issueId}</h1>
                    <p>{valid().orgId}/{valid().projectId}</p>
                    <p>Status: {search()?.status}</p>
                  </main>
                )}
              </Show>
            );
          },
        }),
      },
    },
    {
      path: "/*rest",
      page: true,
      $component: { require: () => ({ default: () => <main><h1>{ssrMarkers.userDetailInvalid}</h1></main> }) },
    },
  ];
  const created = createRouter<typeof routeManifestTypes>({
    routes: interceptFileRoutes(manifest),
  });
  LinkComp = created.Link;
  return created.Router;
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
