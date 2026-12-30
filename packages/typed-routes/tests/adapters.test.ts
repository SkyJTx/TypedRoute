/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, expect, it } from "vitest";
import {
  bunAdapter,
  createRuntimeAdapter,
  nodeAdapter,
  presetBun,
  presetNode,
  presetStandard,
  resolveRuntimeAdapter,
  standardAdapter,
  type RuntimeAdapter,
} from "~/adapters";
import { json, STATIC_JSON_200_INIT, STATIC_JSON_HEADERS } from "~/router/api-response";
import { createMiddleware } from "~/middleware/middleware";
import { defineRoute } from "~/router/define-route";

describe("Runtime Adapters", () => {
  describe("Resolution & Factory", () => {
    it("resolves built-in presets by name", () => {
      expect(resolveRuntimeAdapter("bun")).toBe(bunAdapter);
      expect(resolveRuntimeAdapter("node")).toBe(nodeAdapter);
      expect(resolveRuntimeAdapter("standard")).toBe(standardAdapter);
    });

    it("resolves custom adapter objects verbatim", () => {
      const custom = createRuntimeAdapter({
        name: "custom-test",
        parseQuery: () => ({ custom: "yes" }),
      });
      expect(resolveRuntimeAdapter(custom)).toBe(custom);
    });

    it("auto-resolves an adapter based on environment", () => {
      const resolved = resolveRuntimeAdapter("auto");
      expect(resolved).toBeDefined();
      expect(typeof resolved.parseQuery).toBe("function");
      if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
        expect(resolved).toBe(bunAdapter);
      }
    });
  });

  describe("standardAdapter", () => {
    it("parses query strings and handles empty values", () => {
      const parsed = standardAdapter.parseQuery("?category=tools&limit=50");
      expect(parsed).toEqual({ category: "tools", limit: "50" });

      expect(standardAdapter.parseQuery("")).toEqual({});
      expect(standardAdapter.parseQuery("?")).toEqual({});
    });

    it("reads json and text payloads", async () => {
      const reqJson = new Request("http://localhost/", {
        method: "POST",
        body: JSON.stringify({ hello: "world" }),
      });
      expect(await standardAdapter.readJson?.(reqJson)).toEqual({ hello: "world" });

      const reqText = new Request("http://localhost/", {
        method: "POST",
        body: "raw-text-payload",
      });
      expect(await standardAdapter.readText?.(reqText)).toBe("raw-text-payload");
    });
  });

  describe("nodeAdapter", () => {
    it("parses query strings and protects against prototype pollution", () => {
      const parsed = nodeAdapter.parseQuery("?name=wriothesley&__proto__[admin]=true&constructor[evil]=1");
      expect(parsed.name).toBe("wriothesley");
      expect((parsed as any).admin).toBeUndefined();
      expect((parsed as any).evil).toBeUndefined();
    });

    it("reads stream payloads via stream consumers", async () => {
      const req = new Request("http://localhost/", {
        method: "POST",
        body: JSON.stringify({ role: "duke" }),
      });
      expect(await nodeAdapter.readJson?.(req)).toEqual({ role: "duke" });
    });
  });

  describe("bunAdapter", () => {
    it("parses query strings safely with fallback", () => {
      const clean = bunAdapter.parseQuery("?filter=active&count=10");
      expect(clean.filter).toBe("active");
      expect(clean.count).toBe("10");

      const encoded = bunAdapter.parseQuery("?tag=hello%20world");
      expect(encoded.tag).toBe("hello world");
    });

    it("extracts headers efficiently", () => {
      const headers = new Headers({ "x-trace-id": "trace-42" });
      const extracted = bunAdapter.parseHeaders?.(headers);
      expect(extracted?.["x-trace-id"]).toBe("trace-42");
    });
  });

  describe("Middleware Adapter Integration", () => {
    it("uses configured adapter in request pipeline", async () => {
      const route = defineRoute({});
      const getHandler = route.handler((event) => {
        return json({ search: event.search });
      });

      const custom = createRuntimeAdapter({
        name: "test-mock",
        parseQuery(s) {
          return { intercepted: s };
        },
      });

      const mw = createMiddleware(
        [
          {
            path: "/test",
            $$route: { require: () => ({ route }) },
            $GET: { require: () => ({ GET: getHandler }) },
          },
        ],
        { adapter: custom },
      );

      const res = await mw(new Request("http://localhost/test?query=abc"), () => new Response(null, { status: 404 }));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual({ search: { intercepted: "query=abc" } });
    });

    it("lazily parses headers and cookies only when accessed on API handlers", async () => {
      let parseHeadersCalls = 0;
      const custom = createRuntimeAdapter({
        name: "spy-headers",
        parseQuery: () => ({}),
        parseHeaders(headers) {
          parseHeadersCalls++;
          const out: Record<string, string | undefined> = {};
          headers.forEach((v, k) => {
            out[k.toLowerCase()] = v;
          });
          return out;
        },
      });

      const route = defineRoute({});
      const untouchedHandler = route.handler({ search: (raw: unknown) => raw }, () => json({ ok: true }));
      const touchedHandler = route.handler({ search: (raw: unknown) => raw }, (event) => {
        const hdrs = event.headers as Record<string, string | undefined>;
        const cookies = event.cookies as Record<string, string | undefined>;
        return json({ trace: hdrs["x-trace"], sid: cookies.sid });
      });

      const mw = createMiddleware(
        [
          {
            path: "/untouched",
            $$route: { require: () => ({ route }) },
            $GET: { require: () => ({ GET: untouchedHandler }) },
          },
          {
            path: "/touched",
            $$route: { require: () => ({ route }) },
            $GET: { require: () => ({ GET: touchedHandler }) },
          },
        ],
        { adapter: custom },
      );

      const res1 = await mw(
        new Request("http://localhost/untouched", {
          headers: { "x-trace": "t1", cookie: "sid=s1" },
        }),
        () => new Response(null, { status: 404 }),
      );
      expect(res1.status).toBe(200);
      expect(parseHeadersCalls).toBe(0);

      const res2 = await mw(
        new Request("http://localhost/touched", {
          headers: { "x-trace": "t2", cookie: "sid=s2" },
        }),
        () => new Response(null, { status: 404 }),
      );
      expect(res2.status).toBe(200);
      expect(parseHeadersCalls).toBe(1);
      expect(await res2.json()).toEqual({ trace: "t2", sid: "s2" });
    });

    it("uses adapter.readJson fast-path when Content-Length is present and safe", async () => {
      let readJsonCalls = 0;
      const custom = createRuntimeAdapter({
        name: "spy-json",
        parseQuery: () => ({}),
        async readJson(req) {
          readJsonCalls++;
          return req.json();
        },
      });

      const route = defineRoute({});
      const POST = route.handler(
        { body: (raw: unknown) => raw },
        (event) => json({ got: event.body }),
      );
      const mw = createMiddleware(
        [
          {
            path: "/fast-json",
            $$route: { require: () => ({ route }) },
            $POST: { require: () => ({ POST }) },
          },
        ],
        { adapter: custom },
      );

      const payload = JSON.stringify({ hello: "bun" });
      const res = await mw(
        new Request("http://localhost/fast-json", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(payload.length),
          },
          body: payload,
        }),
        () => new Response(null, { status: 404 }),
      );
      expect(res.status).toBe(200);
      expect(readJsonCalls).toBe(1);
      expect(await res.json()).toEqual({ got: { hello: "bun" } });
    });
  });

  describe("Response Envelope Optimization", () => {
    it("uses static pre-allocated headers for default 200 responses", () => {
      const res = json({ status: "ok" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^application\/json(;\s*charset=utf-8)?$/i);
      expect(STATIC_JSON_HEADERS["content-type"]).toBe("application/json; charset=utf-8");
      expect(STATIC_JSON_200_INIT.status).toBe(200);
    });

    it("handles json(undefined) without throwing", () => {
      const resDefault = json(undefined);
      expect(resDefault.status).toBe(200);
      expect(resDefault.headers.get("content-type")).toBe("application/json; charset=utf-8");

      const resStatus = json(undefined, 204);
      expect(resStatus.status).toBe(204);
    });

    it("respects status code numbers and custom headers", () => {
      const res404 = json({ error: "missing" }, 404);
      expect(res404.status).toBe(404);
      expect(res404.headers.get("content-type")).toMatch(/^application\/json(;\s*charset=utf-8)?$/i);

      const resCustom = json({ created: true }, { status: 201, headers: { "X-Custom": "test" } });
      expect(resCustom.status).toBe(201);
      expect(resCustom.headers.get("content-type")).toMatch(/^application\/json(;\s*charset=utf-8)?$/i);
      expect(resCustom.headers.get("x-custom")).toBe("test");
    });
  });
});
