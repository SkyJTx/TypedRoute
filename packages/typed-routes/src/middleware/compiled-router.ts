/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { APIEvent } from "filesystem-routing/api";
import type {
  APIMiddleware,
  MiddlewareHandlerRef,
  MiddlewareRouteEntry,
  RouteConfig,
  RouteValidationTarget,
  TypedAPIEvent,
} from "~/types/route-definition";
import { RouteValidationError } from "~/types/route-definition";
import type { ValidationIssue, ValidationResult } from "~/types/type-validator";
import { EMPTY_RECORD } from "~/schema/coercion";
import {
  ROUTE_FLAG_NONE,
  ROUTE_FLAG_IS_PAGE,
  ROUTE_FLAG_VALIDATION_ONLY,
  ROUTE_FLAG_HAS_PARAMS_SCHEMA,
  ROUTE_FLAG_HAS_SEARCH_SCHEMA,
  ROUTE_FLAG_HAS_HEADERS_SCHEMA,
  ROUTE_FLAG_HAS_COOKIES_SCHEMA,
  ROUTE_FLAG_HAS_MIDDLEWARE,
  HANDLER_FLAG_HAS_SEARCH_SCHEMA,
  HANDLER_FLAG_HAS_BODY_SCHEMA,
  HANDLER_FLAG_HAS_HEADERS_SCHEMA,
  HANDLER_FLAG_HAS_COOKIES_SCHEMA,
  HANDLER_FLAG_HAS_MIDDLEWARE,
  HANDLER_FLAG_HAS_RESPONSES_SCHEMA,
} from "~/debug/inspect";
import { getAPIHandlerMeta, type CompiledAPIHandlerMeta } from "~/router/api-handler";
import { HttpError, STATIC_JSON_200_INIT, getTypedResponseBody } from "~/router/api-response";
import {
  bunAdapter,
  nodeAdapter,
  standardAdapter,
  type RuntimeAdapter,
} from "~/adapters";
import type { CompiledAsyncValidator } from "~/schema/validator-adapter";
import {
  FAST_VALIDATION_FAIL,
  tryCompileFastJsonSerializer,
  tryCompileFastQueryParser,
  tryCompileFastValidator,
} from "~/schema/jit-compiler";
import {
  defaultOnApiError,
  defaultOnValidationError,
} from "./error-handlers";
import {
  RouteNodeMeta,
  extractRouteConfig,
  isRecord,
  resolveRouteConfig,
} from "./route-meta";
import { toRadixPath, type HttpMethod, type HttpMethodKey } from "./route-matcher";
import {
  DEFAULT_MAX_BODY_SIZE,
  parseRequestBodyWithMeta,
  parseRequestCookies,
  parseRequestHeaders,
} from "./request-parsers";
import {
  APIRequestEvent,
  UNSET_EVENT_FIELD,
  attachLazyHeadersAndCookies,
} from "./request-event";
import { parseFastUrl, sanitizeDirtyPathname, stripPathBase } from "./url-scanner";
import type {
  MiddlewareInput,
  MiddlewareNext,
  MiddlewareOptions,
} from "./middleware";

export type CompiledRouteDispatcher = (
  eventOrRequest: MiddlewareInput,
  request: Request,
  params: Record<string, string | undefined>,
  searchStr: string,
  next: MiddlewareNext,
) => Response | Promise<Response>;

export interface CompiledMethodRouteEntry {
  readonly method: HttpMethod;
  readonly rawPath: string;
  readonly normalizedPath: string;
  readonly isStatic: boolean;
  readonly isWildcard: boolean;
  readonly isPage: boolean;
  readonly isValidationOnlyPage: boolean;
  readonly dispatcher: CompiledRouteDispatcher;
}

export interface DynamicRouteNode {
  staticChildren: Record<string, DynamicRouteNode> | null;
  paramChild: DynamicRouteNode | null;
  paramChildren: DynamicRouteNode[] | null;
  wildcardChild: DynamicRouteNode | null;
  paramName: string;
  maxDepth: number;
  dispatcher: CompiledRouteDispatcher | null;
}

export interface CompiledRouter {
  readonly staticGet: Record<string, CompiledRouteDispatcher>;
  readonly dynamicGet: DynamicRouteNode | null;
  readonly staticPost: Record<string, CompiledRouteDispatcher>;
  readonly dynamicPost: DynamicRouteNode | null;
  readonly otherStatic: Record<string, Record<string, CompiledRouteDispatcher>>;
  readonly otherDynamic: Record<string, DynamicRouteNode>;
  readonly entries: readonly CompiledMethodRouteEntry[];
  readonly dispatch: (
    eventOrRequest: MiddlewareInput,
    request: Request,
    next: MiddlewareNext,
  ) => Response | Promise<Response>;
  readonly dispatchFetch: (
    request: Request,
    onNotFound: () => Response | Promise<Response>,
  ) => Response | Promise<Response>;
}

const ACTIVE_ROUTE_SCHEMA_MASK =
  ROUTE_FLAG_HAS_PARAMS_SCHEMA |
  ROUTE_FLAG_HAS_SEARCH_SCHEMA |
  ROUTE_FLAG_HAS_HEADERS_SCHEMA |
  ROUTE_FLAG_HAS_COOKIES_SCHEMA |
  ROUTE_FLAG_HAS_MIDDLEWARE;

const METHOD_KEY_PAIRS: readonly (readonly [HttpMethod, HttpMethodKey])[] = [
  ["HEAD", "$HEAD"],
  ["GET", "$GET"],
  ["POST", "$POST"],
  ["PUT", "$PUT"],
  ["PATCH", "$PATCH"],
  ["DELETE", "$DELETE"],
  ["QUERY", "$QUERY"],
  ["OPTIONS", "$OPTIONS"],
];

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

function toResponse(result: unknown): Response {
  if (result instanceof Response) {
    return result;
  }
  if (typeof result === "string") {
    return new Response(result);
  }
  return Response.json(result);
}

function createDynamicNode(): DynamicRouteNode {
  return {
    staticChildren: null,
    paramChild: null,
    paramChildren: null,
    wildcardChild: null,
    paramName: "",
    maxDepth: 0,
    dispatcher: null,
  };
}

function normalizeRoutePattern(rawPath: string): string {
  const radix = toRadixPath(rawPath);
  if (radix.length > 1 && radix.charCodeAt(radix.length - 1) === 47) {
    return radix.slice(0, -1);
  }
  return radix || "/";
}

function insertDynamicRoute(
  root: DynamicRouteNode,
  normalizedPath: string,
  dispatcher: CompiledRouteDispatcher,
): DynamicRouteNode {
  const sections = normalizedPath.split("/");
  let node = root;
  let unnamedCtr = 0;
  const matchedNodes: DynamicRouteNode[] = [node];

  for (let i = 1; i < sections.length; i++) {
    const section = sections[i];
    if (section.startsWith("**:")) {
      let wc = node.wildcardChild;
      if (wc === null) {
        wc = createDynamicNode();
        wc.paramName = section.slice(3) || "_";
        node.wildcardChild = wc;
      }
      matchedNodes.push(wc);
      node = wc;
    } else if (section.startsWith(":") || section === "*") {
      const pName = section === "*" ? `_${unnamedCtr++}` : section.slice(1);
      let pc: DynamicRouteNode | null = null;
      if (node.paramChildren !== null) {
        for (let j = 0; j < node.paramChildren.length; j++) {
          if (node.paramChildren[j].paramName === pName) {
            pc = node.paramChildren[j];
            break;
          }
        }
      } else if (node.paramChild !== null && node.paramChild.paramName === pName) {
        pc = node.paramChild;
      }
      if (pc === null) {
        pc = createDynamicNode();
        pc.paramName = pName;
        if (node.paramChild === null) {
          node.paramChild = pc;
        } else {
          if (node.paramChildren === null) {
            node.paramChildren = [node.paramChild];
          }
          node.paramChildren.push(pc);
        }
      }
      matchedNodes.push(pc);
      node = pc;
    } else {
      if (node.staticChildren === null) {
        node.staticChildren = Object.create(null) as Record<string, DynamicRouteNode>;
      }
      let nextNode = node.staticChildren[section];
      if (nextNode === undefined) {
        nextNode = createDynamicNode();
        node.staticChildren[section] = nextNode;
      }
      matchedNodes.push(nextNode);
      node = nextNode;
    }
  }

  const totalDepth = matchedNodes.length;
  for (let i = 0; i < totalDepth; i++) {
    const depth = totalDepth - i;
    if (depth > matchedNodes[i].maxDepth) {
      matchedNodes[i].maxDepth = depth;
    }
  }

  node.dispatcher = dispatcher;
  return node;
}

function countSlashesFrom(path: string, slashIdx: number): number {
  let count = 0;
  let idx = slashIdx;
  while (idx !== -1) {
    count++;
    idx = path.indexOf("/", idx + 1);
  }
  return count;
}

function matchAndDispatchDynamic(
  root: DynamicRouteNode,
  pathname: string,
  eventOrRequest: MiddlewareInput,
  request: Request,
  searchStr: string,
  next: MiddlewareNext,
): Response | Promise<Response> {
  const pathLen = pathname.length;
  let node: DynamicRouteNode | null = root;
  let wildcardNode: DynamicRouteNode | null = null;
  let wildcardStart = -1;
  let firstParamKey: string | null = null;
  let firstParamVal: string | undefined;
  let multiParams: Record<string, string | undefined> | null = null;
  let pos = 1; // skip leading "/"

  while (node !== null && pos <= pathLen) {
    if (node.wildcardChild !== null) {
      wildcardNode = node.wildcardChild;
      wildcardStart = pos;
    }

    const slashIdx = pathname.indexOf("/", pos);
    const segEnd = slashIdx === -1 ? pathLen : slashIdx;
    const seg = pathname.slice(pos, segEnd);

    const staticNext: DynamicRouteNode | undefined =
      node.staticChildren !== null ? node.staticChildren[seg] : undefined;
    if (staticNext !== undefined) {
      node = staticNext;
    } else {
      let paramNext: DynamicRouteNode | null = null;
      const paramChildren: DynamicRouteNode[] | null = node.paramChildren;
      if (paramChildren !== null) {
        const remaining = slashIdx === -1 ? 1 : 1 + countSlashesFrom(pathname, slashIdx);
        for (let i = 0; i < paramChildren.length; i++) {
          if (paramChildren[i].maxDepth === remaining) {
            paramNext = paramChildren[i];
            break;
          }
        }
      } else {
        paramNext = node.paramChild;
      }

      if (paramNext === null) {
        node = null;
        break;
      }

      const pName = paramNext.paramName;
      if (pName) {
        if (multiParams !== null) {
          multiParams[pName] = seg;
        } else if (firstParamKey === null) {
          firstParamKey = pName;
          firstParamVal = seg;
        } else {
          multiParams = {
            [firstParamKey]: firstParamVal,
            [pName]: seg,
          };
        }
      }
      node = paramNext;
    }

    if (slashIdx === -1) {
      break;
    }
    pos = slashIdx + 1;
  }

  if ((node === null || node.dispatcher === null) && wildcardNode !== null) {
    node = wildcardNode;
    const wcVal = pathname.slice(wildcardStart);
    const pName = node.paramName || "_";
    if (multiParams !== null) {
      multiParams[pName] = wcVal;
    } else if (firstParamKey === null) {
      firstParamKey = pName;
      firstParamVal = wcVal;
    } else {
      multiParams = {
        [firstParamKey]: firstParamVal,
        [pName]: wcVal,
      };
    }
  }

  if (node === null || node.dispatcher === null) {
    return next();
  }

  const params: Record<string, string | undefined> =
    multiParams !== null
      ? multiParams
      : firstParamKey !== null
        ? { [firstParamKey]: firstParamVal }
        : (EMPTY_RECORD as Record<string, string | undefined>);

  return node.dispatcher(eventOrRequest, request, params, searchStr, next);
}

