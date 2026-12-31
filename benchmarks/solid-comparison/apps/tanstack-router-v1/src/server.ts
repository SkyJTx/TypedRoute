/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { Hono } from "hono";
import * as v from "valibot";
import { parseStrictInt } from "../../../fixtures/payloads";
import { renderPageSync } from "../dist/server/ssr-entry.js";

const port = Number(process.env.PORT || 3403);
const host = "127.0.0.1";
const mode = (process.env.BENCH_MODE as "raw" | "validated" | "fullstack") || "validated";
const ssrMode: "raw" | "validated" = mode === "raw" ? "raw" : "validated";

const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8" };

const itemsQuerySchema = v.object({
  category: v.optional(v.string(), "all"),
  limit: v.optional(v.pipe(v.unknown(), v.transform(parseStrictInt), v.number()), 50),
});
const createUserBodySchema = v.object({
  name: v.string(),
  role: v.string(),
});

function createFullstackApp() {
  const app = new Hono();
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.get("/api/users/:id", (c) => {
    const id = parseStrictInt(c.req.param("id"));
    return c.json({ id, name: `User ${id}` });
  });
  app.get("/api/items", (c) => {
    const parsed = v.parse(itemsQuerySchema, c.req.query());
    return c.json({ category: parsed.category, limit: parsed.limit, items: [1, 2, 3] });
  });
  app.post("/api/users", async (c) => {
    const body = v.parse(createUserBodySchema, await c.req.json());
    return c.json({ id: "101", ...body });
  });
  app.get("*", async (c) => {
    const url = new URL(c.req.url);
    const html = await renderPageSync(url.pathname + url.search, "validated");
    return new Response(html, { status: 200, headers: HTML_HEADERS });
  });
  return app;
}

const fullstackApp = mode === "fullstack" ? createFullstackApp() : null;

export default {
  port,
  hostname: host,
  async fetch(req: Request): Promise<Response> {
    if (fullstackApp) {
      return fullstackApp.fetch(req);
    }
    const url = new URL(req.url);
    const html = await renderPageSync(url.pathname + url.search, ssrMode);
    return new Response(html, { status: 200, headers: HTML_HEADERS });
  },
};
