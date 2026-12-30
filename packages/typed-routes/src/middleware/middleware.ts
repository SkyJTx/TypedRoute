/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { APIEvent } from "filesystem-routing/api";
import type { MiddlewareRouteEntry } from "~/types/route-definition";
import { RouteValidationError } from "~/types/route-definition";
import type { OpenAPIHandlerController } from "~/openapi";
import type {
  ApiErrorHandler,
  OpenAPIOptions,
  ValidationErrorHandler,
} from "~/types/openapi";
import {
  resolveRuntimeAdapter,
  type RuntimeAdapter,
  type RuntimeAdapterPreset,
} from "~/adapters";
import { parseFastUrl, type ParsedUrl } from "./url-scanner";
import { RouteNodeMeta } from "./route-meta";
import type { HttpMethod, HttpMethodKey } from "./route-matcher";
import { buildCompiledRouter, type CompiledRouter } from "./compiled-router";

export {
  type ParsedUrl,
  parseFastUrl,
  RouteNodeMeta,
  type HttpMethod,
  type HttpMethodKey,
};

export type MiddlewareInput = Request | { request: Request; [key: string]: unknown };

export type MiddlewareNext = (request?: Request) => Response | Promise<Response>;

/**
 * Options for request middleware.
 */
export interface MiddlewareOptions {
  /**
   * Runtime adapter for environment-optimized query and stream ingestion.
   */
  adapter?: RuntimeAdapter | RuntimeAdapterPreset;
  /**
   * Base path stripped from URLs prior to matching.
   */
  base?: string;
  /**
   * Maximum allowed request body size in bytes. Defaults to 1_048_576 (1 MiB).
   */
  maxBodySize?: number;
  /**
   * Custom supplier for the request event.
   */
  getEvent?: () => APIEvent;
  /**
   * Callback invoked on validation failure. Returning a Response terminates the chain.
   * For UI page routes (`isPage: true`), returning `void`/`undefined` allows the request
   * to proceed to SSR where the UI route component handles the validation error tuple.
   */
  onValidationError?: (args: {
    error: RouteValidationError;
    rawParams: Record<string, string | undefined>;
    rawSearch: Record<string, unknown>;
    rawBody?: unknown;
    rawHeaders?: Record<string, string | undefined>;
    rawCookies?: Record<string, string | undefined>;
    request: Request;
    isPage: boolean;
  }) => Response | Promise<Response | void> | void;
  /**
   * Callback invoked when an `HttpError` is thrown inside a middleware or API handler.
   * Returning a custom `Response` overrides the default JSON error serialization.
   */
  onApiError?: ApiErrorHandler;
  /**
   * Optional OpenAPI 3.1 specification and interactive documentation UI configuration.
   * Loaded lazily via dynamic import only when enabled and requested.
   */
  openapi?: OpenAPIOptions | boolean;
}

/**
 * Options for standalone fetch handler (`createFetchHandler`).
 */
export interface FetchHandlerOptions extends MiddlewareOptions {
  /**
   * Handler invoked when no route matches the incoming request.
   * Defaults to returning a 404 Not Found response.
   */
  onNotFound?: (request: Request) => Response | Promise<Response>;
}

const RequestContext = Symbol.for("solid.RequestContext");

export function getScopedEvent(request?: Request): APIEvent {
  const store = (
    globalThis as Record<symbol, { getStore?(): APIEvent } | undefined>
  )[RequestContext]?.getStore?.();
  if (!store) {
    return { request: request ?? new Request("http://localhost/") };
  }
  return store;
}

function defaultNotFound(): Response {
  return new Response("Not Found", { status: 404 });
}

interface LazyOpenAPIState {
  readonly specPath: string;
  readonly docsPath: string;
  getController: () => Promise<OpenAPIHandlerController>;
}

function createLazyOpenAPIState(
  routes: readonly MiddlewareRouteEntry[],
  options: MiddlewareOptions,
): LazyOpenAPIState | undefined {
  if (options.openapi === undefined || options.openapi === false) {
    return undefined;
  }
  const baseOpenApiOptions: OpenAPIOptions =
    typeof options.openapi === "object" ? { ...options.openapi } : {};
  if (baseOpenApiOptions.onValidationError === undefined && options.onValidationError !== undefined) {
    baseOpenApiOptions.onValidationError = options.onValidationError as ValidationErrorHandler;
  }
  if (baseOpenApiOptions.onApiError === undefined && options.onApiError !== undefined) {
    baseOpenApiOptions.onApiError = options.onApiError;
  }
  const specPath = baseOpenApiOptions.specPath ?? "/openapi.json";
  const docsPath = baseOpenApiOptions.docsPath ?? "/docs";
  let controllerPromise: Promise<OpenAPIHandlerController> | undefined;

  return {
    specPath,
    docsPath,
    getController() {
      if (controllerPromise === undefined) {
        controllerPromise = import("~/openapi").then((mod) =>
          mod.createOpenAPIHandler(routes, baseOpenApiOptions),
        );
      }
      return controllerPromise;
    },
  };
}