function passthroughDispatcher(
  _eventOrRequest: MiddlewareInput,
  _request: Request,
  _params: Record<string, string | undefined>,
  _searchStr: string,
  next: MiddlewareNext,
): Response | Promise<Response> {
  return next();
}

function resolveRequestEvent(
  eventOrRequest: MiddlewareInput,
  request: Request,
  getEvent: (req?: Request) => APIEvent,
): APIEvent {
  if (!(eventOrRequest instanceof Request)) {
    return eventOrRequest;
  }
  try {
    return getEvent(request);
  } catch {
    return { request };
  }
}

function finalizeValidationFailure(
  target: RouteValidationTarget,
  issues: ReadonlyArray<ValidationIssue>,
  rawParams: Record<string, string | undefined>,
  rawSearch: Record<string, unknown>,
  config: RouteConfig | undefined,
  options: MiddlewareOptions,
  eventOrRequest: MiddlewareInput,
  request: Request,
  getEvent: (req?: Request) => APIEvent,
  isPage: boolean,
  next: MiddlewareNext,
  extraContext?: {
    rawBody?: unknown;
    rawHeaders?: Record<string, string | undefined>;
    rawCookies?: Record<string, string | undefined>;
  },
): Response | Promise<Response> {
  const error = new RouteValidationError(target, issues, {
    rawParams,
    rawSearch,
    rawBody: extraContext?.rawBody,
    rawHeaders: extraContext?.rawHeaders,
    rawCookies: extraContext?.rawCookies,
  });

  if (config?.onError) {
    config.onError({ error, rawParams, rawSearch });
  }

  if (options.onValidationError) {
    const customOutcome = options.onValidationError({
      error,
      rawParams,
      rawSearch,
      rawBody: extraContext?.rawBody,
      rawHeaders: extraContext?.rawHeaders,
      rawCookies: extraContext?.rawCookies,
      request,
      isPage,
    });
    if (isThenable(customOutcome)) {
      return Promise.resolve(customOutcome).then((resolved) => {
        if (resolved instanceof Response) {
          return resolved;
        }
        if (isPage) {
          const event = resolveRequestEvent(eventOrRequest, request, getEvent);
          event.validationError = error;
          return next();
        }
        return defaultOnValidationError({
          error,
          rawParams,
          rawSearch,
          rawBody: extraContext?.rawBody,
          rawHeaders: extraContext?.rawHeaders,
          rawCookies: extraContext?.rawCookies,
          request,
          isPage,
        }) as Response;
      });
    }
    if (customOutcome instanceof Response) {
      return customOutcome;
    }
  }

  if (isPage) {
    const event = resolveRequestEvent(eventOrRequest, request, getEvent);
    event.validationError = error;
    return next();
  }

  return defaultOnValidationError({
    error,
    rawParams,
    rawSearch,
    rawBody: extraContext?.rawBody,
    rawHeaders: extraContext?.rawHeaders,
    rawCookies: extraContext?.rawCookies,
    request,
    isPage,
  }) as Response;
}

function handleUndefinedHandlerResult(
  method: HttpMethod,
  isPage: boolean,
  requestUrl: string,
  next: MiddlewareNext,
): Response | Promise<Response> {
  if (method !== "GET") {
    throw new Error(
      `API handler for ${method} "${requestUrl}" did not return a response.`,
    );
  }
  if (!isPage) {
    return new Response(null, { status: 404 });
  }
  return next();
}

function handleThrownRouteError(
  err: unknown,
  options: MiddlewareOptions,
  request: Request,
  event: APIEvent,
): Response | Promise<Response> {
  if (err instanceof HttpError) {
    if (options.onApiError) {
      const customOutcome = options.onApiError({ error: err, request, event });
      if (isThenable(customOutcome)) {
        return Promise.resolve(customOutcome).then((resolved) => {
          if (resolved instanceof Response) {
            return resolved;
          }
          return defaultOnApiError({ error: err, request, event });
        });
      }
      if (customOutcome instanceof Response) {
        return customOutcome;
      }
    }
    return defaultOnApiError({ error: err, request, event });
  }
  throw err;
}

function mergeMiddlewareContext(event: APIEvent, mwResult: unknown): void {
  if (isRecord(mwResult)) {
    if (event.context === undefined || event.context === EMPTY_RECORD) {
      event.context = { ...mwResult };
    } else if (isRecord(event.context)) {
      Object.assign(event.context, mwResult);
    }
  }
}

async function runMiddlewareChainAsync(
  middlewares: readonly APIMiddleware[],
  startIndex: number,
  pendingOutcome: unknown,
  event: APIEvent,
): Promise<Response | undefined> {
  const firstResolved = isThenable(pendingOutcome) ? await pendingOutcome : pendingOutcome;
  if (firstResolved instanceof Response) {
    return firstResolved;
  }
  mergeMiddlewareContext(event, firstResolved);

  const len = middlewares.length;
  for (let i = startIndex + 1; i < len; i++) {
    const outcome = middlewares[i](
      event as unknown as TypedAPIEvent<
        Record<string, unknown>,
        Record<string, unknown>,
        unknown,
        Record<string, string | undefined>,
        Record<string, string | undefined>,
        Record<string, unknown>
      >,
    );
    const mwResult = isThenable(outcome) ? await outcome : outcome;
    if (mwResult instanceof Response) {
      return mwResult;
    }
    mergeMiddlewareContext(event, mwResult);
  }
  return undefined;
}

function runMiddlewareChainSyncFirst(
  middlewares: readonly APIMiddleware[],
  event: APIEvent,
): Response | undefined | Promise<Response | undefined> {
  const len = middlewares.length;
  for (let i = 0; i < len; i++) {
    const outcome = middlewares[i](
      event as unknown as TypedAPIEvent<
        Record<string, unknown>,
        Record<string, unknown>,
        unknown,
        Record<string, string | undefined>,
        Record<string, string | undefined>,
        Record<string, unknown>
      >,
    );
    if (isThenable(outcome)) {
      return runMiddlewareChainAsync(middlewares, i, outcome, event);
    }
    if (outcome instanceof Response) {
      return outcome;
    }
    mergeMiddlewareContext(event, outcome);
  }
  return undefined;
}

function createEventForDispatch(
  eventOrRequest: MiddlewareInput,
  request: Request,
  params: Record<string, string | undefined>,
  search: unknown,
  searchStr: string,
  headers: unknown,
  cookies: unknown,
  adapter: RuntimeAdapter,
  options: MiddlewareOptions,
  getEvent: (req?: Request) => APIEvent,
  isFetchMode: boolean,
): APIEvent {
  if (isFetchMode || (eventOrRequest instanceof Request && !options.getEvent)) {
    return new APIRequestEvent(
      request,
      params,
      search,
      searchStr,
      headers,
      cookies,
      adapter,
    ) as unknown as APIEvent;
  }
  const event = resolveRequestEvent(eventOrRequest, request, getEvent);
  event.request = request;
  event.params = params as Record<string, string>;
  event.search =
    search === UNSET_EVENT_FIELD
      ? searchStr
        ? adapter.parseQuery(searchStr)
        : EMPTY_RECORD
      : search;
  if (headers !== UNSET_EVENT_FIELD) {
    event.headers = headers;
  }
  if (cookies !== UNSET_EVENT_FIELD) {
    event.cookies = cookies;
  }
  if (event.context === undefined) {
    event.context = EMPTY_RECORD;
  }
  attachLazyHeadersAndCookies(event, request, adapter);
  return event;
}

