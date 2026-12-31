/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import * as v from "valibot";
import {
  bunAdapter,
  createMiddleware,
  defineRoute,
  json,
  type MiddlewareRouteEntry,
} from "@skyjt/typed-routes-solid";
import { renderPageSync } from "../dist/server/ssr-entry.js";

const port = Number(process.env.PORT || 3404);
const host = "127.0.0.1";
const mode = (process.env.BENCH_MODE as "raw" | "validated" | "fullstack") || "validated";
const ssrMode: "raw" | "validated" = mode === "raw" ? "raw" : "validated";

const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8" };

const healthRoute = defineRoute({});
const getHealth = healthRoute.handler(() => json({ status: "ok" }));

const apiUserRoute = defineRoute({
  params: v.object({ id: v.number() }),
});
const getApiUser = apiUserRoute.handler((event) =>
  json({ id: event.params.id, name: `User ${event.params.id}` }),
);

const apiItemsRoute = defineRoute({
  search: v.object({
    category: v.optional(v.string(), "all"),
    limit: v.optional(v.number(), 50),
  }),
});
const getApiItems = apiItemsRoute.handler((event) =>
  json({ category: event.search.category, limit: event.search.limit, items: [1, 2, 3] }),
);

const apiUsersPostRoute = defineRoute({});
const postApiUser = apiUsersPostRoute.handler(
  {
    body: v.object({
      name: v.string(),
      role: v.string(),
    }),
  },
  (event) => json({ id: "101", ...event.body }),
);

const apiRoutes: MiddlewareRouteEntry[] = [
  {
    path: "/api/health",
    $$route: { require: () => ({ route: healthRoute }) },
    $GET: { require: () => ({ GET: getHealth }) },
  },
  {
    path: "/api/users/:id",
    $$route: { require: () => ({ route: apiUserRoute }) },
    $GET: { require: () => ({ GET: getApiUser }) },
  },
  {
    path: "/api/items",
    $$route: { require: () => ({ route: apiItemsRoute }) },
    $GET: { require: () => ({ GET: getApiItems }) },
  },
  {
    path: "/api/users",
    $$route: { require: () => ({ route: apiUsersPostRoute }) },
    $POST: { require: () => ({ POST: postApiUser }) },
  },
];

const middleware = mode === "fullstack"
  ? createMiddleware(apiRoutes, { adapter: bunAdapter })
  : null;

function renderSsrResponse(req: Request): Response {
  const url = new URL(req.url);
  const html = renderPageSync(url.pathname + url.search, ssrMode);
  return new Response(html, { status: 200, headers: HTML_HEADERS });
}

export default {
  port,
  hostname: host,
  fetch(req: Request): Response | Promise<Response> {
    if (middleware) {
      return middleware(req, () => renderSsrResponse(req));
    }
    return renderSsrResponse(req);
  },
};
