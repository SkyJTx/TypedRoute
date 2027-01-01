/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, it, expect, vi } from "vitest";
import * as v from "valibot";
import { RouteValidationError, type RouteValidationTuple } from "@skyjt/typed-routes";
import { interceptFileRoutes } from "~/interceptor/interceptor";
import { defineRoute } from "~/router/define-route";

describe("Route Manifest Interceptor (interceptFileRoutes)", () => {
  describe("Success Cases", () => {
    it("intercepts file route manifest and executes validated preload", async () => {
      const onErrorMock = vi.fn();
      const preloadMock = vi.fn(
        (args: {
          params: RouteValidationTuple<{ id: number }>;
          search: RouteValidationTuple<{ tab?: string }>;
        }) => {
          const [params, paramsError] = args.params;
          const [search, searchError] = args.search;
          if (paramsError || searchError) {
            return null;
          }
          return { userId: params.id, tab: search.tab };
        },
      );

      const userRoute = defineRoute({
        params: v.object({
          id: v.number(),
        }),
        search: v.object({
          tab: v.optional(v.string()),
        }),
        preload: preloadMock,
        onError: onErrorMock,
      });

      const manifest = [
        {
          path: "/users/:id",
          page: true,
          $component: {
            src: "/routes/users/[id].tsx",
            require: () => ({
              default: () => "User Component",
            }),
          },
          $$route: {
            require: () => ({
              route: userRoute,
            }),
          },
        },
      ] as const;

      const intercepted = interceptFileRoutes(manifest);

      expect(intercepted).toHaveLength(1);
      expect(intercepted[0].path).toBe("/users/:id");
      expect(intercepted[0].component).toBeDefined();
      expect(intercepted[0].preload).toBeDefined();

      const preloadResult = await (intercepted[0].preload as (args: unknown) => unknown)({
        params: { id: "42" },
        location: { query: { tab: "profile" } },
      });

      expect(preloadMock).toHaveBeenCalledWith(
        expect.objectContaining({
          params: [{ id: 42 }, undefined],
          search: [{ tab: "profile" }, undefined],
        }),
      );
      expect(preloadResult).toEqual({ userId: 42, tab: "profile" });
      expect(onErrorMock).not.toHaveBeenCalled();
    });

    it("normalizes Windows backslashes in lazy component module paths to POSIX forward slashes", () => {
      const dummyComponent = () => "Dummy";
      const manifest = [
        {
          path: "/profile",
          page: true,
          $component: {
            src: "src\\routes\\(main)\\profile.tsx?pick=default&pick=$css&lang.tsx",
            import: () => Promise.resolve({ default: dummyComponent }),
          },
        },
      ] as const;

      const intercepted = interceptFileRoutes(manifest);
      expect(intercepted).toHaveLength(1);
      expect(intercepted[0].component).toBeDefined();
      expect(manifest[0].$component.src).toBe(
        "src/routes/(main)/profile.tsx?pick=default&pick=$css&lang.tsx",
      );
    });

    it("lazily resolves $$route.require() when circular SSR imports are still evaluating at intercept time", async () => {
      let isEvaluated = false;
      const preloadMock = vi.fn(
        (args: { params: RouteValidationTuple<{ id: number }> }) => {
          const [params] = args.params;
          return params?.id;
        },
      );

      const userRoute = defineRoute({
        params: v.object({ id: v.number() }),
        preload: preloadMock,
      });

      const manifest = [
        {
          path: "/users/:id",
          page: true,
          $component: {
            src: "/routes/users/[id].tsx",
            require: () => ({
              default: () => "User Component",
            }),
          },
          $$route: {
            require: () => {
              if (!isEvaluated) {
                throw new ReferenceError("Cannot access 'routeData0' before initialization");
              }
              return { route: userRoute };
            },
          },
        },
      ] as const;

      // Should not throw during interceptFileRoutes even while routeData0 is in TDZ
      const intercepted = interceptFileRoutes(manifest);
      expect(intercepted).toHaveLength(1);

      // Once module evaluation completes, preload resolves userRoute lazily
      isEvaluated = true;
      const res = await (intercepted[0].preload as (args: unknown) => unknown)({
        params: { id: "77" },
        location: { query: {} },
      });
      expect(res).toBe(77);
      expect(preloadMock).toHaveBeenCalledWith(
        expect.objectContaining({ params: [{ id: 77 }, undefined] }),
      );
    });

    it("returns the raw component unwrapped and omits preload for schema-less defineRoute({}) routes", () => {
      const RawComp = () => "Raw";
      const emptyRoute = defineRoute({});
      const schemaRoute = defineRoute({
        params: v.object({ id: v.number() }),
      });

      const intercepted = interceptFileRoutes([
        {
          path: "/plain",
          page: true,
          $component: { require: () => ({ default: RawComp }) },
          $$route: { require: () => ({ route: emptyRoute }) },
        },
        {
          path: "/users/:id",
          page: true,
          $component: { require: () => ({ default: RawComp }) },
          $$route: { require: () => ({ route: schemaRoute }) },
        },
      ] as const);

      expect(intercepted[0].component).toBe(RawComp);
      expect(intercepted[0].preload).toBeUndefined();
      expect(intercepted[1].component).not.toBe(RawComp);
      expect(intercepted[1].preload).toBeUndefined();
    });
  });

  describe("Expected Failure & Validation Error Cases", () => {
    it("triggers onError callback with rawParams and rawSearch on invalid parameters during preload", async () => {
      const onErrorMock = vi.fn();
      const preloadMock = vi.fn();

      const userRoute = defineRoute({
        params: v.object({
          id: v.number(),
        }),
        preload: preloadMock,
        onError: onErrorMock,
      });

      const manifest = [
        {
          path: "/users/:id",
          page: true,
          $component: {
            src: "/routes/users/[id].tsx",
            require: () => ({
              default: () => "User Component",
            }),
          },
          $$route: {
            require: () => ({
              route: userRoute,
            }),
          },
        },
      ] as const;

      const intercepted = interceptFileRoutes(manifest);

      await (intercepted[0].preload as (args: unknown) => unknown)({
        params: { id: "not-a-number" },
        location: { query: { filter: "active" } },
      });

      expect(onErrorMock).toHaveBeenCalledTimes(1);
      const callArg = onErrorMock.mock.calls[0][0];
      expect(callArg.error.target).toBe("params");
      expect(callArg.error.rawParams).toEqual({ id: "not-a-number" });
      expect(callArg.error.rawSearch).toEqual({ filter: "active" });

      expect(preloadMock).toHaveBeenCalledWith(
        expect.objectContaining({
          params: [undefined, expect.any(RouteValidationError)],
          search: [{ filter: "active" }, undefined],
        }),
      );
    });

    it("triggers onError callback on invalid search query during preload", async () => {
      const onErrorMock = vi.fn();
      const preloadMock = vi.fn();

      const searchRoute = defineRoute({
        search: v.object({
          role: v.picklist(["admin", "operator"]),
        }),
        preload: preloadMock,
        onError: onErrorMock,
      });

      const manifest = [
        {
          path: "/users/",
          page: true,
          $component: {
            src: "/routes/users/index.tsx",
            require: () => ({
              default: () => "Users List",
            }),
          },
          $$route: {
            require: () => ({
              route: searchRoute,
            }),
          },
        },
      ] as const;

      const intercepted = interceptFileRoutes(manifest);

      await (intercepted[0].preload as (args: unknown) => unknown)({
        params: {},
        location: { query: { role: "invalid_role" } },
      });

      expect(onErrorMock).toHaveBeenCalledTimes(1);
      const callArg = onErrorMock.mock.calls[0][0];
      expect(callArg.error.target).toBe("search");
      expect(callArg.error.rawSearch).toEqual({ role: "invalid_role" });

      expect(preloadMock).toHaveBeenCalledWith(
        expect.objectContaining({
          params: [{}, undefined],
          search: [undefined, expect.any(RouteValidationError)],
        }),
      );
    });
  });
});