function compileSpecializedDispatcher(
  method: HttpMethod,
  meta: RouteNodeMeta,
  handlerFn: (event?: APIEvent) => unknown,
  handlerMeta: CompiledAPIHandlerMeta | undefined,
  isPage: boolean,
  options: MiddlewareOptions,
  adapter: RuntimeAdapter,
  getEvent: (req?: Request) => APIEvent,
  isFetchMode: boolean,
): CompiledRouteDispatcher {
  const routeFlags = meta.flags;
  const hFlags = handlerMeta !== undefined ? handlerMeta.flags : 0;
  const hasRouteSchemasOrMw = (routeFlags & ACTIVE_ROUTE_SCHEMA_MASK) !== 0;
  const hasHandlerSchemasOrMw = hFlags !== 0;

  // Tier 1 & Tier 2: Raw API route (zero schemas, zero middleware, zero response schema)
  if (!hasRouteSchemasOrMw && !hasHandlerSchemasOrMw) {
    if (handlerFn.length === 0) {
      return function dispatchRawZeroArg(
        _eventOrRequest,
        request,
        _params,
        _searchStr,
        next,
      ) {
        try {
          const result = handlerFn();
          if (result === undefined) {
            return handleUndefinedHandlerResult(method, isPage, request.url, next);
          }
          if (result instanceof Response) {
            return result;
          }
          if (isThenable(result)) {
            return Promise.resolve(result).then(
              (resolved) => {
                if (resolved === undefined) {
                  return handleUndefinedHandlerResult(method, isPage, request.url, next);
                }
                return toResponse(resolved);
              },
              (err) => handleThrownRouteError(err, options, request, { request }),
            );
          }
          return toResponse(result);
        } catch (err) {
          return handleThrownRouteError(err, options, request, { request });
        }
      };
    }

    return function dispatchRaw(eventOrRequest, request, params, searchStr, next) {
      const event = createEventForDispatch(
        eventOrRequest,
        request,
        params,
        UNSET_EVENT_FIELD,
        searchStr,
        UNSET_EVENT_FIELD,
        UNSET_EVENT_FIELD,
        adapter,
        options,
        getEvent,
        isFetchMode,
      );
      try {
        const result = handlerFn(event);
        if (result === undefined) {
          return handleUndefinedHandlerResult(method, isPage, request.url, next);
        }
        if (result instanceof Response) {
          return result;
        }
        if (isThenable(result)) {
          return Promise.resolve(result).then(
            (resolved) => {
              if (resolved === undefined) {
                return handleUndefinedHandlerResult(method, isPage, request.url, next);
              }
              return toResponse(resolved);
            },
            (err) => handleThrownRouteError(err, options, request, event),
          );
        }
        return toResponse(result);
      } catch (err) {
        return handleThrownRouteError(err, options, request, event);
      }
    };
  }

  // Tier 3: Specialized Sync-First Validated / Middleware Route
  const config = meta.config;
  const paramsVal: CompiledAsyncValidator | undefined =
    (routeFlags & ROUTE_FLAG_HAS_PARAMS_SCHEMA) !== 0 ? meta.compiledParamsValidator : undefined;
  const routeSearchVal: CompiledAsyncValidator | undefined =
    (routeFlags & ROUTE_FLAG_HAS_SEARCH_SCHEMA) !== 0 ? meta.compiledSearchValidator : undefined;
  const routeHeadersVal: CompiledAsyncValidator | undefined =
    (routeFlags & ROUTE_FLAG_HAS_HEADERS_SCHEMA) !== 0 ? meta.compiledHeadersValidator : undefined;
  const routeCookiesVal: CompiledAsyncValidator | undefined =
    (routeFlags & ROUTE_FLAG_HAS_COOKIES_SCHEMA) !== 0 ? meta.compiledCookiesValidator : undefined;
  const routeMw: readonly APIMiddleware[] | undefined =
    (routeFlags & ROUTE_FLAG_HAS_MIDDLEWARE) !== 0 ? meta.middleware : undefined;

  const hSearchVal: CompiledAsyncValidator | undefined =
    handlerMeta !== undefined && (hFlags & HANDLER_FLAG_HAS_SEARCH_SCHEMA) !== 0
      ? handlerMeta.compiledSearchValidator
      : undefined;
  const hHeadersVal: CompiledAsyncValidator | undefined =
    handlerMeta !== undefined && (hFlags & HANDLER_FLAG_HAS_HEADERS_SCHEMA) !== 0
      ? handlerMeta.compiledHeadersValidator
      : undefined;
  const hCookiesVal: CompiledAsyncValidator | undefined =
    handlerMeta !== undefined && (hFlags & HANDLER_FLAG_HAS_COOKIES_SCHEMA) !== 0
      ? handlerMeta.compiledCookiesValidator
      : undefined;
  const hBodyVal: CompiledAsyncValidator | undefined =
    handlerMeta !== undefined && (hFlags & HANDLER_FLAG_HAS_BODY_SCHEMA) !== 0
      ? handlerMeta.compiledBodyValidator
      : undefined;
  const hMw: readonly APIMiddleware[] | undefined =
    handlerMeta !== undefined && (hFlags & HANDLER_FLAG_HAS_MIDDLEWARE) !== 0
      ? handlerMeta.middleware
      : undefined;
  const responseValidators: Map<number, CompiledAsyncValidator> | undefined =
    handlerMeta !== undefined && (hFlags & HANDLER_FLAG_HAS_RESPONSES_SCHEMA) !== 0
      ? handlerMeta.compiledResponseValidators
      : undefined;

  const isBuiltinAdapter =
    adapter === bunAdapter || adapter === nodeAdapter || adapter === standardAdapter;

  const fastParamsVal =
    paramsVal !== undefined && config?.params !== undefined
      ? tryCompileFastValidator(config.params, true)
      : undefined;
  const fastRouteQueryParser =
    isBuiltinAdapter && routeSearchVal !== undefined && config?.search !== undefined
      ? tryCompileFastQueryParser(config.search)
      : undefined;
  const fastRouteSearchVal =
    routeSearchVal !== undefined && config?.search !== undefined
      ? tryCompileFastValidator(config.search, true)
      : undefined;
  const fastRouteHeadersVal =
    routeHeadersVal !== undefined && config?.headers !== undefined
      ? tryCompileFastValidator(config.headers, true)
      : undefined;
  const fastRouteCookiesVal =
    routeCookiesVal !== undefined && config?.cookies !== undefined
      ? tryCompileFastValidator(config.cookies, true)
      : undefined;

  const hCfg = handlerMeta?.config;
  const fastHQueryParser =
    isBuiltinAdapter && hSearchVal !== undefined && hCfg?.search !== undefined
      ? tryCompileFastQueryParser(hCfg.search)
      : undefined;
  const fastHSearchVal =
    hSearchVal !== undefined && hCfg?.search !== undefined
      ? tryCompileFastValidator(hCfg.search, true)
      : undefined;
  const fastHHeadersVal =
    hHeadersVal !== undefined && hCfg?.headers !== undefined
      ? tryCompileFastValidator(hCfg.headers, true)
      : undefined;
  const fastHCookiesVal =
    hCookiesVal !== undefined && hCfg?.cookies !== undefined
      ? tryCompileFastValidator(hCfg.cookies, true)
      : undefined;
  const fastStrictBodyVal =
    hBodyVal !== undefined && hCfg?.body !== undefined
      ? tryCompileFastValidator(hCfg.body, false)
      : undefined;
  const fastCoercingBodyVal =
    hBodyVal !== undefined && hCfg?.body !== undefined
      ? tryCompileFastValidator(hCfg.body, true)
      : undefined;

  let fastResponseValidators: Map<number, (input: unknown) => unknown> | undefined;
  let fastResponseSerializers: Map<number, (data: unknown) => string> | undefined;
  if (responseValidators !== undefined && hCfg?.responses !== undefined) {
    for (const [statusKey, schema] of Object.entries(hCfg.responses)) {
      const code = Number(statusKey);
      if (Number.isNaN(code) || schema === undefined) continue;
      const fv = tryCompileFastValidator(schema, false);
      if (fv !== undefined) {
        if (fastResponseValidators === undefined) {
          fastResponseValidators = new Map();
        }
        fastResponseValidators.set(code, fv);
      }
      const fs = tryCompileFastJsonSerializer(schema);
      if (fs !== undefined) {
        if (fastResponseSerializers === undefined) {
          fastResponseSerializers = new Map();
        }
        fastResponseSerializers.set(code, fs);
      }
    }
  }

  function validateAndFinalizeResponse(
    result: unknown,
    rawParams: Record<string, string | undefined>,
    rawSearch: Record<string, unknown>,
    eventOrRequest: MiddlewareInput,
    request: Request,
    next: MiddlewareNext,
  ): Response | Promise<Response> {
    if (result === undefined) {
      return handleUndefinedHandlerResult(method, isPage, request.url, next);
    }
    if (responseValidators === undefined) {
      return toResponse(result);
    }
    const responseStatus = result instanceof Response ? result.status : 200;
    const responseValidator = responseValidators.get(responseStatus);
    if (responseValidator === undefined) {
      return toResponse(result);
    }
    const fastRespVal = fastResponseValidators?.get(responseStatus);

    if (result instanceof Response) {
      const typedBody = getTypedResponseBody(result);
      if (typedBody.hasBody) {
        if (fastRespVal !== undefined && fastRespVal(typedBody.body) !== FAST_VALIDATION_FAIL) {
          return result;
        }
        const rOutcome = responseValidator(typedBody.body);
        if (isThenable(rOutcome)) {
          return Promise.resolve(rOutcome).then((rResult) => {
            if (!rResult.success) {
              return finalizeValidationFailure(
                "response",
                rResult.issues ?? [],
                rawParams,
                rawSearch,
                config,
                options,
                eventOrRequest,
                request,
                getEvent,
                isPage,
                next,
                { rawBody: typedBody.body },
              );
            }
            return result;
          });
        }
        if (!rOutcome.success) {
          return finalizeValidationFailure(
            "response",
            rOutcome.issues ?? [],
            rawParams,
            rawSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawBody: typedBody.body },
          );
        }
        return result;
      }

      const ct = result.headers.get("content-type") ?? "";
      const bodyPromise =
        ct.includes("application/json") || ct.includes("+json")
          ? result.clone().json().catch(() => undefined)
          : result.clone().text();

      return bodyPromise.then(async (payloadToValidate) => {
        const rOutcome = responseValidator(payloadToValidate);
        const rResult = isThenable(rOutcome) ? await rOutcome : rOutcome;
        if (!rResult.success) {
          return finalizeValidationFailure(
            "response",
            rResult.issues ?? [],
            rawParams,
            rawSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawBody: payloadToValidate },
          );
        }
        return result;
      });
    }

    if (fastRespVal !== undefined) {
      const fastValidated = fastRespVal(result);
      if (fastValidated !== FAST_VALIDATION_FAIL) {
        const fastSerializer = fastResponseSerializers?.get(responseStatus);
        if (fastSerializer !== undefined && responseStatus === 200 && typeof result === "object" && result !== null) {
          return new Response(fastSerializer(fastValidated), STATIC_JSON_200_INIT);
        }
        return toResponse(result);
      }
    }

    const rOutcome = responseValidator(result);
    if (isThenable(rOutcome)) {
      return Promise.resolve(rOutcome).then((rResult) => {
        if (!rResult.success) {
          return finalizeValidationFailure(
            "response",
            rResult.issues ?? [],
            rawParams,
            rawSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawBody: result },
          );
        }
        return toResponse(result);
      });
    }
    if (!rOutcome.success) {
      return finalizeValidationFailure(
        "response",
        rOutcome.issues ?? [],
        rawParams,
        rawSearch,
        config,
        options,
        eventOrRequest,
        request,
        getEvent,
        isPage,
        next,
        { rawBody: result },
      );
    }
    return toResponse(result);
  }

  function invokeHandlerAndFinalize(
    event: APIEvent,
    rawParams: Record<string, string | undefined>,
    rawSearch: Record<string, unknown>,
    eventOrRequest: MiddlewareInput,
    request: Request,
    next: MiddlewareNext,
  ): Response | Promise<Response> {
    try {
      const result = handlerFn(event);
      if (isThenable(result)) {
        return Promise.resolve(result).then(
          (resolved) =>
            validateAndFinalizeResponse(
              resolved,
              rawParams,
              rawSearch,
              eventOrRequest,
              request,
              next,
            ),
          (err) => handleThrownRouteError(err, options, request, event),
        );
      }
      return validateAndFinalizeResponse(
        result,
        rawParams,
        rawSearch,
        eventOrRequest,
        request,
        next,
      );
    } catch (err) {
      return handleThrownRouteError(err, options, request, event);
    }
  }

  async function continueAsyncFromStage(
    stage:
      | "params"
      | "routeSearch"
      | "routeHeaders"
      | "routeCookies"
      | "routeMw"
      | "hSearch"
      | "hHeaders"
      | "hCookies"
      | "hBody"
      | "hMw",
    pending: unknown,
    eventOrRequest: MiddlewareInput,
    request: Request,
    rawParams: Record<string, string | undefined>,
    searchStr: string,
    rawSearch: Record<string, unknown> | undefined,
    validatedParams: Record<string, string | undefined>,
    validatedSearch: unknown,
    validatedHeaders: unknown,
    validatedCookies: unknown,
    rawHeadersForFail: Record<string, string | undefined> | undefined,
    rawCookiesForFail: Record<string, string | undefined> | undefined,
    existingEvent: APIEvent | undefined,
    next: MiddlewareNext,
  ): Promise<Response> {
    let curParams = validatedParams;
    let curSearch = validatedSearch;
    let curHeaders = validatedHeaders;
    let curCookies = validatedCookies;
    let curRawSearch = rawSearch;

    const getRawSearch = (): Record<string, unknown> => {
      if (curRawSearch === undefined) {
        curRawSearch = searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD;
      }
      return curRawSearch;
    };

    if (stage === "params") {
      const res = (await pending) as ValidationResult<unknown>;
      if (!res.success) {
        return finalizeValidationFailure(
          "params",
          res.issues ?? [],
          rawParams,
          getRawSearch(),
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          isPage,
          next,
        );
      }
      curParams = res.data as Record<string, string | undefined>;
    }

    if (stage === "routeSearch") {
      const res = (await pending) as ValidationResult<unknown>;
      if (!res.success) {
        return finalizeValidationFailure(
          "search",
          res.issues ?? [],
          rawParams,
          getRawSearch(),
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          isPage,
          next,
        );
      }
      curSearch = res.data;
    } else if (stage === "params" && routeSearchVal !== undefined) {
      const rSearch = getRawSearch();
      const sRes = await routeSearchVal(rSearch);
      if (!sRes.success) {
        return finalizeValidationFailure(
          "search",
          sRes.issues ?? [],
          rawParams,
          rSearch,
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          isPage,
          next,
        );
      }
      curSearch = sRes.data;
    }

    if (stage === "routeHeaders") {
      const res = (await pending) as ValidationResult<unknown>;
      if (!res.success) {
        return finalizeValidationFailure(
          "headers",
          res.issues ?? [],
          rawParams,
          getRawSearch(),
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          isPage,
          next,
          { rawHeaders: rawHeadersForFail },
        );
      }
      curHeaders = res.data;
    } else if (
      (stage === "params" || stage === "routeSearch") &&
      routeHeadersVal !== undefined
    ) {
      const rHeaders = parseRequestHeaders(request.headers, adapter);
      const hRes = await routeHeadersVal(rHeaders);
      if (!hRes.success) {
        return finalizeValidationFailure(
          "headers",
          hRes.issues ?? [],
          rawParams,
          getRawSearch(),
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          isPage,
          next,
          { rawHeaders: rHeaders },
        );
      }
      curHeaders = hRes.data;
    }

    if (stage === "routeCookies") {
      const res = (await pending) as ValidationResult<unknown>;
      if (!res.success) {
        return finalizeValidationFailure(
          "cookies",
          res.issues ?? [],
          rawParams,
          getRawSearch(),
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          isPage,
          next,
          { rawCookies: rawCookiesForFail },
        );
      }
      curCookies = res.data;
    } else if (
      (stage === "params" || stage === "routeSearch" || stage === "routeHeaders") &&
      routeCookiesVal !== undefined
    ) {
      const rCookies = parseRequestCookies(request.headers.get("cookie"));
      const cRes = await routeCookiesVal(rCookies);
      if (!cRes.success) {
        return finalizeValidationFailure(
          "cookies",
          cRes.issues ?? [],
          rawParams,
          getRawSearch(),
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          isPage,
          next,
          { rawCookies: rCookies },
        );
      }
      curCookies = cRes.data;
    }

    const event =
      existingEvent ??
      createEventForDispatch(
        eventOrRequest,
        request,
        curParams,
        curSearch,
        searchStr,
        curHeaders,
        curCookies,
        adapter,
        options,
        getEvent,
        isFetchMode,
      );

    try {
      const atRoute =
        stage === "params" ||
        stage === "routeSearch" ||
        stage === "routeHeaders" ||
        stage === "routeCookies";
      if (stage === "routeMw") {
        const shortCircuit = await (pending as Promise<Response | undefined>);
        if (shortCircuit !== undefined) {
          return shortCircuit;
        }
      } else if (atRoute && routeMw !== undefined) {
        const shortCircuit = await runMiddlewareChainSyncFirst(routeMw, event);
        if (shortCircuit !== undefined) {
          return shortCircuit;
        }
      }

      const beforeHSearch = atRoute || stage === "routeMw";
      if (stage === "hSearch") {
        const res = (await pending) as ValidationResult<unknown>;
        if (!res.success) {
          return finalizeValidationFailure(
            "search",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
          );
        }
        event.search = res.data;
      } else if (beforeHSearch && hSearchVal !== undefined) {
        const rSearch = getRawSearch();
        const sRes = await hSearchVal(rSearch);
        if (!sRes.success) {
          return finalizeValidationFailure(
            "search",
            sRes.issues ?? [],
            rawParams,
            rSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
          );
        }
        event.search = sRes.data;
      }

      const beforeHHeaders = beforeHSearch || stage === "hSearch";
      if (stage === "hHeaders") {
        const res = (await pending) as ValidationResult<unknown>;
        if (!res.success) {
          return finalizeValidationFailure(
            "headers",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawHeaders: rawHeadersForFail },
          );
        }
        event.headers = res.data;
      } else if (beforeHHeaders && hHeadersVal !== undefined) {
        const rHeaders = parseRequestHeaders(request.headers, adapter);
        const hRes = await hHeadersVal(rHeaders);
        if (!hRes.success) {
          return finalizeValidationFailure(
            "headers",
            hRes.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawHeaders: rHeaders },
          );
        }
        event.headers = hRes.data;
      }

      const beforeHCookies = beforeHHeaders || stage === "hHeaders";
      if (stage === "hCookies") {
        const res = (await pending) as ValidationResult<unknown>;
        if (!res.success) {
          return finalizeValidationFailure(
            "cookies",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawCookies: rawCookiesForFail },
          );
        }
        event.cookies = res.data;
      } else if (beforeHCookies && hCookiesVal !== undefined) {
        const rCookies = parseRequestCookies(request.headers.get("cookie"));
        const cRes = await hCookiesVal(rCookies);
        if (!cRes.success) {
          return finalizeValidationFailure(
            "cookies",
            cRes.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawCookies: rCookies },
          );
        }
        event.cookies = cRes.data;
      }

      const beforeHBody = beforeHCookies || stage === "hCookies";
      if (stage === "hBody") {
        const { result: parsedBodyOutcome, allowBodyCoercion } =
          (await pending) as Awaited<ReturnType<typeof parseRequestBodyWithMeta>>;
        if (!parsedBodyOutcome.success) {
          return finalizeValidationFailure(
            "body",
            parsedBodyOutcome.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
          );
        }
        const rawBody = parsedBodyOutcome.data;
        const fastBody = allowBodyCoercion ? fastCoercingBodyVal : fastStrictBodyVal;
        if (fastBody !== undefined) {
          const fastOut = fastBody(rawBody);
          if (fastOut !== FAST_VALIDATION_FAIL) {
            event.body = fastOut;
          } else {
            const bRes = await hBodyVal!(rawBody, allowBodyCoercion);
            if (!bRes.success) {
              return finalizeValidationFailure(
                "body",
                bRes.issues ?? [],
                rawParams,
                getRawSearch(),
                config,
                options,
                eventOrRequest,
                request,
                getEvent,
                isPage,
                next,
                { rawBody },
              );
            }
            event.body = bRes.data;
          }
        } else {
          const bRes = await hBodyVal!(rawBody, allowBodyCoercion);
          if (!bRes.success) {
            return finalizeValidationFailure(
              "body",
              bRes.issues ?? [],
              rawParams,
              getRawSearch(),
              config,
              options,
              eventOrRequest,
              request,
              getEvent,
              isPage,
              next,
              { rawBody },
            );
          }
          event.body = bRes.data;
        }
      } else if (beforeHBody && hBodyVal !== undefined) {
        const { result: parsedBodyOutcome, allowBodyCoercion } =
          await parseRequestBodyWithMeta(request, adapter, options.maxBodySize);
        if (!parsedBodyOutcome.success) {
          return finalizeValidationFailure(
            "body",
            parsedBodyOutcome.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
          );
        }
        const rawBody = parsedBodyOutcome.data;
        const fastBody = allowBodyCoercion ? fastCoercingBodyVal : fastStrictBodyVal;
        if (fastBody !== undefined) {
          const fastOut = fastBody(rawBody);
          if (fastOut !== FAST_VALIDATION_FAIL) {
            event.body = fastOut;
          } else {
            const bRes = await hBodyVal(rawBody, allowBodyCoercion);
            if (!bRes.success) {
              return finalizeValidationFailure(
                "body",
                bRes.issues ?? [],
                rawParams,
                getRawSearch(),
                config,
                options,
                eventOrRequest,
                request,
                getEvent,
                isPage,
                next,
                { rawBody },
              );
            }
            event.body = bRes.data;
          }
        } else {
          const bRes = await hBodyVal(rawBody, allowBodyCoercion);
          if (!bRes.success) {
            return finalizeValidationFailure(
              "body",
              bRes.issues ?? [],
              rawParams,
              getRawSearch(),
              config,
              options,
              eventOrRequest,
              request,
              getEvent,
              isPage,
              next,
              { rawBody },
            );
          }
          event.body = bRes.data;
        }
      }

      if (stage === "hMw") {
        const shortCircuit = await (pending as Promise<Response | undefined>);
        if (shortCircuit !== undefined) {
          return shortCircuit;
        }
      } else if (hMw !== undefined) {
        const shortCircuit = await runMiddlewareChainSyncFirst(hMw, event);
        if (shortCircuit !== undefined) {
          return shortCircuit;
        }
      }

      return await invokeHandlerAndFinalize(
        event,
        rawParams,
        curRawSearch ?? EMPTY_RECORD,
        eventOrRequest,
        request,
        next,
      );
    } catch (err) {
      return await handleThrownRouteError(err, options, request, event);
    }
  }

  function dispatchValidated(
    eventOrRequest: MiddlewareInput,
    request: Request,
    rawParams: Record<string, string | undefined>,
    searchStr: string,
    next: MiddlewareNext,
  ): Response | Promise<Response> {
    let validatedParams = rawParams;
    let rawSearch: Record<string, unknown> | undefined;
    let validatedSearch: unknown = UNSET_EVENT_FIELD;
    let validatedHeaders: unknown = UNSET_EVENT_FIELD;
    let validatedCookies: unknown = UNSET_EVENT_FIELD;

    if (paramsVal !== undefined) {
      let fastOk = false;
      if (fastParamsVal !== undefined) {
        const fastOut = fastParamsVal(rawParams);
        if (fastOut !== FAST_VALIDATION_FAIL) {
          validatedParams = fastOut as Record<string, string | undefined>;
          fastOk = true;
        }
      }
      if (!fastOk) {
        const pOutcome = paramsVal(rawParams);
        if (isThenable(pOutcome)) {
          return continueAsyncFromStage(
            "params",
            pOutcome,
            eventOrRequest,
            request,
            rawParams,
            searchStr,
            rawSearch,
            validatedParams,
            validatedSearch,
            validatedHeaders,
            validatedCookies,
            undefined,
            undefined,
            undefined,
            next,
          );
        }
        if (!pOutcome.success) {
          rawSearch = searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD;
          return finalizeValidationFailure(
            "params",
            pOutcome.issues ?? [],
            rawParams,
            rawSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
          );
        }
        validatedParams = pOutcome.data as Record<string, string | undefined>;
      }
    }

    if (routeSearchVal !== undefined) {
      let fastOk = false;
      if (fastRouteQueryParser !== undefined) {
        const fastOut = fastRouteQueryParser(searchStr);
        if (fastOut !== FAST_VALIDATION_FAIL) {
          validatedSearch = fastOut;
          fastOk = true;
        }
      }
      if (!fastOk) {
        rawSearch = searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD;
        if (fastRouteSearchVal !== undefined) {
          const fastOut = fastRouteSearchVal(rawSearch);
          if (fastOut !== FAST_VALIDATION_FAIL) {
            validatedSearch = fastOut;
            fastOk = true;
          }
        }
      }
      if (!fastOk) {
        const sOutcome = routeSearchVal(rawSearch!);
        if (isThenable(sOutcome)) {
          return continueAsyncFromStage(
            "routeSearch",
            sOutcome,
            eventOrRequest,
            request,
            rawParams,
            searchStr,
            rawSearch,
            validatedParams,
            validatedSearch,
            validatedHeaders,
            validatedCookies,
            undefined,
            undefined,
            undefined,
            next,
          );
        }
        if (!sOutcome.success) {
          return finalizeValidationFailure(
            "search",
            sOutcome.issues ?? [],
            rawParams,
            rawSearch!,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
          );
        }
        validatedSearch = sOutcome.data;
      }
    }

    if (routeHeadersVal !== undefined) {
      const rawHeaders = parseRequestHeaders(request.headers, adapter);
      let fastOk = false;
      if (fastRouteHeadersVal !== undefined) {
        const fastOut = fastRouteHeadersVal(rawHeaders);
        if (fastOut !== FAST_VALIDATION_FAIL) {
          validatedHeaders = fastOut;
          fastOk = true;
        }
      }
      if (!fastOk) {
        const hOutcome = routeHeadersVal(rawHeaders);
        if (isThenable(hOutcome)) {
          return continueAsyncFromStage(
            "routeHeaders",
            hOutcome,
            eventOrRequest,
            request,
            rawParams,
            searchStr,
            rawSearch,
            validatedParams,
            validatedSearch,
            validatedHeaders,
            validatedCookies,
            rawHeaders,
            undefined,
            undefined,
            next,
          );
        }
        if (!hOutcome.success) {
          rawSearch = rawSearch ?? (searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD);
          return finalizeValidationFailure(
            "headers",
            hOutcome.issues ?? [],
            rawParams,
            rawSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawHeaders },
          );
        }
        validatedHeaders = hOutcome.data;
      }
    }

    if (routeCookiesVal !== undefined) {
      const rawCookies = parseRequestCookies(request.headers.get("cookie"));
      let fastOk = false;
      if (fastRouteCookiesVal !== undefined) {
        const fastOut = fastRouteCookiesVal(rawCookies);
        if (fastOut !== FAST_VALIDATION_FAIL) {
          validatedCookies = fastOut;
          fastOk = true;
        }
      }
      if (!fastOk) {
        const cOutcome = routeCookiesVal(rawCookies);
        if (isThenable(cOutcome)) {
          return continueAsyncFromStage(
            "routeCookies",
            cOutcome,
            eventOrRequest,
            request,
            rawParams,
            searchStr,
            rawSearch,
            validatedParams,
            validatedSearch,
            validatedHeaders,
            validatedCookies,
            undefined,
            rawCookies,
            undefined,
            next,
          );
        }
        if (!cOutcome.success) {
          rawSearch = rawSearch ?? (searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD);
          return finalizeValidationFailure(
            "cookies",
            cOutcome.issues ?? [],
            rawParams,
            rawSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
            { rawCookies },
          );
        }
        validatedCookies = cOutcome.data;
      }
    }

    const event = createEventForDispatch(
      eventOrRequest,
      request,
      validatedParams,
      validatedSearch,
      searchStr,
      validatedHeaders,
      validatedCookies,
      adapter,
      options,
      getEvent,
      isFetchMode,
    );

    try {
      if (routeMw !== undefined) {
        const routeMwRes = runMiddlewareChainSyncFirst(routeMw, event);
        if (isThenable(routeMwRes)) {
          return continueAsyncFromStage(
            "routeMw",
            routeMwRes,
            eventOrRequest,
            request,
            rawParams,
            searchStr,
            rawSearch,
            validatedParams,
            validatedSearch,
            validatedHeaders,
            validatedCookies,
            undefined,
            undefined,
            event,
            next,
          );
        }
        if (routeMwRes !== undefined) {
          return routeMwRes;
        }
      }

      if (hSearchVal !== undefined) {
        let fastOk = false;
        if (fastHQueryParser !== undefined && rawSearch === undefined) {
          const fastOut = fastHQueryParser(searchStr);
          if (fastOut !== FAST_VALIDATION_FAIL) {
            event.search = fastOut;
            fastOk = true;
          }
        }
        if (!fastOk) {
          rawSearch = rawSearch ?? (searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD);
          if (fastHSearchVal !== undefined) {
            const fastOut = fastHSearchVal(rawSearch);
            if (fastOut !== FAST_VALIDATION_FAIL) {
              event.search = fastOut;
              fastOk = true;
            }
          }
        }
        if (!fastOk) {
          const sOutcome = hSearchVal(rawSearch!);
          if (isThenable(sOutcome)) {
            return continueAsyncFromStage(
              "hSearch",
              sOutcome,
              eventOrRequest,
              request,
              rawParams,
              searchStr,
              rawSearch,
              validatedParams,
              validatedSearch,
              validatedHeaders,
              validatedCookies,
              undefined,
              undefined,
              event,
              next,
            );
          }
          if (!sOutcome.success) {
            return finalizeValidationFailure(
              "search",
              sOutcome.issues ?? [],
              rawParams,
              rawSearch!,
              config,
              options,
              eventOrRequest,
              request,
              getEvent,
              isPage,
              next,
            );
          }
          event.search = sOutcome.data;
        }
      }

      if (hHeadersVal !== undefined) {
        const rawHeaders = parseRequestHeaders(request.headers, adapter);
        let fastOk = false;
        if (fastHHeadersVal !== undefined) {
          const fastOut = fastHHeadersVal(rawHeaders);
          if (fastOut !== FAST_VALIDATION_FAIL) {
            event.headers = fastOut;
            fastOk = true;
          }
        }
        if (!fastOk) {
          const hOutcome = hHeadersVal(rawHeaders);
          if (isThenable(hOutcome)) {
            return continueAsyncFromStage(
              "hHeaders",
              hOutcome,
              eventOrRequest,
              request,
              rawParams,
              searchStr,
              rawSearch,
              validatedParams,
              validatedSearch,
              validatedHeaders,
              validatedCookies,
              rawHeaders,
              undefined,
              event,
              next,
            );
          }
          if (!hOutcome.success) {
            rawSearch = rawSearch ?? (searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD);
            return finalizeValidationFailure(
              "headers",
              hOutcome.issues ?? [],
              rawParams,
              rawSearch,
              config,
              options,
              eventOrRequest,
              request,
              getEvent,
              isPage,
              next,
              { rawHeaders },
            );
          }
          event.headers = hOutcome.data;
        }
      }

      if (hCookiesVal !== undefined) {
        const rawCookies = parseRequestCookies(request.headers.get("cookie"));
        let fastOk = false;
        if (fastHCookiesVal !== undefined) {
          const fastOut = fastHCookiesVal(rawCookies);
          if (fastOut !== FAST_VALIDATION_FAIL) {
            event.cookies = fastOut;
            fastOk = true;
          }
        }
        if (!fastOk) {
          const cOutcome = hCookiesVal(rawCookies);
          if (isThenable(cOutcome)) {
            return continueAsyncFromStage(
              "hCookies",
              cOutcome,
              eventOrRequest,
              request,
              rawParams,
              searchStr,
              rawSearch,
              validatedParams,
              validatedSearch,
              validatedHeaders,
              validatedCookies,
              undefined,
              rawCookies,
              event,
              next,
            );
          }
          if (!cOutcome.success) {
            rawSearch = rawSearch ?? (searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD);
            return finalizeValidationFailure(
              "cookies",
              cOutcome.issues ?? [],
              rawParams,
              rawSearch,
              config,
              options,
              eventOrRequest,
              request,
              getEvent,
              isPage,
              next,
              { rawCookies },
            );
          }
          event.cookies = cOutcome.data;
        }
      }

      if (hBodyVal !== undefined) {
        const bodyPromise = parseRequestBodyWithMeta(request, adapter, options.maxBodySize);
        return continueAsyncFromStage(
          "hBody",
          bodyPromise,
          eventOrRequest,
          request,
          rawParams,
          searchStr,
          rawSearch,
          validatedParams,
          validatedSearch,
          validatedHeaders,
          validatedCookies,
          undefined,
          undefined,
          event,
          next,
        );
      }

      if (hMw !== undefined) {
        const hMwRes = runMiddlewareChainSyncFirst(hMw, event);
        if (isThenable(hMwRes)) {
          return continueAsyncFromStage(
            "hMw",
            hMwRes,
            eventOrRequest,
            request,
            rawParams,
            searchStr,
            rawSearch,
            validatedParams,
            validatedSearch,
            validatedHeaders,
            validatedCookies,
            undefined,
            undefined,
            event,
            next,
          );
        }
        if (hMwRes !== undefined) {
          return hMwRes;
        }
      }

      return invokeHandlerAndFinalize(
        event,
        rawParams,
        rawSearch ?? EMPTY_RECORD,
        eventOrRequest,
        request,
        next,
      );
    } catch (err) {
      return handleThrownRouteError(err, options, request, event);
    }
  }

  // Dedicated single-target fast-paths for the most common validated API shapes.
  // Each falls back immediately to `dispatchValidated` on sentinel failure or non-fast requests.
  const hasOnlyParams =
    fastParamsVal !== undefined &&
    routeSearchVal === undefined &&
    routeHeadersVal === undefined &&
    routeCookiesVal === undefined &&
    routeMw === undefined &&
    hSearchVal === undefined &&
    hHeadersVal === undefined &&
    hCookiesVal === undefined &&
    hBodyVal === undefined &&
    hMw === undefined &&
    responseValidators === undefined;

  if (hasOnlyParams) {
    return function dispatchParamsOnly(eventOrRequest, request, rawParams, searchStr, next) {
      const vp = fastParamsVal(rawParams);
      if (vp === FAST_VALIDATION_FAIL) {
        return dispatchValidated(eventOrRequest, request, rawParams, searchStr, next);
      }
      const event = createEventForDispatch(
        eventOrRequest,
        request,
        vp as Record<string, string | undefined>,
        UNSET_EVENT_FIELD,
        searchStr,
        UNSET_EVENT_FIELD,
        UNSET_EVENT_FIELD,
        adapter,
        options,
        getEvent,
        isFetchMode,
      );
      try {
        const result = handlerFn(event);
        if (result === undefined) {
          return handleUndefinedHandlerResult(method, isPage, request.url, next);
        }
        if (result instanceof Response) {
          return result;
        }
        if (isThenable(result)) {
          return Promise.resolve(result).then(
            (resolved) =>
              resolved === undefined
                ? handleUndefinedHandlerResult(method, isPage, request.url, next)
                : toResponse(resolved),
            (err) => handleThrownRouteError(err, options, request, event),
          );
        }
        return toResponse(result);
      } catch (err) {
        return handleThrownRouteError(err, options, request, event);
      }
    };
  }

  const hasOnlyRouteSearch =
    fastRouteQueryParser !== undefined &&
    paramsVal === undefined &&
    routeHeadersVal === undefined &&
    routeCookiesVal === undefined &&
    routeMw === undefined &&
    hSearchVal === undefined &&
    hHeadersVal === undefined &&
    hCookiesVal === undefined &&
    hBodyVal === undefined &&
    hMw === undefined &&
    responseValidators === undefined;

  if (hasOnlyRouteSearch) {
    return function dispatchRouteSearchOnly(eventOrRequest, request, rawParams, searchStr, next) {
      const vs = fastRouteQueryParser(searchStr);
      if (vs === FAST_VALIDATION_FAIL) {
        return dispatchValidated(eventOrRequest, request, rawParams, searchStr, next);
      }
      const event = createEventForDispatch(
        eventOrRequest,
        request,
        rawParams,
        vs,
        searchStr,
        UNSET_EVENT_FIELD,
        UNSET_EVENT_FIELD,
        adapter,
        options,
        getEvent,
        isFetchMode,
      );
      try {
        const result = handlerFn(event);
        if (result === undefined) {
          return handleUndefinedHandlerResult(method, isPage, request.url, next);
        }
        if (result instanceof Response) {
          return result;
        }
        if (isThenable(result)) {
          return Promise.resolve(result).then(
            (resolved) =>
              resolved === undefined
                ? handleUndefinedHandlerResult(method, isPage, request.url, next)
                : toResponse(resolved),
            (err) => handleThrownRouteError(err, options, request, event),
          );
        }
        return toResponse(result);
      } catch (err) {
        return handleThrownRouteError(err, options, request, event);
      }
    };
  }

  const hasOnlyJsonBody =
    fastStrictBodyVal !== undefined &&
    hBodyVal !== undefined &&
    paramsVal === undefined &&
    routeSearchVal === undefined &&
    routeHeadersVal === undefined &&
    routeCookiesVal === undefined &&
    routeMw === undefined &&
    hSearchVal === undefined &&
    hHeadersVal === undefined &&
    hCookiesVal === undefined &&
    hMw === undefined &&
    responseValidators === undefined;

  if (hasOnlyJsonBody) {
    const maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;
    const readJsonFn = adapter.readJson;
    return function dispatchBodyOnlyJson(eventOrRequest, request, rawParams, searchStr, next) {
      const clHeader = request.headers.get("content-length");
      if (clHeader === null || clHeader.length === 0) {
        return dispatchValidated(eventOrRequest, request, rawParams, searchStr, next);
      }
      const cl = Number(clHeader);
      if (
        Number.isNaN(cl) ||
        cl <= 0 ||
        cl > maxBodySize ||
        request.headers.get("transfer-encoding") !== null
      ) {
        return dispatchValidated(eventOrRequest, request, rawParams, searchStr, next);
      }
      const ctHeader = request.headers.get("content-type");
      if (
        ctHeader !== null &&
        ctHeader.length > 0 &&
        ctHeader !== "application/json" &&
        !ctHeader.startsWith("application/json;")
      ) {
        return dispatchValidated(eventOrRequest, request, rawParams, searchStr, next);
      }

      const jsonPromise = readJsonFn ? readJsonFn(request) : request.json();
      return jsonPromise.then(
        (rawBody) => {
          const vb = fastStrictBodyVal(rawBody);
          if (vb === FAST_VALIDATION_FAIL) {
            return Promise.resolve(hBodyVal(rawBody, false)).then((bRes) => {
              if (!bRes.success) {
                return finalizeValidationFailure(
                  "body",
                  bRes.issues ?? [],
                  rawParams,
                  searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD,
                  config,
                  options,
                  eventOrRequest,
                  request,
                  getEvent,
                  isPage,
                  next,
                  { rawBody },
                );
              }
              const event = createEventForDispatch(
                eventOrRequest,
                request,
                rawParams,
                UNSET_EVENT_FIELD,
                searchStr,
                UNSET_EVENT_FIELD,
                UNSET_EVENT_FIELD,
                adapter,
                options,
                getEvent,
                isFetchMode,
              );
              event.body = bRes.data;
              return invokeHandlerAndFinalize(
                event,
                rawParams,
                EMPTY_RECORD,
                eventOrRequest,
                request,
                next,
              );
            });
          }
          const event = createEventForDispatch(
            eventOrRequest,
            request,
            rawParams,
            UNSET_EVENT_FIELD,
            searchStr,
            UNSET_EVENT_FIELD,
            UNSET_EVENT_FIELD,
            adapter,
            options,
            getEvent,
            isFetchMode,
          );
          event.body = vb;
          try {
            const result = handlerFn(event);
            if (result === undefined) {
              return handleUndefinedHandlerResult(method, isPage, request.url, next);
            }
            if (result instanceof Response) {
              return result;
            }
            if (isThenable(result)) {
              return Promise.resolve(result).then(
                (resolved) =>
                  resolved === undefined
                    ? handleUndefinedHandlerResult(method, isPage, request.url, next)
                    : toResponse(resolved),
                (err) => handleThrownRouteError(err, options, request, event),
              );
            }
            return toResponse(result);
          } catch (err) {
            return handleThrownRouteError(err, options, request, event);
          }
        },
        () =>
          finalizeValidationFailure(
            "body",
            [{ message: "Invalid JSON payload in request body" }],
            rawParams,
            searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            isPage,
            next,
          ),
      );
    };
  }

  return dispatchValidated;
}

