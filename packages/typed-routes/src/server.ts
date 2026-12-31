/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Lean server runtime entry (`@skyjt/typed-routes/server`).
 * Excludes OpenAPI generation, documentation UI templates, request client, and URL builder
 * utilities for minimal startup memory footprint and Baseline RSS.
 */

export type {
  StandardSchemaV1,
  StandardSchemaResult,
  ZodLikeSchema,
  FunctionValidator,
  TypeValidator,
  InferOutput,
  InferInput,
  ValidationIssue,
  ValidationResult,
} from "./types/type-validator";

export type {
  RouteValidationTarget,
  RouteLocation,
  RouteConfig,
  DefinedRouteConfig,
  FileRouteEntry,
  FileRouteLazyRef,
  FileRouteEagerRef,
  MiddlewareRouteConfigModule,
  MiddlewareRouteConfigRef,
  MiddlewareHandlerRef,
  MiddlewareRouteEntry,
  TypedAPIEvent,
  TypedAPIHandler,
  APIMiddlewareResult,
  APIMiddleware,
  MergeMiddlewareContext,
  APIHandlerConfig,
  ConfiguredAPIHandler,
  RouteValidationTuple,
} from "./types/route-definition";
export { RouteValidationError } from "./types/route-definition";

export type {
  ProblemDetails,
  ValidationProblemDetails,
  ProblemOptions,
} from "./types/problem-details";
export { getHttpStatusTitle } from "./types/problem-details";

export {
  EMPTY_RECORD,
  isForbiddenKey,
  safeDecodeComponent,
  coercePrimitive,
  coerceRecord,
  coerceRecordIfChanged,
  normalizeSearchParams,
  parseFastQueryString,
} from "./schema/coercion";

export {
  ValidationOutcome,
  compileValidator,
  compileAsyncValidator,
  validateData,
  validateDataAsync,
  evaluateRouteTarget,
  hasFastValidator,
  isStandardSchema,
  isZodSchema,
  type CompiledValidator,
  type CompiledAsyncValidator,
} from "./schema/validator-adapter";

export { DefinedRoute, defineRoute } from "./router/define-route";
export {
  CompiledAPIHandlerMeta,
  defineMiddleware,
  registerAPIHandler,
  getAPIHandlerMeta,
} from "./router/api-handler";
export {
  TYPED_RESPONSE_META,
  TYPED_RESPONSE_BODY,
  attachTypedResponseMeta,
  getTypedResponseBody,
  getTypedResponseMeta,
  HttpError,
  json,
  problem,
  text,
  noContent,
  redirect,
  STATIC_JSON_HEADERS,
  STATIC_PROBLEM_HEADERS,
  STATIC_JSON_200_INIT,
  type TypedResponse,
  type TypedResponseRuntimeMeta,
  type HttpErrorOptions,
  type JsonResponseInit,
} from "./router/api-response";

export {
  type ValidationErrorHandlerArgs,
  type ApiErrorHandlerArgs,
  extractRequestPathname,
  defaultOnValidationError,
  defaultOnApiError,
} from "./middleware/error-handlers";
export {
  type ParsedUrl,
  RouteNodeMeta,
  createMiddleware,
  createFetchHandler,
  parseFastUrl,
  type HttpMethod,
  type HttpMethodKey,
  type MiddlewareOptions,
  type FetchHandlerOptions,
  type MiddlewareInput,
  type MiddlewareNext,
} from "./middleware/middleware";
export {
  type RuntimeAdapter,
  type RuntimeAdapterPreset,
  createRuntimeAdapter,
  resolveRuntimeAdapter,
  presetStandard,
  standardAdapter,
  presetBun,
  bunAdapter,
  toBunServeOptions,
  type BunRouteRequest,
  type BunNativeRouteHandler,
  type BunServeAdapterResult,
  presetNode,
  nodeAdapter,
  createNodeHandler,
  type NodeIncomingMessageLike,
  type NodeServerResponseLike,
} from "./adapters";
export {
  DEFAULT_MAX_BODY_SIZE,
  parseRequestBody,
  parseRequestCookies,
  parseRequestHeaders,
} from "./middleware/request-parsers";
