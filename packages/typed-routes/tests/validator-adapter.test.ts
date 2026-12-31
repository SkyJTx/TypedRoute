/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import * as v from "valibot";
import {
  validateData,
  isStandardSchema,
  isZodSchema,
  evaluateRouteTarget,
  hasFastValidator,
} from "~/schema/validator-adapter";
import { coercePrimitive, coerceRecord, coerceRecordIfChanged } from "~/schema/coercion";
import { defineRoute } from "~/router/define-route";
import { createPaths } from "~/router/cross-app";
import { RouteValidationError } from "~/types/route-definition";
import type {
  StandardSchemaV1,
  ZodLikeSchema,
  InferOutput,
  InferInput,
} from "~/types/type-validator";
import type {
  ExtractPathParams,
  ExtractRoutePaths,
  FindRouteEntry,
  PathsForMethod,
  RouteParamsFor,
  RouteSearchFor,
  NavigationArgs,
} from "~/types/route-inference";

describe("Universal Validator Adapter", () => {
  it("detects Standard Schema and Zod schema type guards", () => {
    const valibotSchema = v.object({ id: v.number() });
    const zodSchema = z.object({ id: z.number() });

    expect(isStandardSchema(valibotSchema)).toBe(true);
    expect(isStandardSchema(zodSchema)).toBe(true);
    expect(isZodSchema(zodSchema)).toBe(true);
    expect(isStandardSchema({})).toBe(false);
  });

  it("validates and coerces using Valibot via Standard Schema", () => {
    const valibotSchema = v.object({
      id: v.number(),
      enabled: v.boolean(),
      tag: v.optional(v.string()),
    });

    const result = validateData(valibotSchema, {
      id: "99",
      enabled: "false",
      tag: "test",
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      id: 99,
      enabled: false,
      tag: "test",
    });
  });

  it("validates and coerces using Zod with auto-coercion fallback", () => {
    const zodSchema = z.object({
      id: z.number(),
      count: z.number(),
    });

    const result = validateData(zodSchema, {
      id: "42",
      count: 10,
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      id: 42,
      count: 10,
    });
  });

  it("returns formatted issues on validation failure", () => {
    const valibotSchema = v.object({
      id: v.number(),
    });

    const result = validateData(valibotSchema, {
      id: "not-a-number",
    });

    expect(result.success).toBe(false);
    expect(result.issues).toBeDefined();
    expect(result.issues!.length).toBeGreaterThan(0);
  });

  it("validates using custom parser function", () => {
    const customParser = (raw: Record<string, unknown>) => {
      const num = Number(raw.id);
      if (Number.isNaN(num)) {
        throw new Error("Invalid id");
      }
      return { id: num };
    };

    const successRes = validateData(customParser, { id: "50" });
    expect(successRes.success).toBe(true);
    expect(successRes.data).toEqual({ id: 50 });

    const failRes = validateData(customParser, { id: "not-a-number" });
    expect(failRes.success).toBe(false);
    expect(failRes.issues![0].message).toBe("Invalid id");
  });

  it("passes data directly when no validator is provided", () => {
    const raw = { foo: "bar" };
    const result = validateData(undefined, raw);
    expect(result.success).toBe(true);
    expect(result.data).toBe(raw);
  });

  describe("evaluateRouteTarget", () => {
    it("returns [coercedData, undefined] on success, does not call onError, and narrowing promotes data to T", () => {
      const onError = vi.fn();
      const schema = v.object({
        id: v.number(),
        active: v.boolean(),
      });
      const context = {
        rawParams: { id: "42", active: "true" },
        rawSearch: { tab: "overview" },
      };

      const tuple = evaluateRouteTarget<{ id: number; active: boolean }>(
        "params",
        schema,
        { id: "42", active: "true" },
        context,
        onError,
      );

      const [data, error] = tuple;

      expect(error).toBeUndefined();
      expect(data).toEqual({ id: 42, active: true });
      expect(onError).not.toHaveBeenCalled();

      if (error) {
        const _unreachable: undefined = data;
        expect(_unreachable).toBeUndefined();
      } else {
        const id: number = data.id;
        const active: boolean = data.active;
        expect(id).toBe(42);
        expect(active).toBe(true);
      }
    });

    it("returns [undefined, RouteValidationError] on failure and calls onError with { error, rawParams, rawSearch }", () => {
      const onError = vi.fn();
      const schema = v.object({
        id: v.number(),
      });
      const context = {
        rawParams: { id: "invalid-id" },
        rawSearch: { filter: "all" },
      };

      const tuple = evaluateRouteTarget<{ id: number }>(
        "params",
        schema,
        { id: "invalid-id" },
        context,
        onError,
      );

      const [data, error] = tuple;

      expect(data).toBeUndefined();
      expect(error).toBeInstanceOf(RouteValidationError);
      expect(error?.target).toBe("params");
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith({
        error,
        rawParams: context.rawParams,
        rawSearch: context.rawSearch,
      });

      if (error) {
        const target: string = error.target;
        expect(target).toBe("params");
      } else {
        const _unreachable: { id: number } = data;
        expect(_unreachable).toBeUndefined();
      }
    });

    it("returns [rawInput, undefined] for schema-less passthrough", () => {
      const raw = { foo: "bar", count: 10 };
      const context = {
        rawParams: {},
        rawSearch: {},
      };

      const [data, error] = evaluateRouteTarget<typeof raw>(
        "params",
        undefined,
        raw,
        context,
      );

      expect(error).toBeUndefined();
      expect(data).toBe(raw);
    });

    it("evaluates lazy context callback only when validation fails, skipping allocation on success", () => {
      const schema = v.object({ id: v.number() });
      const contextFactory = vi.fn(() => ({
        rawParams: { id: "bad" },
        rawSearch: { q: "search" },
      }));

      // Success path: contextFactory must NOT be called
      const [validData, validErr] = evaluateRouteTarget<{ id: number }>(
        "params",
        schema,
        { id: "123" },
        contextFactory,
      );
      expect(validErr).toBeUndefined();
      expect(validData).toEqual({ id: 123 });
      expect(contextFactory).not.toHaveBeenCalled();

      // Failure path: contextFactory MUST be called once
      const [invalidData, invalidErr] = evaluateRouteTarget<{ id: number }>(
        "params",
        schema,
        { id: "bad" },
        contextFactory,
      );
      expect(invalidData).toBeUndefined();
      expect(invalidErr).toBeInstanceOf(RouteValidationError);
      expect(invalidErr?.rawSearch).toEqual({ q: "search" });
      expect(contextFactory).toHaveBeenCalledTimes(1);
    });
  });

  describe("Finite Coercion & Async Standard Schema Rejection", () => {
    it("coerces finite numeric strings and booleans while keeping Infinity/-Infinity/whitespace as strings", () => {
      expect(coercePrimitive("42")).toBe(42);
      expect(coercePrimitive("-3.14")).toBe(-3.14);
      expect(coercePrimitive("0")).toBe(0);
      expect(coercePrimitive("true")).toBe(true);
      expect(coercePrimitive("false")).toBe(false);

      // Failure / boundary cases: non-finite numeric strings must NOT become Infinity or 0
      expect(coercePrimitive("Infinity")).toBe("Infinity");
      expect(coercePrimitive("-Infinity")).toBe("-Infinity");
      expect(coercePrimitive("NaN")).toBe("NaN");
      expect(coercePrimitive("")).toBe("");
      expect(coercePrimitive("   ")).toBe("   ");

      const coerced = coerceRecord({
        limit: "Infinity",
        offset: "10",
      });
      expect(coerced).toEqual({
        limit: "Infinity",
        offset: 10,
      });

      // Schema expecting a finite number must reject "Infinity"
      const numSchema = v.object({ limit: v.number() });
      const res = validateData(numSchema, { limit: "Infinity" });
      expect(res.success).toBe(false);
    });

    it("rejects asynchronous Standard Schema validators instead of silently passing rawInput", () => {
      const asyncDirectSchema: StandardSchemaV1<{ id: string }, { id: number }> = {
        "~standard": {
          version: 1,
          vendor: "async-test",
          validate: async (value) => ({
            value: { id: Number((value as { id: string }).id) },
          }),
        },
      };

      const directRes = validateData(asyncDirectSchema, { id: "not-validated" });
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.issues[0].message).toContain(
          "Asynchronous Standard Schema validators are not supported",
        );
      }

      // Also test when first pass returns sync issues and second (coerced) pass returns a Promise
      let callCount = 0;
      const hybridAsyncSchema: StandardSchemaV1<{ id: number }, { id: number }> = {
        "~standard": {
          version: 1,
          vendor: "hybrid-async-test",
          validate: () => {
            callCount++;
            if (callCount === 1) {
              return { issues: [{ message: "Initial sync failure" }] };
            }
            return Promise.resolve({ value: { id: 1 } });
          },
        },
      };

      const hybridRes = validateData(hybridAsyncSchema, { id: "42" });
      expect(hybridRes.success).toBe(false);
      if (!hybridRes.success) {
        expect(hybridRes.issues[0].message).toContain(
          "Asynchronous Standard Schema validators are not supported",
        );
      }
    });
  });

  describe("Compile-Time & Runtime Route Type Inference", () => {
    it("infers output types across StandardSchemaV1, ZodLikeSchema, and FunctionValidator in core defineRoute", () => {
      const fnRoute = defineRoute({
        params: (raw: { id: string }) => ({ id: Number(raw.id) }),
        search: (raw: { page?: string }) => ({ page: Number(raw.page ?? 1) }),
      });

      const zodLikeValidator: ZodLikeSchema<{ slug: string }, { slug: string }> = {
        safeParse: (val) => ({ success: true as const, data: val as { slug: string } }),
      };

      const zodRoute = defineRoute({
        params: zodLikeValidator,
      });

      const valibotRoute = defineRoute({
        params: v.object({ userId: v.number() }),
        search: v.object({ active: v.boolean() }),
      });

      const manifest = [
        {
          path: "/fn/:id" as const,
          $route: { require: () => ({ route: fnRoute }) },
        },
        {
          path: "/zod/[slug]" as const,
          $route: { require: () => ({ route: zodRoute }) },
        },
        {
          path: "/valibot/:userId" as const,
          $route: { require: () => ({ route: valibotRoute }) },
        },
        {
          path: "/optional/:optId?" as const,
        },
        {
          path: "/docs/[...rest]" as const,
        },
      ] as const;

      type FnOutput = InferOutput<(raw: { a: string }) => { a: number }>;
      type ZodOutput = InferOutput<typeof zodLikeValidator>;
      type ZodInput = InferInput<typeof zodLikeValidator>;

      const _fnOut: FnOutput = { a: 1 };
      const _zodOut: ZodOutput = { slug: "hello" };
      const _zodIn: ZodInput = { slug: "hello" };

      type FnParams = RouteParamsFor<typeof manifest, "/fn/:id">;
      type FnSearch = RouteSearchFor<typeof manifest, "/fn/:id">;
      type ZodParams = RouteParamsFor<typeof manifest, "/zod/[slug]">;
      type ValibotParams = RouteParamsFor<typeof manifest, "/valibot/:userId">;
      type ValibotSearch = RouteSearchFor<typeof manifest, "/valibot/:userId">;
      type OptParams = ExtractPathParams<"/optional/:optId?">;
      type CatchAllParams = ExtractPathParams<"/docs/[...rest]">;

      const _p1: FnParams = { id: 123 };
      const _s1: FnSearch = { page: 2 };
      const _p2: ZodParams = { slug: "post-1" };
      const _p3: ValibotParams = { userId: 77 };
      const _s3: ValibotSearch = { active: true };
      const _pOptEmpty: OptParams = {};
      const _pOptProvided: OptParams = { optId: 10 };
      const _pCatchAll: CatchAllParams = { rest: "a/b/c" };

      // NavigationArgs for optional-only route "/optional/:optId?" must allow omitting params
      type OptNavArgs = NavigationArgs<OptParams, { q?: string }, unknown>;
      const _navWithoutParams: OptNavArgs = { search: { q: "test" } };
      const _navWithParams: OptNavArgs = { params: { optId: 5 } };

      expect(_fnOut.a).toBe(1);
      expect(_zodOut.slug).toBe(_zodIn.slug);
      expect(_p1.id).toBe(123);
      expect(_s1.page).toBe(2);
      expect(_p2.slug).toBe("post-1");
      expect(_p3.userId).toBe(77);
      expect(_s3.active).toBe(true);
      expect(_pOptEmpty).toEqual({});
      expect(_pOptProvided.optId).toBe(10);
      expect(_pCatchAll.rest).toBe("a/b/c");
      expect(_navWithoutParams.search?.q).toBe("test");
      expect(_navWithParams.params?.optId).toBe(5);
    });
  });

  describe("Lazy Stack-Free RouteValidationError & JIT Fast Path", () => {
    it("preserves instanceof Error/RouteValidationError and lazily computes issues, message, stack, and toString", () => {
      const factory = vi.fn(() => [{ message: "Expected number", path: "id" }]);
      const err = new RouteValidationError("params", factory, {
        rawParams: { id: "abc" },
      });

      expect(err).toBeInstanceOf(RouteValidationError);
      expect(err).toBeInstanceOf(Error);
      expect(err.name).toBe("RouteValidationError");
      expect(err.target).toBe("params");
      expect(factory).not.toHaveBeenCalled();

      // Reading message triggers issues factory once and caches
      expect(err.message).toBe("Route validation failed for params: Expected number");
      expect(factory).toHaveBeenCalledTimes(1);
      expect(err.issues).toEqual([{ message: "Expected number", path: "id" }]);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(err.toString()).toBe(
        "RouteValidationError: Route validation failed for params: Expected number",
      );
      expect(typeof err.stack).toBe("string");
      expect(err.stack).toContain("RouteValidationError");

      // Multi-issue message joining
      const multi = new RouteValidationError("search", [
        { message: "Invalid page", path: "page" },
        { message: "Invalid sort", path: "sort" },
      ]);
      expect(multi.message).toBe(
        "Route validation failed for search: Invalid page; Invalid sort",
      );

      // Default contexts avoid fresh empty object churn
      expect(multi.rawParams).toEqual({});
      expect(multi.rawSearch).toEqual({});

      // Writable stack property
      multi.stack = "custom-stack";
      expect(multi.stack).toBe("custom-stack");
    });

    it("matches Valibot and Zod outputs across JIT fast path, coercion, picklists, strict/loose, and lazy context", () => {
      const valibotSchema = v.object({
        id: v.number(),
        active: v.optional(v.boolean(), true),
        role: v.picklist(["admin", "user"]),
      });
      const zodSchema = z.object({
        id: z.number(),
        tag: z.string().optional(),
      });
      const numericPicklistSchema = v.object({
        tier: v.picklist([1, 2, 3]),
      });
      const strictSchema = v.strictObject({ id: v.number() });
      const looseSchema = v.looseObject({ id: v.number() });

      expect(hasFastValidator(valibotSchema)).toBe(true);
      expect(hasFastValidator(zodSchema)).toBe(true);
      expect(hasFastValidator((x: unknown) => x)).toBe(false);

      // Valid Valibot with coercion & default
      const [vOk, vErr] = evaluateRouteTarget("params", valibotSchema, {
        id: "42",
        role: "admin",
      }, { rawParams: { id: "42", role: "admin" }, rawSearch: {} });
      expect(vErr).toBeUndefined();
      expect(vOk).toEqual({ id: 42, active: true, role: "admin" });

      // Invalid Valibot with lazy context & lazy issues
      const ctxFactory = vi.fn(() => ({
        rawParams: { id: "nope", role: "admin" },
        rawSearch: { tab: "info" },
      }));
      const [vFail, vFailErr] = evaluateRouteTarget("params", valibotSchema, {
        id: "nope",
        role: "admin",
      }, ctxFactory);
      expect(vFail).toBeUndefined();
      expect(ctxFactory).toHaveBeenCalledTimes(1);
      expect(vFailErr).toBeInstanceOf(RouteValidationError);
      expect(vFailErr?.rawSearch).toEqual({ tab: "info" });
      expect(vFailErr?.issues.length).toBeGreaterThan(0);

      // Valid Zod
      const [zOk, zErr] = evaluateRouteTarget("params", zodSchema, { id: "7" }, {
        rawParams: { id: "7" },
        rawSearch: {},
      });
      expect(zErr).toBeUndefined();
      expect(zOk).toEqual({ id: 7 });

      // Numeric picklist still falls back and coerces "2" -> 2
      const [pOk, pErr] = evaluateRouteTarget("search", numericPicklistSchema, { tier: "2" }, {
        rawParams: {},
        rawSearch: { tier: "2" },
      });
      expect(pErr).toBeUndefined();
      expect(pOk).toEqual({ tier: 2 });

      // Strict rejects unknown keys, loose preserves them
      const [, strictErr] = evaluateRouteTarget("search", strictSchema, {
        id: "1",
        extra: "x",
      }, { rawParams: {}, rawSearch: { id: "1", extra: "x" } });
      expect(strictErr).toBeInstanceOf(RouteValidationError);

      const [looseOk, looseErr] = evaluateRouteTarget("search", looseSchema, {
        id: "1",
        extra: "x",
      }, { rawParams: {}, rawSearch: { id: "1", extra: "x" } });
      expect(looseErr).toBeUndefined();
      expect(looseOk).toEqual({ id: 1, extra: "x" });

      // coerceRecordIfChanged returns null when nothing changes
      expect(coerceRecordIfChanged({ id: "invalid", name: "alice" })).toBeNull();
      expect(coerceRecordIfChanged({ id: "42", name: "alice" })).toEqual({
        id: 42,
        name: "alice",
      });
    });

    it("enforces required params on paths.build (local & cross-app) and scales past 60 routes without TS2589", () => {
      const userRoute = defineRoute({
        params: v.object({ id: v.number() }),
        search: v.object({ tab: v.optional(v.string(), "a") }),
      });
      const manifest = [
        { path: "/", page: true },
        { path: "/optional/:optId?", page: true },
        {
          path: "/users/:id",
          page: true,
          $$route: { require: () => ({ route: userRoute }) },
        },
        { path: "/r01/:a", page: true },
        { path: "/r02/:a", page: true },
        { path: "/r03/:a", page: true },
        { path: "/r04/:a", page: true },
        { path: "/r05/:a", page: true },
        { path: "/r06/:a", page: true },
        { path: "/r07/:a", page: true },
        { path: "/r08/:a", page: true },
        { path: "/r09/:a", page: true },
        { path: "/r10/:a", page: true },
        { path: "/r11/:a", page: true },
        { path: "/r12/:a", page: true },
        { path: "/r13/:a", page: true },
        { path: "/r14/:a", page: true },
        { path: "/r15/:a", page: true },
        { path: "/r16/:a", page: true },
        { path: "/r17/:a", page: true },
        { path: "/r18/:a", page: true },
        { path: "/r19/:a", page: true },
        { path: "/r20/:a", page: true },
        { path: "/r21/:a", page: true },
        { path: "/r22/:a", page: true },
        { path: "/r23/:a", page: true },
        { path: "/r24/:a", page: true },
        { path: "/r25/:a", page: true },
        { path: "/r26/:a", page: true },
        { path: "/r27/:a", page: true },
        { path: "/r28/:a", page: true },
        { path: "/r29/:a", page: true },
        { path: "/r30/:a", page: true },
        { path: "/r31/:a", page: true },
        { path: "/r32/:a", page: true },
        { path: "/r33/:a", page: true },
        { path: "/r34/:a", page: true },
        { path: "/r35/:a", page: true },
        { path: "/r36/:a", page: true },
        { path: "/r37/:a", page: true },
        { path: "/r38/:a", page: true },
        { path: "/r39/:a", page: true },
        { path: "/r40/:a", page: true },
        { path: "/r41/:a", page: true },
        { path: "/r42/:a", page: true },
        { path: "/r43/:a", page: true },
        { path: "/r44/:a", page: true },
        { path: "/r45/:a", page: true },
        { path: "/r46/:a", page: true },
        { path: "/r47/:a", page: true },
        { path: "/r48/:a", page: true },
        { path: "/r49/:a", page: true },
        { path: "/r50/:a", page: true },
        { path: "/r51/:a", page: true },
        { path: "/r52/:a", page: true },
        { path: "/r53/:a", page: true },
        { path: "/r54/:a", page: true },
        { path: "/r55/:a", page: true },
        { path: "/r56/:a", page: true },
        { path: "/r57/:a", page: true },
        { path: "/r58/:a", page: true },
        { path: "/r59/:a", page: true },
        { path: "/r60/:a", page: true, $GET: { require: () => ({ GET: () => "ok" }) } },
      ] as const;
      const admin = [{ path: "/audit/:reportId", page: true }] as const;
      const paths = createPaths<typeof manifest, { admin: typeof admin }>({
        admin: { baseUrl: "https://admin.example.com" },
      });

      // Valid static, optional, required local, and cross-app calls
      expect(paths.build("/")).toBe("/");
      expect(paths.build("/optional/:optId?")).toBe("/optional");
      expect(paths.build("/users/:id", { params: { id: 1 }, search: { tab: "a" } })).toBe(
        "/users/1?tab=a",
      );
      expect(paths.build("admin", "/audit/:reportId", { params: { reportId: "r1" } })).toBe(
        "https://admin.example.com/audit/r1",
      );

      // Type-level scale sanity checks
      type _AllPaths = ExtractRoutePaths<typeof manifest>;
      type _Entry60 = FindRouteEntry<typeof manifest, "/r60/:a">;
      type _GetPaths = PathsForMethod<typeof manifest, "GET">;
      const _checkPath: _AllPaths = "/r60/:a";
      const _checkGet: _GetPaths = "/r60/:a";
      const _checkEntry: _Entry60["path"] = "/r60/:a";
      expect([_checkPath, _checkGet, _checkEntry]).toEqual(["/r60/:a", "/r60/:a", "/r60/:a"]);

      // Compile-time safety checks
      const _typeChecks = () => {
        // @ts-expect-error path typo
        paths.build("/nonexistent");
        // @ts-expect-error missing required param options (local)
        paths.build("/users/:id");
        // @ts-expect-error missing params property (local)
        paths.build("/users/:id", {});
        // @ts-expect-error wrong param type
        paths.build("/users/:id", { params: { id: "not-a-number" } });
        // @ts-expect-error wrong search value type
        paths.build("/users/:id", { params: { id: 1 }, search: { tab: 123 } });
        // @ts-expect-error unknown search key
        paths.build("/users/:id", { params: { id: 1 }, search: { nope: "x" } });
        // @ts-expect-error missing required param options (cross-app)
        paths.build("admin", "/audit/:reportId");
      };
      expect(typeof _typeChecks).toBe("function");
    });
  });
});