function compileValidationOnlyPageDispatcher(
  meta: RouteNodeMeta,
  options: MiddlewareOptions,
  adapter: RuntimeAdapter,
  getEvent: (req?: Request) => APIEvent,
  isFetchMode: boolean,
): CompiledRouteDispatcher {
  return function dispatchValidationOnlyPage(
    eventOrRequest,
    request,
    rawParams,
    searchStr,
    next,
  ) {
    const config = resolveRouteConfig(meta);
    const flags = meta.flags;
    if ((flags & ACTIVE_ROUTE_SCHEMA_MASK) === 0) {
      return next();
    }

    const paramsVal =
      (flags & ROUTE_FLAG_HAS_PARAMS_SCHEMA) !== 0 ? meta.compiledParamsValidator : undefined;
    const searchVal =
      (flags & ROUTE_FLAG_HAS_SEARCH_SCHEMA) !== 0 ? meta.compiledSearchValidator : undefined;
    const headersVal =
      (flags & ROUTE_FLAG_HAS_HEADERS_SCHEMA) !== 0 ? meta.compiledHeadersValidator : undefined;
    const cookiesVal =
      (flags & ROUTE_FLAG_HAS_COOKIES_SCHEMA) !== 0 ? meta.compiledCookiesValidator : undefined;
    const mw = (flags & ROUTE_FLAG_HAS_MIDDLEWARE) !== 0 ? meta.middleware : undefined;

    const runAsync = async (
      stage: "params" | "search" | "headers" | "cookies" | "mw",
      pending: unknown,
      curParams: Record<string, string | undefined>,
      curSearch: unknown,
      curRawSearch: Record<string, unknown> | undefined,
      curHeaders: unknown,
      curCookies: unknown,
      rawHeadersFail?: Record<string, string | undefined>,
      rawCookiesFail?: Record<string, string | undefined>,
      existingEvent?: APIEvent,
    ): Promise<Response> => {
      const getRawSearch = () => {
        if (curRawSearch === undefined) {
          curRawSearch = searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD;
        }
        return curRawSearch;
      };
      if (stage === "params") {
        const res = (await pending) as ValidationResult<unknown>;
        if (!res.success) {
          return finalizeValidationFailure(
            "params",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            true,
            next,
          );
        }
        curParams = res.data as Record<string, string | undefined>;
      }
      if (stage === "search") {
        const res = (await pending) as ValidationResult<unknown>;
        if (!res.success) {
          return finalizeValidationFailure(
            "search",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            true,
            next,
          );
        }
        curSearch = res.data;
      } else if (stage === "params" && searchVal !== undefined) {
        const rSearch = getRawSearch();
        const res = await searchVal(rSearch);
        if (!res.success) {
          return finalizeValidationFailure(
            "search",
            res.issues ?? [],
            rawParams,
            rSearch,
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            true,
            next,
          );
        }
        curSearch = res.data;
      }
      if (stage === "headers") {
        const res = (await pending) as ValidationResult<unknown>;
        if (!res.success) {
          return finalizeValidationFailure(
            "headers",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            true,
            next,
            { rawHeaders: rawHeadersFail },
          );
        }
        curHeaders = res.data;
      } else if ((stage === "params" || stage === "search") && headersVal !== undefined) {
        const rHeaders = parseRequestHeaders(request.headers, adapter);
        const res = await headersVal(rHeaders);
        if (!res.success) {
          return finalizeValidationFailure(
            "headers",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            true,
            next,
            { rawHeaders: rHeaders },
          );
        }
        curHeaders = res.data;
      }
      if (stage === "cookies") {
        const res = (await pending) as ValidationResult<unknown>;
        if (!res.success) {
          return finalizeValidationFailure(
            "cookies",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            true,
            next,
            { rawCookies: rawCookiesFail },
          );
        }
        curCookies = res.data;
      } else if (
        (stage === "params" || stage === "search" || stage === "headers") &&
        cookiesVal !== undefined
      ) {
        const rCookies = parseRequestCookies(request.headers.get("cookie"));
        const res = await cookiesVal(rCookies);
        if (!res.success) {
          return finalizeValidationFailure(
            "cookies",
            res.issues ?? [],
            rawParams,
            getRawSearch(),
            config,
            options,
            eventOrRequest,
            request,
            getEvent,
            true,
            next,
            { rawCookies: rCookies },
          );
        }
        curCookies = res.data;
      }
      const event =
        existingEvent ??
        createEventForDispatch(
          eventOrRequest,
          request,
          curParams,
          curSearch,
          searchStr,
          curHeaders,
          curCookies,
          adapter,
          options,
          getEvent,
          isFetchMode,
        );
      if (stage === "mw") {
        const shortCircuit = await (pending as Promise<Response | undefined>);
        if (shortCircuit !== undefined) {
          return shortCircuit;
        }
      } else if (mw !== undefined) {
        const shortCircuit = await runMiddlewareChainSyncFirst(mw, event);
        if (shortCircuit !== undefined) {
          return shortCircuit;
        }
      }
      return next();
    };

    let curParams = rawParams;
    let rawSearch: Record<string, unknown> | undefined;
    let curSearch: unknown = EMPTY_RECORD;
    let curHeaders: unknown = UNSET_EVENT_FIELD;
    let curCookies: unknown = UNSET_EVENT_FIELD;

    if (paramsVal !== undefined) {
      const pOutcome = paramsVal(rawParams);
      if (isThenable(pOutcome)) {
        return runAsync("params", pOutcome, curParams, curSearch, rawSearch, curHeaders, curCookies);
      }
      if (!pOutcome.success) {
        rawSearch = searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD;
        return finalizeValidationFailure(
          "params",
          pOutcome.issues ?? [],
          rawParams,
          rawSearch,
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          true,
          next,
        );
      }
      curParams = pOutcome.data as Record<string, string | undefined>;
    }

    if (searchVal !== undefined) {
      rawSearch = searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD;
      const sOutcome = searchVal(rawSearch);
      if (isThenable(sOutcome)) {
        return runAsync("search", sOutcome, curParams, curSearch, rawSearch, curHeaders, curCookies);
      }
      if (!sOutcome.success) {
        return finalizeValidationFailure(
          "search",
          sOutcome.issues ?? [],
          rawParams,
          rawSearch,
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          true,
          next,
        );
      }
      curSearch = sOutcome.data;
    } else if (searchStr) {
      rawSearch = adapter.parseQuery(searchStr);
      curSearch = rawSearch;
    }

    if (headersVal !== undefined) {
      const rawHeaders = parseRequestHeaders(request.headers, adapter);
      const hOutcome = headersVal(rawHeaders);
      if (isThenable(hOutcome)) {
        return runAsync(
          "headers",
          hOutcome,
          curParams,
          curSearch,
          rawSearch,
          curHeaders,
          curCookies,
          rawHeaders,
        );
      }
      if (!hOutcome.success) {
        rawSearch = rawSearch ?? (searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD);
        return finalizeValidationFailure(
          "headers",
          hOutcome.issues ?? [],
          rawParams,
          rawSearch,
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          true,
          next,
          { rawHeaders },
        );
      }
      curHeaders = hOutcome.data;
    }

    if (cookiesVal !== undefined) {
      const rawCookies = parseRequestCookies(request.headers.get("cookie"));
      const cOutcome = cookiesVal(rawCookies);
      if (isThenable(cOutcome)) {
        return runAsync(
          "cookies",
          cOutcome,
          curParams,
          curSearch,
          rawSearch,
          curHeaders,
          curCookies,
          undefined,
          rawCookies,
        );
      }
      if (!cOutcome.success) {
        rawSearch = rawSearch ?? (searchStr ? adapter.parseQuery(searchStr) : EMPTY_RECORD);
        return finalizeValidationFailure(
          "cookies",
          cOutcome.issues ?? [],
          rawParams,
          rawSearch,
          config,
          options,
          eventOrRequest,
          request,
          getEvent,
          true,
          next,
          { rawCookies },
        );
      }
      curCookies = cOutcome.data;
    }

    const event = createEventForDispatch(
      eventOrRequest,
      request,
      curParams,
      curSearch,
      searchStr,
      curHeaders,
      curCookies,
      adapter,
      options,
      getEvent,
      isFetchMode,
    );

    if (mw !== undefined) {
      const mwRes = runMiddlewareChainSyncFirst(mw, event);
      if (isThenable(mwRes)) {
        return runAsync(
          "mw",
          mwRes,
          curParams,
          curSearch,
          rawSearch,
          curHeaders,
          curCookies,
          undefined,
          undefined,
          event,
        );
      }
      if (mwRes !== undefined) {
        return mwRes;
      }
    }

    return next();
  };
}

