/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { EMPTY_RECORD, isForbiddenKey, parseFastQueryString } from "~/schema/coercion";
import { parseRequestHeaders } from "~/middleware/request-parsers";
import { LAZY_SEARCH_STR } from "~/middleware/request-event";
import { buildCompiledRouter } from "~/middleware/compiled-router";
import {
  createFetchHandlerFromRouter,
  getScopedEvent,
  type FetchHandlerOptions,
} from "~/middleware/middleware";
import type { MiddlewareRouteEntry } from "~/types/route-definition";
import type { RuntimeAdapter } from "./types";

export type BunRouteRequest = Request & {
  params?: Record<string, string>;
};

export type BunNativeRouteHandler = (req: BunRouteRequest) => Response | Promise<Response>;

export interface BunServeAdapterResult {
  readonly routes: Record<string, Record<string, BunNativeRouteHandler>>;
  readonly fetch: (request: Request) => Response | Promise<Response>;
}

function defaultBunNotFound(): Response {
  return new Response("Not Found", { status: 404 });
}

export function presetBun(): RuntimeAdapter {
  const bun = (
    globalThis as {
      Bun?: {
        fastQuery?: (s: string) => Record<string, string>;
        readableStreamToJSON?: (stream: ReadableStream) => Promise<unknown>;
        readableStreamToText?: (stream: ReadableStream) => Promise<string>;
      };
    }
  ).Bun;

  const fastQuery = bun?.fastQuery;
  const toJSON = bun?.readableStreamToJSON;
  const toText = bun?.readableStreamToText;

  return {
    name: "bun",
    parseQuery(searchStr: string): Record<string, unknown> {
      if (!searchStr) {
        return EMPTY_RECORD;
      }
      const start = searchStr.charCodeAt(0) === 63 ? 1 : 0;
      if (start >= searchStr.length) {
        return EMPTY_RECORD;
      }
      const clean = start === 0 ? searchStr : searchStr.slice(1);

      if (fastQuery && clean.indexOf("%") === -1 && clean.indexOf("+") === -1) {
        const raw = fastQuery(clean);
        if ("__proto__" in raw || "constructor" in raw || "prototype" in raw) {
          const safe: Record<string, unknown> = {};
          for (const k in raw) {
            if (!isForbiddenKey(k)) {
              safe[k] = raw[k];
            }
          }
          return safe;
        }
        return raw;
      }
      return parseFastQueryString(clean);
    },
    readJson(request: Request): Promise<unknown> {
      if (typeof request.json === "function") {
        return request.json();
      }
      if (request.body && toJSON) {
        return toJSON(request.body);
      }
      return Promise.resolve(undefined);
    },
    readText(request: Request): Promise<string> {
      if (typeof request.text === "function") {
        return request.text();
      }
      if (request.body && toText) {
        return toText(request.body);
      }
      return Promise.resolve("");
    },
    parseHeaders(headers: Headers): Record<string, string | undefined> {
      if (typeof (headers as { toJSON?: unknown }).toJSON === "function") {
        const raw = (headers as unknown as { toJSON: () => Record<string, string | undefined> }).toJSON();
        if ("__proto__" in raw || "constructor" in raw || "prototype" in raw) {
          const safe: Record<string, string | undefined> = {};
          for (const k in raw) {
            if (!isForbiddenKey(k)) {
              safe[k] = raw[k];
            }
          }
          return safe;
        }
        return raw;
      }
      return parseRequestHeaders(headers);
    },
  };
}

export const bunAdapter: RuntimeAdapter = /* @__PURE__ */ presetBun();

/**
 * Builds native `Bun.serve({ routes, fetch })` options from a typed route manifest.
 * Static and standard `:param` HTTP routes are registered directly into Bun's Zig route table
 * while executing each route's compiled JS dispatcher and handler on every request.
 * Wildcards, `QUERY`, page routes, non-root `base` paths, trailing slashes, and OpenAPI routes
 * fall through cleanly to `fetch`.
 */
