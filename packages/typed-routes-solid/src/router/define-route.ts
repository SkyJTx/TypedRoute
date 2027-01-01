/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { createComponent, type Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import {
  useParams,
  useSearchParams,
  useLocation,
  type Location,
  type RouteSectionProps,
} from "@solidjs/router";
import {
  CUSTOM_INSPECT_SYMBOL,
  EMPTY_RECORD,
  RouteValidationError,
  evaluateRouteTarget,
  hasFastValidator,
  inspectRoute,
  normalizeSearchParams,
  registerAPIHandler,
  type APIHandlerConfig,
  type APIMiddleware,
  type ConfiguredAPIHandler,
  type MergeMiddlewareContext,
  type RouteDebugSummary,
  type RouteValidationTuple,
  type TypeValidator,
  type InferOutput,
  type TypedAPIHandler,
  type OpenAPIOperationMeta,
} from "@skyjt/typed-routes";
import type {
  DefinedRouteObject,
  RouteAccessorTuple,
  SolidRouteConfig,
} from "~/types/solid-route";
import {
  RouteValidationProvider,
  createRouteAccessorTuple,
  useRouteValidationContext,
} from "~/context/route-context";
import {
  SOLID_ROUTE_PRELOAD,
  SOLID_ROUTE_WRAP_COMPONENT,
} from "~/interceptor/route-hooks";

export class SolidDefinedRoute<
  TParams = unknown,
  TSearch = unknown,
  TState = unknown,
  THash = unknown,
  TData = unknown,
  THeaders = undefined,
  TCookies = undefined,
> implements
    DefinedRouteObject<TParams, TSearch, TState, THash, TData, THeaders, TCookies>
{
  public readonly config: SolidRouteConfig<
    TParams,
    TSearch,
    TState,
    THash,
    TData,
    THeaders,
    TCookies
  >;

  public constructor(
    config: SolidRouteConfig<TParams, TSearch, TState, THash, TData, THeaders, TCookies>,
  ) {
    this.config = config;
  }

  public useParams(): RouteAccessorTuple<TParams> {
    const ctx = useRouteValidationContext<TParams, TSearch>();
    if (ctx) {
      return ctx.params;
    }
    const paramsSchema = this?.config?.params;
    const onError = this?.config?.onError;
    const raw = useParams();
    return createRouteAccessorTuple<TParams>(function computeValidatedParams() {
      if (!paramsSchema) {
        return [{ ...raw } as unknown as TParams, undefined];
      }
      if (hasFastValidator(paramsSchema)) {
        return evaluateRouteTarget<TParams>(
          "params",
          paramsSchema,
          raw,
          () => ({ rawParams: { ...raw }, rawSearch: EMPTY_RECORD }),
          onError,
        );
      }
      const rawParamsSnapshot: Record<string, string | undefined> = { ...raw };
      return evaluateRouteTarget<TParams>(
        "params",
        paramsSchema,
        rawParamsSnapshot,
        { rawParams: rawParamsSnapshot, rawSearch: EMPTY_RECORD },
        onError,
      );
    });
  }

  public useSearch(): RouteAccessorTuple<TSearch> {
    const ctx = useRouteValidationContext<TParams, TSearch>();
    if (ctx) {
      return ctx.search;
    }
    const searchSchema = this?.config?.search;
    const onError = this?.config?.onError;
    const [search] = useSearchParams();
    return createRouteAccessorTuple<TSearch>(function computeValidatedSearch() {
      if (!searchSchema) {
        return [normalizeSearchParams(search) as unknown as TSearch, undefined];
      }
      if (hasFastValidator(searchSchema)) {
        return evaluateRouteTarget<TSearch>(
          "search",
          searchSchema,
          search,
          () => ({
            rawParams: EMPTY_RECORD as Record<string, string | undefined>,
            rawSearch: normalizeSearchParams(search),
          }),
          onError,
        );
      }
      const normalizedSearch = normalizeSearchParams(search);
      return evaluateRouteTarget<TSearch>(
        "search",
        searchSchema,
        normalizedSearch,
        { rawParams: EMPTY_RECORD as Record<string, string | undefined>, rawSearch: normalizedSearch },
        onError,
      );
    });
  }

  public useLocation(): Location<TState> {
    return useLocation<TState>();
  }

  public handler<TResult = unknown>(
    fn: TypedAPIHandler<TParams, TSearch, TResult, undefined, THeaders, TCookies, undefined>,
  ): ConfiguredAPIHandler<
    TParams,
    TSearch,
    TResult,
    undefined,
    THeaders,
    TCookies,
    undefined,
    undefined
  >;
  public handler<
    B extends TypeValidator<unknown, unknown> | undefined = undefined,
    H extends TypeValidator<unknown, unknown> | undefined = undefined,
    C extends TypeValidator<unknown, unknown> | undefined = undefined,
    S extends TypeValidator<unknown, unknown> | undefined = undefined,
    const M extends readonly APIMiddleware[] | undefined = undefined,
    R extends Record<number, TypeValidator<unknown, unknown>> | undefined = undefined,
    TResult = unknown,
  >(
    config: APIHandlerConfig<B, H, C, S, M, R>,
    fn: TypedAPIHandler<
      TParams,
      S extends TypeValidator<unknown, unknown> ? InferOutput<S> : TSearch,
      TResult,
      B extends TypeValidator<unknown, unknown> ? InferOutput<B> : undefined,
      H extends TypeValidator<unknown, unknown>
        ? InferOutput<H>
        : [THeaders] extends [undefined]
          ? Record<string, string | undefined>
          : THeaders,
      C extends TypeValidator<unknown, unknown>
        ? InferOutput<C>
        : [TCookies] extends [undefined]
          ? Record<string, string | undefined>
          : TCookies,
      MergeMiddlewareContext<M>
    >,
  ): ConfiguredAPIHandler<
    TParams,
    S extends TypeValidator<unknown, unknown> ? InferOutput<S> : TSearch,
    TResult,
    B extends TypeValidator<unknown, unknown> ? InferOutput<B> : undefined,
    H extends TypeValidator<unknown, unknown>
      ? InferOutput<H>
      : [THeaders] extends [undefined]
        ? Record<string, string | undefined>
        : THeaders,
    C extends TypeValidator<unknown, unknown>
      ? InferOutput<C>
      : [TCookies] extends [undefined]
        ? Record<string, string | undefined>
        : TCookies,
    MergeMiddlewareContext<M>,
    R
  >;
  public handler(configOrFn: unknown, maybeFn?: unknown): unknown {
    if (typeof configOrFn === "function") {
      return configOrFn;
    }
    return registerAPIHandler(configOrFn as APIHandlerConfig, maybeFn);
  }

  public [SOLID_ROUTE_WRAP_COMPONENT](
    RawComp: Component<RouteSectionProps>,
    getRouteConfig: () => SolidRouteConfig<unknown, unknown, unknown, unknown, unknown>,
  ): Component<RouteSectionProps> {
    if (!this.config.params && !this.config.search) {
      return RawComp;
    }
    const wrapped: Component<RouteSectionProps> = function BoundRouteValidationComponent(
      props: RouteSectionProps,
    ): JSX.Element {
      return createComponent(RouteValidationProvider, {
        get config() {
          return getRouteConfig();
        },
        get children() {
          return createComponent(RawComp, props);
        },
      });
    };
    if ("preload" in RawComp && typeof (RawComp as { preload?: unknown }).preload === "function") {
      const rawPreload = (RawComp as { preload: () => unknown }).preload;
      (wrapped as unknown as { preload: () => unknown }).preload =
        function preloadLazyRouteComponent() {
          return rawPreload();
        };
    }
    return wrapped;
  }

  public [SOLID_ROUTE_PRELOAD](
    args: Record<string, unknown>,
    currentConfig: SolidRouteConfig<unknown, unknown, unknown, unknown, unknown>,
  ): unknown {
    if (!currentConfig.preload || typeof currentConfig.preload !== "function") {
      return undefined;
    }
    const rawParams =
      (args.params as Record<string, string | undefined>) ??
      (EMPTY_RECORD as Record<string, string | undefined>);
    const locationObj = args.location as
      | { query?: Record<string, string | string[] | undefined> }
      | undefined;
    const rawSearch = locationObj?.query
      ? normalizeSearchParams(locationObj.query)
      : (EMPTY_RECORD as Record<string, unknown>);

    const context = { rawParams, rawSearch };
    const paramsTuple = evaluateRouteTarget(
      "params",
      currentConfig.params,
      rawParams,
      context,
      currentConfig.onError,
    );
    const searchTuple = evaluateRouteTarget(
      "search",
      currentConfig.search,
      rawSearch,
      context,
      currentConfig.onError,
    );

    return currentConfig.preload({
      params: paramsTuple,
      search: searchTuple,
      location: args.location as Location,
    });
  }

  public toString(): string {
    const summary = inspectRoute(this.config);
    return `SolidDefinedRoute(params=${summary.paramsValidator}, search=${summary.searchValidator})`;
  }

  public [CUSTOM_INSPECT_SYMBOL](): RouteDebugSummary & {
    readonly [Symbol.toStringTag]: string;
  } {
    return {
      [Symbol.toStringTag]: "SolidDefinedRoute",
      ...inspectRoute(this.config),
    };
  }
}

export function defineRoute<
  P extends TypeValidator<unknown, unknown> | undefined = undefined,
  S extends TypeValidator<unknown, unknown> | undefined = undefined,
  St extends TypeValidator<unknown, unknown> | undefined = undefined,
  H extends TypeValidator<unknown, unknown> | undefined = undefined,
  D = unknown,
  Hd extends TypeValidator<unknown, unknown> | undefined = undefined,
  Ck extends TypeValidator<unknown, unknown> | undefined = undefined,
>(config: {
  params?: P;
  search?: S;
  state?: St;
  hash?: H;
  headers?: Hd;
  cookies?: Ck;
  use?: readonly APIMiddleware[];
  preload?: (args: {
    params: RouteValidationTuple<InferOutput<P>>;
    search: RouteValidationTuple<InferOutput<S>>;
    location: Location<InferOutput<St>>;
  }) => D;
  onError?: (args: {
    error: RouteValidationError;
    rawParams: Record<string, string | undefined>;
    rawSearch: Record<string, unknown>;
  }) => void;
  info?: Record<string, unknown>;
  openapi?: OpenAPIOperationMeta;
}): DefinedRouteObject<
  InferOutput<P>,
  InferOutput<S>,
  InferOutput<St>,
  InferOutput<H>,
  D,
  Hd extends TypeValidator<unknown, unknown> ? InferOutput<Hd> : undefined,
  Ck extends TypeValidator<unknown, unknown> ? InferOutput<Ck> : undefined
> {
  type TParams = InferOutput<P>;
  type TSearch = InferOutput<S>;
  type TState = InferOutput<St>;
  type THash = InferOutput<H>;
  type THeaders = Hd extends TypeValidator<unknown, unknown> ? InferOutput<Hd> : undefined;
  type TCookies = Ck extends TypeValidator<unknown, unknown> ? InferOutput<Ck> : undefined;

  const routeConfig = config as unknown as SolidRouteConfig<
    TParams,
    TSearch,
    TState,
    THash,
    D,
    THeaders,
    TCookies
  >;

  return new SolidDefinedRoute<TParams, TSearch, TState, THash, D, THeaders, TCookies>(routeConfig);
}