function compileHandlerRefDispatcher(
  method: HttpMethod,
  meta: RouteNodeMeta,
  rawRef: MiddlewareHandlerRef,
  isPage: boolean,
  options: MiddlewareOptions,
  adapter: RuntimeAdapter,
  getEvent: (req?: Request) => APIEvent,
  isFetchMode: boolean,
  replaceSelf: (resolved: CompiledRouteDispatcher) => void,
  requireCache: WeakMap<MiddlewareHandlerRef, Record<string, unknown>>,
  importCache: WeakMap<MiddlewareHandlerRef, Promise<Record<string, unknown>>>,
): CompiledRouteDispatcher {
  if ("require" in rawRef) {
    let cachedMod: Record<string, unknown> | null = requireCache.get(rawRef) ?? null;
    try {
      const mod = cachedMod ?? (rawRef.require() as Record<string, unknown>);
      cachedMod = mod;
      requireCache.set(rawRef, mod);
      const handlerFn = method === "HEAD" ? mod.HEAD || mod.GET : mod[method];
      if (typeof handlerFn !== "function") {
        return passthroughDispatcher;
      }
      const config = resolveRouteConfig(meta);
      if (config !== undefined || !meta.route.$$route) {
        const handlerMeta = getAPIHandlerMeta(handlerFn);
        return compileSpecializedDispatcher(
          method,
          meta,
          handlerFn as (event?: APIEvent) => unknown,
          handlerMeta,
          isPage,
          options,
          adapter,
          getEvent,
          isFetchMode,
        );
      }
      // Route config still circularly initializing; defer compilation to first hit
    } catch {
      // Module may still be evaluating during circular SSR import; resolve lazily on first hit
    }

    let compiled: CompiledRouteDispatcher | null = null;
    return function lazyRequireDispatcher(eventOrRequest, request, params, searchStr, next) {
      if (compiled === null) {
        const mod = cachedMod ?? requireCache.get(rawRef) ?? (rawRef.require() as Record<string, unknown>);
        cachedMod = mod;
        requireCache.set(rawRef, mod);
        const handlerFn = method === "HEAD" ? mod.HEAD || mod.GET : mod[method];
        if (typeof handlerFn !== "function") {
          compiled = passthroughDispatcher;
        } else {
          resolveRouteConfig(meta);
          const handlerMeta = getAPIHandlerMeta(handlerFn);
          compiled = compileSpecializedDispatcher(
            method,
            meta,
            handlerFn as (event?: APIEvent) => unknown,
            handlerMeta,
            isPage,
            options,
            adapter,
            getEvent,
            isFetchMode,
          );
        }
        replaceSelf(compiled);
      }
      return compiled(eventOrRequest, request, params, searchStr, next);
    };
  }

  let importPromise: Promise<CompiledRouteDispatcher> | null = null;
  return function lazyImportDispatcher(eventOrRequest, request, params, searchStr, next) {
    if (importPromise === null) {
      let modPromise = importCache.get(rawRef);
      if (modPromise === undefined) {
        modPromise = rawRef.import().then((m) => m as Record<string, unknown>);
        importCache.set(rawRef, modPromise);
      }
      importPromise = modPromise.then((mod) => {
        const handlerFn = method === "HEAD" ? mod.HEAD || mod.GET : mod[method];
        let compiled: CompiledRouteDispatcher;
        if (typeof handlerFn !== "function") {
          compiled = passthroughDispatcher;
        } else {
          resolveRouteConfig(meta);
          const handlerMeta = getAPIHandlerMeta(handlerFn);
          compiled = compileSpecializedDispatcher(
            method,
            meta,
            handlerFn as (event?: APIEvent) => unknown,
            handlerMeta,
            isPage,
            options,
            adapter,
            getEvent,
            isFetchMode,
          );
        }
        replaceSelf(compiled);
        return compiled;
      });
    }
    return importPromise.then((compiled) =>
      compiled(eventOrRequest, request, params, searchStr, next),
    );
  };
}