/**
 * Creates sync-first fetch middleware that validates request parameters, search queries,
 * headers, cookies, bodies, and response payloads against route and per-method schemas.
 * Returns `Response` synchronously whenever validation, middleware, and the route handler are sync.
 */
export function createMiddleware(
  routes: readonly MiddlewareRouteEntry[],
  options: MiddlewareOptions = {},
): (eventOrRequest: MiddlewareInput, next: MiddlewareNext) => Response | Promise<Response> {
  const getEvent = options.getEvent ?? getScopedEvent;
  const basePath = options.base ?? "/";
  const adapter = resolveRuntimeAdapter(options.adapter);
  const openApi = createLazyOpenAPIState(routes, options);
  const router = buildCompiledRouter(routes, options, adapter, getEvent, false);

  if (openApi === undefined) {
    return function typedRoutesMiddleware(
      eventOrRequest: MiddlewareInput,
      next: MiddlewareNext,
    ): Response | Promise<Response> {
      const request = eventOrRequest instanceof Request ? eventOrRequest : eventOrRequest.request;
      return router.dispatch(eventOrRequest, request, next);
    };
  }

  return function typedRoutesMiddlewareWithOpenAPI(
    eventOrRequest: MiddlewareInput,
    next: MiddlewareNext,
  ): Response | Promise<Response> {
    const request = eventOrRequest instanceof Request ? eventOrRequest : eventOrRequest.request;
    const method = request.method;
    if (method === "GET" || method === "HEAD") {
      const parsedUrl = parseFastUrl(request.url, basePath);
      if (parsedUrl.pathname === openApi.specPath || parsedUrl.pathname === openApi.docsPath) {
        return openApi
          .getController()
          .then((ctrl) => ctrl.handle(request))
          .then((openApiResponse) => {
            if (openApiResponse !== undefined) {
              return openApiResponse;
            }
            return router.dispatch(eventOrRequest, request, next);
          });
      }
    }
    return router.dispatch(eventOrRequest, request, next);
  };
}

/**
 * Wraps an already-compiled router into a standalone sync-first Web `fetch` handler,
 * avoiding duplicate route/JIT compilation when sharing a router with native adapters.
 */
export function createFetchHandlerFromRouter(
  router: CompiledRouter,
  routes: readonly MiddlewareRouteEntry[],
  options: FetchHandlerOptions = {},
): (request: Request) => Response | Promise<Response> {
  const basePath = options.base ?? "/";
  const openApi = createLazyOpenAPIState(routes, options);
  const onNotFound = options.onNotFound;

  if (openApi === undefined) {
    if (onNotFound === undefined) {
      return function typedRoutesFetch(request: Request): Response | Promise<Response> {
        return router.dispatchFetch(request, defaultNotFound);
      };
    }
    return function typedRoutesFetchWithNotFound(request: Request): Response | Promise<Response> {
      return router.dispatchFetch(request, () => onNotFound(request));
    };
  }

  const dispatchNotFound = onNotFound
    ? (request: Request) => () => onNotFound(request)
    : () => defaultNotFound;

  return function typedRoutesFetchWithOpenAPI(request: Request): Response | Promise<Response> {
    const method = request.method;
    if (method === "GET" || method === "HEAD") {
      const parsedUrl = parseFastUrl(request.url, basePath);
      if (parsedUrl.pathname === openApi.specPath || parsedUrl.pathname === openApi.docsPath) {
        return openApi
          .getController()
          .then((ctrl) => ctrl.handle(request))
          .then((openApiResponse) => {
            if (openApiResponse !== undefined) {
              return openApiResponse;
            }
            return router.dispatchFetch(request, dispatchNotFound(request));
          });
      }
    }
    return router.dispatchFetch(request, dispatchNotFound(request));
  };
}

/**
 * Creates a standalone sync-first Web `fetch` handler `(request: Request) => Response | Promise<Response>`
 * optimized for Bun, Deno, Cloudflare Workers, and standalone servers.
 * Skips `MiddlewareInput` union checks and `globalThis[RequestContext]` lookups on the hot path.
 */
export function createFetchHandler(
  routes: readonly MiddlewareRouteEntry[],
  options: FetchHandlerOptions = {},
): (request: Request) => Response | Promise<Response> {
  const getEvent = options.getEvent ?? getScopedEvent;
  const adapter = resolveRuntimeAdapter(options.adapter);
  const router = buildCompiledRouter(routes, options, adapter, getEvent, true);
  return createFetchHandlerFromRouter(router, routes, options);
}