export function toBunServeOptions(
  routes: readonly MiddlewareRouteEntry[],
  options: FetchHandlerOptions = {},
): BunServeAdapterResult {
  const adapter =
    typeof options.adapter === "object" && options.adapter !== null
      ? options.adapter
      : bunAdapter;
  const resolvedOptions: FetchHandlerOptions = { ...options, adapter };
  const getEvent = options.getEvent ?? getScopedEvent;
  const router = buildCompiledRouter(routes, resolvedOptions, adapter, getEvent, true);
  const fetchHandler = createFetchHandlerFromRouter(router, routes, resolvedOptions);
  const onNotFound = options.onNotFound;

  const bunRoutes: Record<string, Record<string, BunNativeRouteHandler>> = Object.create(null) as Record<
    string,
    Record<string, BunNativeRouteHandler>
  >;

  const basePath = options.base ?? "/";
  if (basePath === "/") {
    let openApiSpecPath: string | undefined;
    let openApiDocsPath: string | undefined;
    if (options.openapi !== undefined && options.openapi !== false) {
      const o = typeof options.openapi === "object" ? options.openapi : {};
      openApiSpecPath = o.specPath ?? "/openapi.json";
      openApiDocsPath = o.docsPath ?? "/docs";
    }

    const entries = router.entries;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (
        entry.isWildcard ||
        entry.isPage ||
        entry.isValidationOnlyPage ||
        entry.method === "QUERY"
      ) {
        continue;
      }
      if (
        entry.normalizedPath === openApiSpecPath ||
        entry.normalizedPath === openApiDocsPath
      ) {
        continue;
      }
      let methodMap = bunRoutes[entry.normalizedPath];
      if (methodMap === undefined) {
        methodMap = Object.create(null) as Record<string, BunNativeRouteHandler>;
        bunRoutes[entry.normalizedPath] = methodMap;
      }
      const dispatcher = entry.dispatcher;
      if (!entry.needsSearch) {
        methodMap[entry.method] = onNotFound
          ? function nativeBunRouteLazySearchWithNotFound(
              req: BunRouteRequest,
            ): Response | Promise<Response> {
              return dispatcher(
                req,
                req,
                (req.params ?? EMPTY_RECORD) as Record<string, string | undefined>,
                LAZY_SEARCH_STR,
                () => onNotFound(req),
              );
            }
          : function nativeBunRouteLazySearch(
              req: BunRouteRequest,
            ): Response | Promise<Response> {
              return dispatcher(
                req,
                req,
                (req.params ?? EMPTY_RECORD) as Record<string, string | undefined>,
                LAZY_SEARCH_STR,
                defaultBunNotFound,
              );
            };
      } else {
        methodMap[entry.method] = onNotFound
          ? function nativeBunRouteWithNotFound(
              req: BunRouteRequest,
            ): Response | Promise<Response> {
              const url = req.url;
              const qIdx = url.indexOf("?");
              let searchStr = "";
              if (qIdx !== -1) {
                const hIdx = url.indexOf("#", qIdx + 1);
                searchStr = hIdx === -1 ? url.slice(qIdx + 1) : url.slice(qIdx + 1, hIdx);
              }
              return dispatcher(
                req,
                req,
                (req.params ?? EMPTY_RECORD) as Record<string, string | undefined>,
                searchStr,
                () => onNotFound(req),
              );
            }
          : function nativeBunRoute(req: BunRouteRequest): Response | Promise<Response> {
              const url = req.url;
              const qIdx = url.indexOf("?");
              let searchStr = "";
              if (qIdx !== -1) {
                const hIdx = url.indexOf("#", qIdx + 1);
                searchStr = hIdx === -1 ? url.slice(qIdx + 1) : url.slice(qIdx + 1, hIdx);
              }
              return dispatcher(
                req,
                req,
                (req.params ?? EMPTY_RECORD) as Record<string, string | undefined>,
                searchStr,
                defaultBunNotFound,
              );
            };
      }
    }
  }

  return {
    routes: bunRoutes,
    fetch: fetchHandler,
  };
}
