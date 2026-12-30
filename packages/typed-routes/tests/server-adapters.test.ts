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
  createNodeHandler,
  defineRoute,
  json,
  toBunServeOptions,
  type BunRouteRequest,
  type MiddlewareRouteEntry,
  type NodeIncomingMessageLike,
  type NodeServerResponseLike,
} from "../src";

describe("Phase 4: Native Runtime Server Adapters & Lazy OpenAPI", () => {
  it("builds native Bun.serve routes table while executing dispatchers/validators and falling back on QUERY/wildcards/404", async () => {
    const userRoute = defineRoute({ params: v.object({ id: v.string() }) });
    const itemsRoute = defineRoute({
      search: v.object({
        category: v.optional(v.string(), "all"),
        limit: v.optional(v.number(), 50),
      }),
    });
    const postRoute = defineRoute({});
    const POST = postRoute.handler(
      { body: v.object({ name: v.string() }) },
      (ev) => json({ created: ev.body.name }, 201),
    );

    const requireOnceSpy = vi.fn(() => ({ GET: () => json({ status: "ok" }) }));
    const routes: MiddlewareRouteEntry[] = [
      {
        path: "/",
        $GET: { require: requireOnceSpy },
      },
      {
        path: "/user/:id",
        $$route: { require: () => ({ route: userRoute }) },
        $GET: {
          require: () => ({
            GET: userRoute.handler((ev) => json({ id: ev.params.id })),
          }),
        },
      },
      {
        path: "/items",
        $$route: { require: () => ({ route: itemsRoute }) },
        $GET: {
          require: () => ({
            GET: itemsRoute.handler((ev) => json(ev.search)),
          }),
        },
      },
      {
        path: "/user",
        $$route: { require: () => ({ route: postRoute }) },
        $POST: { require: () => ({ POST }) },
      },
      {
        path: "/query-only",
        $QUERY: { require: () => ({ QUERY: () => json({ q: true }) }) },
      },
      {
        path: "/files/*rest",
        $GET: {
          require: () => ({
            GET: (ev: { params: Record<string, string | undefined> }) => json(ev.params),
          }),
        },
      },
    ];

    const opts = toBunServeOptions(routes, {
      onNotFound: () => json({ miss: true }, 404),
    });

    // Router must be compiled exactly once (require() not duplicated across native routes & fetch fallback)
    expect(requireOnceSpy).toHaveBeenCalledTimes(1);

    // Static, :param, and POST routes are promoted to native Bun routes map
    expect(opts.routes["/"]?.GET).toBeDefined();
    expect(opts.routes["/"]?.HEAD).toBeDefined();
    expect(opts.routes["/user/:id"]?.GET).toBeDefined();
    expect(opts.routes["/items"]?.GET).toBeDefined();
    expect(opts.routes["/user"]?.POST).toBeDefined();

    // Wildcards and QUERY routes stay in fetch fallback
    expect(opts.routes["/query-only"]).toBeUndefined();
    expect(opts.routes["/files/**:rest"]).toBeUndefined();

    // Native Bun handler runs params passed by Bun's Zig router
    const paramReq = new Request("http://localhost/user/42") as BunRouteRequest;
    paramReq.params = { id: "42" };
    const paramRes = await opts.routes["/user/:id"].GET(paramReq);
    expect(await paramRes.json()).toEqual({ id: "42" });

    // Native Bun handler parses & validates query string
    const itemsRes = await opts.routes["/items"].GET(
      new Request("http://localhost/items?category=tools&limit=25"),
    );
    expect(await itemsRes.json()).toEqual({ category: "tools", limit: 25 });

    // Native Bun handler validates JSON body
    const postPayload = JSON.stringify({ name: "Ada" });
    const postRes = await opts.routes["/user"].POST(
      new Request("http://localhost/user", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(postPayload.length),
        },
        body: postPayload,
      }),
    );
    expect(postRes.status).toBe(201);
    expect(await postRes.json()).toEqual({ created: "Ada" });

    // Fallback fetch handles QUERY, wildcards, trailing slash, and 404
    const qRes = await opts.fetch(new Request("http://localhost/query-only", { method: "QUERY" }));
    expect(await qRes.json()).toEqual({ q: true });

    const wcRes = await opts.fetch(new Request("http://localhost/files/a/b.txt"));
    expect(await wcRes.json()).toEqual({ rest: "a/b.txt" });

    const missRes = await opts.fetch(new Request("http://localhost/missing"));
    expect(missRes.status).toBe(404);
    expect(await missRes.json()).toEqual({ miss: true });
  });

  it("dispatches GET and POST requests via createNodeHandler using structural IncomingMessage/ServerResponse", async () => {
    const postRoute = defineRoute({});
    const POST = postRoute.handler(
      { body: v.object({ name: v.string() }) },
      (ev) => json({ echoed: ev.body.name }, 201),
    );
    const handler = createNodeHandler([
      {
        path: "/ping",
        $GET: { require: () => ({ GET: () => json({ pong: true }) }) },
      },
      {
        path: "/echo",
        $$route: { require: () => ({ route: postRoute }) },
        $POST: { require: () => ({ POST }) },
      },
    ]);

    const invokeNode = (
      method: string,
      url: string,
      headers: Record<string, string>,
      bodyStr?: string,
    ): Promise<{ status: number; headers: Record<string, string>; body: string }> =>
      new Promise((resolve) => {
        const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
        const req: NodeIncomingMessageLike = {
          method,
          url,
          headers,
          on(ev, fn) {
            (listeners[ev] ??= []).push(fn);
          },
        };
        const outHeaders: Record<string, string> = {};
        const res: NodeServerResponseLike = {
          statusCode: 200,
          setHeader(k, val) {
            outHeaders[k.toLowerCase()] = Array.isArray(val) ? val.join(", ") : String(val);
          },
          end(chunk) {
            const body =
              chunk === undefined
                ? ""
                : chunk instanceof Uint8Array
                  ? new TextDecoder().decode(chunk)
                  : String(chunk);
            resolve({ status: res.statusCode, headers: outHeaders, body });
          },
        };

        handler(req, res);

        if (method !== "GET" && method !== "HEAD") {
          queueMicrotask(() => {
            if (bodyStr) {
              for (const fn of listeners.data ?? []) fn(new TextEncoder().encode(bodyStr));
            }
            for (const fn of listeners.end ?? []) fn();
          });
        }
      });

    const getOut = await invokeNode("GET", "/ping", { host: "127.0.0.1" });
    expect(getOut.status).toBe(200);
    expect(JSON.parse(getOut.body)).toEqual({ pong: true });

    const payload = JSON.stringify({ name: "Wriothesley" });
    const postOut = await invokeNode(
      "POST",
      "/echo",
      {
        host: "127.0.0.1",
        "content-type": "application/json",
        "content-length": String(payload.length),
      },
      payload,
    );
    expect(postOut.status).toBe(201);
    expect(JSON.parse(postOut.body)).toEqual({ echoed: "Wriothesley" });
  });

  it("lazily loads OpenAPI handler only when spec or docs endpoint is requested", async () => {
    const routes: MiddlewareRouteEntry[] = [
      {
        path: "/api/health",
        $GET: { require: () => ({ GET: () => json({ ok: true }) }) },
      },
    ];
    const fetchHandler = createFetchHandler(routes, {
      openapi: {
        info: { title: "Lazy API", version: "1.0.0" },
        specPath: "/custom-openapi.json",
        docsPath: "/custom-docs",
      },
    });

    // Regular route still returns synchronously!
    const syncHealth = fetchHandler(new Request("http://localhost/api/health"));
    expect(syncHealth).toBeInstanceOf(Response);
    expect(await (syncHealth as Response).json()).toEqual({ ok: true });

    // OpenAPI endpoint triggers lazy dynamic import and serves spec + UI
    const specRes = await fetchHandler(new Request("http://localhost/custom-openapi.json"));
    expect(specRes.status).toBe(200);
    expect((await specRes.json()).info.title).toBe("Lazy API");

    const docsRes = await fetchHandler(new Request("http://localhost/custom-docs"));
    expect(docsRes.status).toBe(200);
    expect(await docsRes.text()).toContain("Lazy API");

    // createMiddleware also supports lazy OpenAPI
    const mw = createMiddleware(routes, {
      openapi: { info: { title: "Lazy MW API", version: "1.0.0" } },
    });
    const mwSpec = await mw(new Request("http://localhost/openapi.json"), () => new Response("next"));
    expect(mwSpec.status).toBe(200);
    expect((await mwSpec.json()).info.title).toBe("Lazy MW API");
  });

  it("enforces maxBodySize in createNodeHandler for both Content-Length and chunked streams", async () => {
    const handler = createNodeHandler(
      [
        {
          path: "/upload",
          $POST: { require: () => ({ POST: () => json({ ok: true }) }) },
        },
      ],
      { maxBodySize: 16 },
    );

    const invoke = (
      headers: Record<string, string>,
      chunks: string[],
    ): Promise<{ status: number; body: string; destroyed: boolean }> =>
      new Promise((resolve) => {
        const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
        let destroyed = false;
        const req: NodeIncomingMessageLike = {
          method: "POST",
          url: "/upload",
          headers,
          on(ev, fn) {
            (listeners[ev] ??= []).push(fn);
          },
          destroy() {
            destroyed = true;
          },
        };
        const res: NodeServerResponseLike = {
          statusCode: 200,
          setHeader() {},
          end(chunk) {
            resolve({
              status: res.statusCode,
              body: chunk === undefined ? "" : String(chunk),
              destroyed,
            });
          },
        };
        handler(req, res);
        queueMicrotask(() => {
          const enc = new TextEncoder();
          for (const ch of chunks) {
            for (const fn of listeners.data ?? []) fn(enc.encode(ch));
          }
          for (const fn of listeners.end ?? []) fn();
        });
      });

    // Oversized Content-Length rejected immediately with 413
    const clRes = await invoke({ host: "127.0.0.1", "content-length": "64" }, []);
    expect(clRes.status).toBe(413);
    expect(clRes.body).toBe("Payload Too Large");

    // Oversized chunked stream without Content-Length destroyed and rejected with 413
    const streamRes = await invoke(
      { host: "127.0.0.1", "transfer-encoding": "chunked" },
      ["1234567890", "abcdefghij"],
    );
    expect(streamRes.status).toBe(413);
    expect(streamRes.body).toBe("Payload Too Large");
    expect(streamRes.destroyed).toBe(true);
  });
});
