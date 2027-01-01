/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { lazy, createComponent, type Component } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { RouteDefinition, RouteSectionProps, Location } from "@solidjs/router";
import type {
  FileRouteEntry,
  FileRouteLazyRef,
  FileRouteEagerRef,
  RouteValidationTuple,
} from "@skyjt/typed-routes";
import type { SolidRouteConfig } from "~/types/solid-route";
import {
  SOLID_ROUTE_PRELOAD,
  SOLID_ROUTE_WRAP_COMPONENT,
  type SolidRouteInterceptHooks,
} from "~/interceptor/route-hooks";

const EMPTY_SOLID_CONFIG: SolidRouteConfig<unknown, unknown, unknown, unknown, unknown> =
  /* @__PURE__ */ Object.freeze({});

/**
 * Intercepts manifest route definitions to bind schema validation and preloading for @solidjs/router.
 */
export function interceptFileRoutes<const TManifest extends readonly unknown[]>(
  entries: TManifest,
): RouteDefinition[] {
  const componentCache = new Map<string, Component<RouteSectionProps>>();

  function resolveLazyRouteComponent(
    ref: FileRouteLazyRef | FileRouteEagerRef,
  ): Component<RouteSectionProps> {
    if ("require" in ref) {
      return ref.require().default as Component<RouteSectionProps>;
    }
    const moduleUrl = ref.src ? ref.src.replace(/\\/g, "/") : ref.src;
    if (ref.src && !Object.isFrozen(ref)) {
      ref.src = moduleUrl;
    }
    const hasModuleUrl = typeof moduleUrl === "string" && moduleUrl.length > 0;
    let cached = hasModuleUrl ? componentCache.get(moduleUrl) : undefined;
    if (!cached) {
      cached = lazy(
        ref.import as () => Promise<{ default: Component<RouteSectionProps> }>,
        undefined,
        moduleUrl,
      );
      if (hasModuleUrl) {
        componentCache.set(moduleUrl, cached);
      }
    }
    return cached;
  }

  function interceptRouteEntry(entry: FileRouteEntry): RouteDefinition {
    let cachedConfig: SolidRouteConfig<unknown, unknown, unknown, unknown, unknown> | undefined;
    let resolvedRoute: SolidRouteInterceptHooks | undefined;
    let isResolved = !entry.$$route;

    function resolveRouteTarget(): SolidRouteConfig<unknown, unknown, unknown, unknown, unknown> {
      if (isResolved && cachedConfig) {
        return cachedConfig;
      }
      if (!entry.$$route) {
        isResolved = true;
        cachedConfig = EMPTY_SOLID_CONFIG;
        return cachedConfig;
      }
      try {
        const routeExport = entry.$$route.require()?.route as
          | SolidRouteInterceptHooks
          | SolidRouteConfig<unknown, unknown, unknown, unknown, unknown>
          | undefined;
        isResolved = true;
        if (routeExport && typeof routeExport === "object") {
          resolvedRoute = routeExport as SolidRouteInterceptHooks;
          cachedConfig =
            "config" in routeExport && routeExport.config
              ? routeExport.config
              : (routeExport as SolidRouteConfig<unknown, unknown, unknown, unknown, unknown>);
          return cachedConfig;
        }
        cachedConfig = EMPTY_SOLID_CONFIG;
        return cachedConfig;
      } catch {
        // Module may still be evaluating during circular SSR import; resolve lazily on render/preload
      }
      return EMPTY_SOLID_CONFIG;
    }

    const eagerConfig = resolveRouteTarget();

    let component: Component<RouteSectionProps> | undefined;
    if (entry.$component) {
      const RawComp = resolveLazyRouteComponent(entry.$component);
      if (!entry.$$route) {
        component = RawComp;
      } else if (isResolved) {
        const wrapFn = resolvedRoute?.[SOLID_ROUTE_WRAP_COMPONENT];
        component = wrapFn ? wrapFn.call(resolvedRoute, RawComp, resolveRouteTarget) : RawComp;
      } else {
        let lazyWrapped: Component<RouteSectionProps> | undefined;
        component = function DeferredRouteValidationComponent(
          props: RouteSectionProps,
        ): JSX.Element {
          if (lazyWrapped === undefined) {
            resolveRouteTarget();
            const wrapFn = resolvedRoute?.[SOLID_ROUTE_WRAP_COMPONENT];
            lazyWrapped = wrapFn
              ? wrapFn.call(resolvedRoute, RawComp, resolveRouteTarget)
              : RawComp;
          }
          return createComponent(lazyWrapped, props);
        };
        if ("preload" in RawComp && typeof (RawComp as { preload?: unknown }).preload === "function") {
          const rawPreload = (RawComp as { preload: () => unknown }).preload;
          (component as unknown as { preload: () => unknown }).preload =
            function preloadLazyRouteComponent() {
              return rawPreload();
            };
        }
      }
    }

    let preload: ((args: Record<string, unknown>) => unknown) | undefined;
    if (typeof eagerConfig.preload === "function" || (entry.$$route && !isResolved)) {
      preload = function preloadValidatedRoute(args: Record<string, unknown>): unknown {
        const currentConfig = resolveRouteTarget();
        if (!currentConfig.preload || typeof currentConfig.preload !== "function") {
          return undefined;
        }
        const preloadFn = resolvedRoute?.[SOLID_ROUTE_PRELOAD];
        if (preloadFn) {
          return preloadFn.call(resolvedRoute, args, currentConfig);
        }
        const rawParams = (args.params as Record<string, unknown>) ?? {};
        const locationObj = args.location as
          | { query?: Record<string, string | string[] | undefined> }
          | undefined;
        const rawSearch = locationObj?.query ?? {};
        return currentConfig.preload({
          params: [rawParams, undefined] as RouteValidationTuple<unknown>,
          search: [rawSearch, undefined] as RouteValidationTuple<unknown>,
          location: args.location as Location,
        });
      };
    }

    return {
      ...eagerConfig,
      path: entry.path,
      component,
      preload: preload as RouteDefinition["preload"],
      info: eagerConfig.info ? { ...eagerConfig.info, filesystem: true } : { filesystem: true },
      children: entry.children
        ? (entry.children as FileRouteEntry[]).map(interceptRouteEntry)
        : undefined,
    } as RouteDefinition;
  }

  return (entries as unknown as FileRouteEntry[]).map(interceptRouteEntry);
}