/**
 * Compiles a route manifest into a zero-dependency two-tier HTTP router with
 * per-method static lookup tables, a zero-split dynamic trie, and specialized
 * sync-first per-route dispatchers.
 */
export function buildCompiledRouter(
  routes: readonly MiddlewareRouteEntry[],
  options: MiddlewareOptions,
  adapter: RuntimeAdapter,
  getEvent: (req?: Request) => APIEvent,
  isFetchMode: boolean,
): CompiledRouter {
  const staticGet = Object.create(null) as Record<string, CompiledRouteDispatcher>;
  const staticPost = Object.create(null) as Record<string, CompiledRouteDispatcher>;
  const otherStatic = Object.create(null) as Record<
    string,
    Record<string, CompiledRouteDispatcher>
  >;
  let dynamicGet: DynamicRouteNode | null = null;
  let dynamicPost: DynamicRouteNode | null = null;
  const otherDynamic = Object.create(null) as Record<string, DynamicRouteNode>;
  const entries: CompiledMethodRouteEntry[] = [];

  const getStaticTable = (method: HttpMethod): Record<string, CompiledRouteDispatcher> => {
    if (method === "GET") return staticGet;
    if (method === "POST") return staticPost;
    let tbl = otherStatic[method];
    if (tbl === undefined) {
      tbl = Object.create(null) as Record<string, CompiledRouteDispatcher>;
      otherStatic[method] = tbl;
    }
    return tbl;
  };

  const getDynamicRoot = (method: HttpMethod): DynamicRouteNode => {
    if (method === "GET") {
      if (dynamicGet === null) dynamicGet = createDynamicNode();
      return dynamicGet;
    }
    if (method === "POST") {
      if (dynamicPost === null) dynamicPost = createDynamicNode();
      return dynamicPost;
    }
    let root = otherDynamic[method];
    if (root === undefined) {
      root = createDynamicNode();
      otherDynamic[method] = root;
    }
    return root;
  };

  const registerRoute = (
    method: HttpMethod,
    rawPath: string,
    normalizedPath: string,
    isPage: boolean,
    isValidationOnlyPage: boolean,
    createDispatcher: (
      replaceSelf: (resolved: CompiledRouteDispatcher) => void,
    ) => CompiledRouteDispatcher,
  ): void => {
    const isWildcard = normalizedPath.includes("*");
    const isStatic = !isWildcard && !normalizedPath.includes(":");
    if (isStatic) {
      const tbl = getStaticTable(method);
      const dispatcher = createDispatcher((resolved) => {
        tbl[normalizedPath] = resolved;
      });
      tbl[normalizedPath] = dispatcher;
      entries.push({
        method,
        rawPath,
        normalizedPath,
        isStatic: true,
        isWildcard: false,
        isPage,
        isValidationOnlyPage,
        dispatcher,
      });
    } else {
      const root = getDynamicRoot(method);
      let nodeRef: DynamicRouteNode | null = null;
      const dispatcher = createDispatcher((resolved) => {
        if (nodeRef !== null) {
          nodeRef.dispatcher = resolved;
        }
      });
      nodeRef = insertDynamicRoute(root, normalizedPath, dispatcher);
      entries.push({
        method,
        rawPath,
        normalizedPath,
        isStatic: false,
        isWildcard,
        isPage,
        isValidationOnlyPage,
        dispatcher,
      });
    }
  };

  const seenApiRadixPaths = new Set<string>();
  const seenStandardHttpPaths = new Map<string, string>();
  const configuredPageRadixPaths = new Set<string>();
  const requireCache = new WeakMap<MiddlewareHandlerRef, Record<string, unknown>>();
  const importCache = new WeakMap<MiddlewareHandlerRef, Promise<Record<string, unknown>>>();
  const routeLen = routes.length;

  for (let i = 0; i < routeLen; i++) {
    const route = routes[i];
    const hasAnyHttp = Boolean(
      route.$HEAD ||
        route.$GET ||
        route.$POST ||
        route.$PUT ||
        route.$PATCH ||
        route.$DELETE ||
        route.$QUERY ||
        route.$OPTIONS,
    );
    if (hasAnyHttp) {
      seenApiRadixPaths.add(toRadixPath(route.path));
    } else if (route.page === true && route.$$route) {
      configuredPageRadixPaths.add(toRadixPath(route.path));
    }
  }

  for (let i = 0; i < routeLen; i++) {
    const route = routes[i];
    const rawRadix = toRadixPath(route.path);
    const normalizedPath = normalizeRoutePattern(route.path);
    const eagerConfig = extractRouteConfig(route);

    const hasStandardHttp = Boolean(
      route.$HEAD ||
        route.$GET ||
        route.$POST ||
        route.$PUT ||
        route.$PATCH ||
        route.$DELETE,
    );
    const hasAdditionalHttp = Boolean(route.$QUERY || route.$OPTIONS);

    if (hasStandardHttp || hasAdditionalHttp) {
      if (/:[^/]*\?/g.test(rawRadix)) {
        throw new Error(`Optional parameters are not supported in API routes: ${rawRadix}`);
      }
      if (hasStandardHttp) {
        const existing = seenStandardHttpPaths.get(rawRadix);
        if (existing !== undefined) {
          throw new Error(
            `Duplicate API routes for "${rawRadix}" found at "${existing}" and "${route.path}"`,
          );
        }
        seenStandardHttpPaths.set(rawRadix, route.path);
      }

      for (let m = 0; m < METHOD_KEY_PAIRS.length; m++) {
        const [method, key] = METHOD_KEY_PAIRS[m];
        const rawRef = route[key];
        if (!rawRef) continue;
        const isPage =
          route.page === true && (method === "GET" || method === "HEAD");
        const baseFlags = isPage ? ROUTE_FLAG_IS_PAGE : ROUTE_FLAG_NONE;
        const meta = new RouteNodeMeta(route, baseFlags, eagerConfig);
        registerRoute(method, route.path, normalizedPath, isPage, false, (replaceSelf) =>
          compileHandlerRefDispatcher(
            method,
            meta,
            rawRef,
            isPage,
            options,
            adapter,
            getEvent,
            isFetchMode,
            replaceSelf,
            requireCache,
            importCache,
          ),
        );
      }

      // HEAD falls back to GET handler unless module defines $HEAD explicitly
      if (!route.$HEAD && route.$GET) {
        const isPage = route.page === true;
        const baseFlags = isPage ? ROUTE_FLAG_IS_PAGE : ROUTE_FLAG_NONE;
        const meta = new RouteNodeMeta(route, baseFlags, eagerConfig);
        registerRoute("HEAD", route.path, normalizedPath, isPage, false, (replaceSelf) =>
          compileHandlerRefDispatcher(
            "HEAD",
            meta,
            route.$GET!,
            isPage,
            options,
            adapter,
            getEvent,
            isFetchMode,
            replaceSelf,
            requireCache,
            importCache,
          ),
        );
      }
    } else if (route.page === true) {
      if (rawRadix && !seenApiRadixPaths.has(rawRadix) && !/:[^/]*\?/g.test(rawRadix)) {
        if (route.$$route) {
          seenApiRadixPaths.add(rawRadix);
          const meta = new RouteNodeMeta(
            route,
            ROUTE_FLAG_IS_PAGE | ROUTE_FLAG_VALIDATION_ONLY,
            eagerConfig,
          );
          const pageDispatcher = compileValidationOnlyPageDispatcher(
            meta,
            options,
            adapter,
            getEvent,
            isFetchMode,
          );
          registerRoute("GET", route.path, normalizedPath, true, true, () => pageDispatcher);
          registerRoute("HEAD", route.path, normalizedPath, true, true, () => pageDispatcher);
        } else if (!configuredPageRadixPaths.has(rawRadix) && !rawRadix.includes("*")) {
          seenApiRadixPaths.add(rawRadix);
          registerRoute("GET", route.path, normalizedPath, true, true, () => passthroughDispatcher);
          registerRoute("HEAD", route.path, normalizedPath, true, true, () => passthroughDispatcher);
        }
      }
    }
  }

  const basePath = options.base ?? "/";
  const isRootBase = basePath === "/";
  const normalizedBase = isRootBase
    ? "/"
    : basePath.endsWith("/")
      ? basePath.slice(0, -1)
      : basePath;

  const dispatchCore = (
    eventOrRequest: MiddlewareInput,
    request: Request,
    next: MiddlewareNext,
  ): Response | Promise<Response> => {
    const method = request.method;
    const url = request.url;

    let rawPath: string;
    let qIdx = -1;
    let searchStr = "";
    let usedFallbackParser = false;

    // Fast ASCII http:// / https:// path start scan (avoids indexOf("://") and object allocation)
    const pathStart =
      url.charCodeAt(0) === 104
        ? url.indexOf("/", url.charCodeAt(4) === 115 ? 8 : 7)
        : -1;

    if (pathStart !== -1) {
      qIdx = url.indexOf("?", pathStart);
      if (qIdx === -1) {
        const urlLen = url.length;
        rawPath = urlLen - pathStart === 1 ? "/" : url.slice(pathStart);
      } else {
        rawPath = qIdx - pathStart === 1 ? "/" : url.slice(pathStart, qIdx);
      }
      if (rawPath.length > 1 && rawPath.charCodeAt(rawPath.length - 1) === 47) {
        rawPath = rawPath.slice(0, -1);
      }
    } else {
      usedFallbackParser = true;
      const parsed = parseFastUrl(url, basePath);
      rawPath = parsed.pathname;
      if (rawPath.length > 1 && rawPath.charCodeAt(rawPath.length - 1) === 47) {
        rawPath = rawPath.slice(0, -1);
      }
      searchStr = parsed.searchStr;
    }

    const staticTable =
      method === "GET"
        ? staticGet
        : method === "POST"
          ? staticPost
          : otherStatic[method];

    const lookupPath =
      isRootBase || usedFallbackParser ? rawPath : stripPathBase(rawPath, normalizedBase);

    // Clean-path shortcut: registered static route keys never contain "\\", "//", or "#"
    if (staticTable !== undefined) {
      const staticDispatcher = staticTable[lookupPath];
      if (staticDispatcher !== undefined) {
        if (!usedFallbackParser && qIdx !== -1) {
          const hIdx = url.indexOf("#", qIdx + 1);
          searchStr = hIdx === -1 ? url.slice(qIdx + 1) : url.slice(qIdx + 1, hIdx);
        }
        return staticDispatcher(
          eventOrRequest,
          request,
          EMPTY_RECORD as Record<string, string | undefined>,
          searchStr,
          next,
        );
      }
    }

    let cleanPath = rawPath;
    if (!usedFallbackParser) {
      const hIdxInPath = rawPath.indexOf("#");
      if (hIdxInPath !== -1) {
        cleanPath = rawPath.slice(0, hIdxInPath);
        if (cleanPath.length > 1 && cleanPath.charCodeAt(cleanPath.length - 1) === 47) {
          cleanPath = cleanPath.slice(0, -1);
        }
      }
      const isDirty =
        (cleanPath.length > 1 && cleanPath.charCodeAt(1) === 47) ||
        cleanPath.indexOf("\\") !== -1;
      if (isDirty) {
        cleanPath = sanitizeDirtyPathname(cleanPath);
        if (cleanPath.length > 1 && cleanPath.charCodeAt(cleanPath.length - 1) === 47) {
          cleanPath = cleanPath.slice(0, -1);
        }
      }
      if (cleanPath !== rawPath && staticTable !== undefined) {
        const sanitizedLookup = isRootBase
          ? cleanPath
          : stripPathBase(cleanPath, normalizedBase);
        const staticDispatcher = staticTable[sanitizedLookup];
        if (staticDispatcher !== undefined) {
          if (qIdx !== -1 && hIdxInPath === -1) {
            const hIdx = url.indexOf("#", qIdx + 1);
            searchStr = hIdx === -1 ? url.slice(qIdx + 1) : url.slice(qIdx + 1, hIdx);
          }
          return staticDispatcher(
            eventOrRequest,
            request,
            EMPTY_RECORD as Record<string, string | undefined>,
            searchStr,
            next,
          );
        }
      }
      if (qIdx !== -1 && hIdxInPath === -1) {
        const hIdx = url.indexOf("#", qIdx + 1);
        searchStr = hIdx === -1 ? url.slice(qIdx + 1) : url.slice(qIdx + 1, hIdx);
      }
    }

    const dynamicRoot =
      method === "GET"
        ? dynamicGet
        : method === "POST"
          ? dynamicPost
          : otherDynamic[method] ?? null;

    if (dynamicRoot === null) {
      return next();
    }

    const dynamicLookup =
      usedFallbackParser || cleanPath === rawPath
        ? lookupPath
        : isRootBase
          ? cleanPath
          : stripPathBase(cleanPath, normalizedBase);

    return matchAndDispatchDynamic(
      dynamicRoot,
      dynamicLookup,
      eventOrRequest,
      request,
      searchStr,
      next,
    );
  };

  return {
    staticGet,
    dynamicGet,
    staticPost,
    dynamicPost,
    otherStatic,
    otherDynamic,
    entries,
    dispatch: dispatchCore,
    dispatchFetch(request: Request, onNotFound: () => Response | Promise<Response>) {
      return dispatchCore(request, request, onNotFound);
    },
  };
}
