/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, expect, it, vi } from "vitest";
import * as v from "valibot";
import {
  createFetchHandler,
  createMiddleware,
  defineMiddleware,
  defineRoute,
  json,
  type MiddlewareRouteEntry,
} from "../src";

describe("Phase 2: Sync-First Compiled Router & Specialized Dispatchers", () => {
  it("returns Response synchronously (no Promise) for sync static, dynamic, and validated GET routes", async () => {
    const rootRoute = defineRoute({});
    const getRoot = rootRoute.handler(() => json({ status: "ok" }));

    const userRoute = defineRoute({
      params: v.object({ id: v.string() }),
    });
    const getUser = userRoute.handler((event) =>
      json({ id: event.params.id, name: `User ${event.params.id}` }),
    );

    const itemsRoute = defineRoute({
      search: v.object({
        category: v.optional(v.string(), "all"),
        limit: v.optional(v.number(), 50),
      }),
    });
    const getItems = itemsRoute.handler((event) =>
      json({ category: event.search.category, limit: event.search.limit }),
    );

    const routes: MiddlewareRouteEntry[] = [
      {
        path: "/",
        $$route: { require: () => ({ route: rootRoute }) },
        $GET: { require: () => ({ GET: getRoot }) },
      },
      {
        path: "/user/:id",
        $$route: { require: () => ({ route: userRoute }) },
        $GET: { require: () => ({ GET: getUser }) },
      },
      {
        path: "/items",
        $$route: { require: () => ({ route: itemsRoute }) },
        $GET: { require: () => ({ GET: getItems }) },
      },
    ];

    const fetchHandler = createFetchHandler(routes);
    const mw = createMiddleware(routes);
    const next = () => new Response("next", { status: 404 });

    // Static zero-arg
    const rStatic = fetchHandler(new Request("http://localhost/"));
    expect(rStatic).toBeInstanceOf(Response);
    expect(await (rStatic as Response).json()).toEqual({ status: "ok" });

    // Dynamic validated
    const rDyn = fetchHandler(new Request("http://localhost/user/42"));
    expect(rDyn).toBeInstanceOf(Response);
    expect(await (rDyn as Response).json()).toEqual({ id: "42", name: "User 42" });

    // Search validated (with coercion)
    const rItems = fetchHandler(new Request("http://localhost/items?category=tools&limit=50"));
    expect(rItems).toBeInstanceOf(Response);
    expect(await (rItems as Response).json()).toEqual({ category: "tools", limit: 50 });

    // createMiddleware also returns Response synchronously for sync routes
    const mwStatic = mw(new Request("http://localhost/"), next);
    expect(mwStatic).toBeInstanceOf(Response);
    const mwItems = mw(new Request("http://localhost/items?limit=12"), next);
    expect(mwItems).toBeInstanceOf(Response);
    expect(await (mwItems as Response).json()).toEqual({ category: "all", limit: 12 });
  });

  it("handles multi-param paths, wildcards, static siblings, trailing slashes, and base stripping", async () => {
    const routes: MiddlewareRouteEntry[] = [
      {
        path: "/orgs/:orgId/members/:memberId",
        $GET: {
          require: () => ({
            GET: (ev: { params: Record<string, string | undefined> }) => json(ev.params),
          }),
        },
      },
      {
        path: "/files/*rest",
        $GET: {
          require: () => ({
            GET: (ev: { params: Record<string, string | undefined> }) => json(ev.params),
          }),
        },
      },
      {
        path: "/users/new",
        $GET: {
          require: () => ({
            GET: () => json({ static: true }),
          }),
        },
      },
      {
        path: "/users/:id",
        $GET: {
          require: () => ({
            GET: (ev: { params: Record<string, string | undefined> }) => json({ id: ev.params.id }),
          }),
        },
      },
    ];

    const fetchRoot = createFetchHandler(routes);

    const multi = await fetchRoot(new Request("http://localhost/orgs/fontaine/members/42/"));
    expect(await multi.json()).toEqual({ orgId: "fontaine", memberId: "42" });

    const wc = await fetchRoot(new Request("http://localhost/files/a/b/c.txt"));
    expect(await wc.json()).toEqual({ rest: "a/b/c.txt" });

    const siblingStatic = await fetchRoot(new Request("http://localhost/users/new"));
    expect(await siblingStatic.json()).toEqual({ static: true });

    const siblingParam = await fetchRoot(new Request("http://localhost/users/99"));
    expect(await siblingParam.json()).toEqual({ id: "99" });

    // Base path stripping (matches filesystem-routing/api stripPathBase semantics:
    // strips leading base prefix when present, leaves non-prefixed paths unchanged)
    const fetchBase = createFetchHandler(routes, { base: "/api" });
    const baseHit = await fetchBase(new Request("http://localhost/api/users/7"));
    expect(await baseHit.json()).toEqual({ id: "7" });
    const unprefixed = await fetchBase(new Request("http://localhost/users/7"));
    expect(await unprefixed.json()).toEqual({ id: "7" });
    const baseMiss = await fetchBase(new Request("http://localhost/api/nope"));
    expect(baseMiss.status).toBe(404);
  });

  it("disambiguates sibling placeholder params at different depths via maxDepth", async () => {
    const routes: MiddlewareRouteEntry[] = [
      {
        path: "/items/:id",
        $GET: {
          require: () => ({
            GET: (ev: { params: Record<string, string | undefined> }) =>
              json({ kind: "item", id: ev.params.id }),
          }),
        },
      },
      {
        path: "/items/:itemId/details",
        $GET: {
          require: () => ({
            GET: (ev: { params: Record<string, string | undefined> }) =>
              json({ kind: "details", itemId: ev.params.itemId }),
          }),
        },
      },
    ];

    const fetchHandler = createFetchHandler(routes);

    const itemRes = await fetchHandler(new Request("http://localhost/items/42"));
    expect(await itemRes.json()).toEqual({ kind: "item", id: "42" });

    const detailRes = await fetchHandler(new Request("http://localhost/items/42/details"));
    expect(await detailRes.json()).toEqual({ kind: "details", itemId: "42" });
  });

  it("sanitizes dirty paths and handles fragments before routing", async () => {
    const routes: MiddlewareRouteEntry[] = [
      {
        path: "/safe",
        $GET: { require: () => ({ GET: () => json({ safe: true }) }) },
      },
    ];
    const fetchHandler = createFetchHandler(routes);

    const r1 = await fetchHandler(new Request("http://localhost//safe"));
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ safe: true });

    const r2 = await fetchHandler(new Request("http://localhost/\\safe#frag"));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ safe: true });
  });

  it("supports lazy import() handler refs (single import under concurrency) and circular require() recovery", async () => {
    const importSpy = vi.fn(async () => ({
      GET: () => json({ lazy: true }),
    }));

    let failOnce = true;
    const requireSpy = vi.fn(() => {
      if (failOnce) {
        failOnce = false;
        throw new Error("circular init");
      }
      return { GET: () => json({ recovered: true }) };
    });

    const routes: MiddlewareRouteEntry[] = [
      {
        path: "/lazy",
        $GET: { import: importSpy },
      },
      {
        path: "/circular",
        $GET: { require: requireSpy },
      },
    ];

    const fetchHandler = createFetchHandler(routes);

    const [a, b] = await Promise.all([
      fetchHandler(new Request("http://localhost/lazy")),
      fetchHandler(new Request("http://localhost/lazy")),
    ]);
    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(await a.json()).toEqual({ lazy: true });
    expect(await b.json()).toEqual({ lazy: true });

    // Third hit runs synchronously after self-replacement
    const c = fetchHandler(new Request("http://localhost/lazy"));
    expect(c).toBeInstanceOf(Response);

    const circ1 = await fetchHandler(new Request("http://localhost/circular"));
    expect(await circ1.json()).toEqual({ recovered: true });
    const circ2 = fetchHandler(new Request("http://localhost/circular"));
    expect(circ2).toBeInstanceOf(Response);
    expect(requireSpy).toHaveBeenCalledTimes(2);
  });

  it("handles async middleware chaining and preserves per-request onNotFound isolation", async () => {
    const asyncMw = defineMiddleware(async () => {
      await Promise.resolve();
      return { role: "duke" };
    });
    const route = defineRoute({ use: [asyncMw] });
    const GET = route.handler((ev) => json({ role: (ev.context as { role?: string }).role }));

    const fetchHandler = createFetchHandler(
      [
        {
          path: "/profile",
          $$route: { require: () => ({ route }) },
          $GET: { require: () => ({ GET }) },
        },
        {
          path: "/decline",
          $GET: {
            import: async () => ({
              GET: async () => {
                await Promise.resolve();
                return undefined;
              },
            }),
          },
        },
      ],
      {
        onNotFound: (req) => json({ miss: new URL(req.url).pathname }, 404),
      },
    );

    const profileRes = await fetchHandler(new Request("http://localhost/profile"));
    expect(await profileRes.json()).toEqual({ role: "duke" });

    const missRes = await fetchHandler(new Request("http://localhost/nope"));
    expect(missRes.status).toBe(404);
    expect(await missRes.json()).toEqual({ miss: "/nope" });

    // Concurrent decline check (GET non-page returning undefined returns 404)
    const decRes = await fetchHandler(new Request("http://localhost/decline"));
    expect(decRes.status).toBe(404);
  });

  it("rejects optional parameters and duplicate standard HTTP API routes at compile time", () => {
    expect(() =>
      createFetchHandler([
        {
          path: "/api/users/:id?",
          $GET: { require: () => ({ GET: () => json({}) }) },
        },
      ]),
    ).toThrow(/Optional parameters are not supported/);

    expect(() =>
      createFetchHandler([
        {
          path: "/api/dup",
          $GET: { require: () => ({ GET: () => json({}) }) },
        },
        {
          path: "/(group)/api/dup",
          $POST: { require: () => ({ POST: () => json({}) }) },
        },
      ]),
    ).toThrow(/Duplicate API routes/);
  });
});
