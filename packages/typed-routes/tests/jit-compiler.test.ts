/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, expect, it } from "vitest";
import * as v from "valibot";
import { z } from "zod";
import {
  FAST_VALIDATION_FAIL,
  tryCompileFastJsonSerializer,
  tryCompileFastQueryParser,
  tryCompileFastValidator,
} from "../src/schema/jit-compiler";
import { createFetchHandler, defineRoute, json } from "../src";

describe("Phase 3: Optimistic JIT Schema Compiler", () => {
  describe("tryCompileFastValidator (Valibot & Zod)", () => {
    it("compiles and validates pure Valibot schemas in strict and coercing modes", () => {
      const schema = v.object({
        name: v.pipe(v.string(), v.minLength(2), v.maxLength(12), v.regex(/^[a-z]+$/)),
        age: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(120)),
        active: v.boolean(),
        role: v.picklist(["admin", "member"]),
        tag: v.optional(v.string(), "default"),
        note: v.nullable(v.string()),
        ver: v.literal(1),
        scores: v.array(v.number()),
      });

      const strictFn = tryCompileFastValidator(schema, false)!;
      const coerceFn = tryCompileFastValidator(schema, true)!;
      expect(strictFn).toBeDefined();
      expect(coerceFn).toBeDefined();

      expect(
        strictFn({
          name: "alice",
          age: 30,
          active: true,
          role: "admin",
          note: null,
          ver: 1,
          scores: [1, 2, 3],
          extra: "stripped",
        }),
      ).toEqual({
        name: "alice",
        age: 30,
        active: true,
        role: "admin",
        tag: "default",
        note: null,
        ver: 1,
        scores: [1, 2, 3],
      });

      // Strict mode rejects string numbers/booleans
      expect(
        strictFn({
          name: "alice",
          age: "30",
          active: "true",
          role: "admin",
          note: null,
          ver: "1",
          scores: [1],
        }),
      ).toBe(FAST_VALIDATION_FAIL);

      // Coercing mode converts targeted scalar fields in a single pass
      expect(
        coerceFn({
          name: "alice",
          age: "30",
          active: "true",
          role: "admin",
          note: null,
          ver: "1",
          scores: ["1", 2],
        }),
      ).toEqual({
        name: "alice",
        age: 30,
        active: true,
        role: "admin",
        tag: "default",
        note: null,
        ver: 1,
        scores: [1, 2],
      });

      // Finite coercion edge cases fail cleanly
      for (const badNum of ["", "   ", "Infinity", "-Infinity", "NaN", "12a"]) {
        expect(
          coerceFn({
            name: "alice",
            age: badNum,
            active: true,
            role: "admin",
            note: null,
            ver: 1,
            scores: [],
          }),
        ).toBe(FAST_VALIDATION_FAIL);
      }
    });

    it("supports strict_object and loose_object modes safely", () => {
      const strictObj = tryCompileFastValidator(v.strictObject({ id: v.string() }), false)!;
      expect(strictObj({ id: "1" })).toEqual({ id: "1" });
      expect(strictObj({ id: "1", extra: true })).toBe(FAST_VALIDATION_FAIL);

      const looseObj = tryCompileFastValidator(v.looseObject({ id: v.string() }), false)!;
      const evil = JSON.parse('{"id":"1","extra":"ok","__proto__":{"polluted":true}}');
      const out = looseObj(evil) as Record<string, unknown>;
      expect(out.id).toBe("1");
      expect(out.extra).toBe("ok");
      expect(Object.hasOwn(out, "__proto__")).toBe(false);
    });

    it("compiles pure Zod v4 schemas including safeint, min/max, regex, defaults, enum, and strictObject", () => {
      const zodSchema = z.object({
        name: z.string().min(2).max(10).regex(/^[a-z]+$/),
        count: z.number().int().min(1).max(99),
        enabled: z.boolean().optional().default(true),
        role: z.enum(["duke", "guard"]),
        nick: z.string().nullable(),
      });

      const strictFn = tryCompileFastValidator(zodSchema, false)!;
      const coerceFn = tryCompileFastValidator(zodSchema, true)!;
      expect(strictFn).toBeDefined();
      expect(coerceFn).toBeDefined();

      expect(
        strictFn({ name: "duke", count: 5, role: "duke", nick: null }),
      ).toEqual({ name: "duke", count: 5, enabled: true, role: "duke", nick: null });

      expect(
        coerceFn({ name: "duke", count: "5", enabled: "false", role: "duke", nick: null }),
      ).toEqual({ name: "duke", count: 5, enabled: false, role: "duke", nick: null });

      expect(
        strictFn({ name: "duke", count: 1.5, role: "duke", nick: null }),
      ).toBe(FAST_VALIDATION_FAIL);

      const zStrict = tryCompileFastValidator(z.strictObject({ x: z.string() }), false)!;
      expect(zStrict({ x: "ok", y: 1 })).toBe(FAST_VALIDATION_FAIL);
    });

    it("bails out soundly on transforms, custom checks, refinements, async schemas, and non-primitive defaults", () => {
      expect(tryCompileFastValidator(v.pipe(v.string(), v.transform((s) => s.trim())), true)).toBeUndefined();
      expect(tryCompileFastValidator(v.pipe(v.string(), v.check((s) => s.length > 0)), true)).toBeUndefined();
      expect(tryCompileFastValidator(v.pipe(v.string(), v.email()), true)).toBeUndefined();
      expect(tryCompileFastValidator(v.object({ items: v.optional(v.array(v.string()), () => []) }), true)).toBeUndefined();
      expect(tryCompileFastValidator(v.object({ meta: v.optional(v.object({}), {}) }), true)).toBeUndefined();
      expect(tryCompileFastValidator(z.string().refine((s) => s.startsWith("a")), true)).toBeUndefined();
      expect(tryCompileFastValidator(z.string().transform((s) => s.toUpperCase()), true)).toBeUndefined();
      expect(tryCompileFastValidator(v.pipeAsync(v.string(), v.checkAsync(async () => true)), true)).toBeUndefined();
      expect(tryCompileFastValidator((x: unknown) => x, true)).toBeUndefined();
      expect(tryCompileFastValidator(v.pipe(v.string(), v.regex(/foo/g)), true)).toBeUndefined();
    });
  });

  describe("tryCompileFastQueryParser", () => {
    it("parses, decodes, coerces, and defaults flat scalar queries in a single pass", () => {
      const schema = v.object({
        category: v.optional(v.string(), "all"),
        limit: v.optional(v.number(), 50),
        active: v.optional(v.boolean()),
      });
      const parser = tryCompileFastQueryParser(schema)!;
      expect(parser).toBeDefined();

      expect(parser("")).toEqual({ category: "all", limit: 50 });
      expect(parser("category=tools&limit=50")).toEqual({ category: "tools", limit: 50 });
      expect(parser("?category=power+tools&limit=25&active=true")).toEqual({
        category: "power tools",
        limit: 25,
        active: true,
      });
      expect(parser("category=hello%20world&ignored=1&__proto__=evil")).toEqual({
        category: "hello world",
        limit: 50,
      });

      // Duplicate declared keys or invalid values bail out with FAST_VALIDATION_FAIL
      expect(parser("category=a&category=b")).toBe(FAST_VALIDATION_FAIL);
      expect(parser("limit=notanumber")).toBe(FAST_VALIDATION_FAIL);
      expect(parser("active=maybe")).toBe(FAST_VALIDATION_FAIL);
    });

    it("falls back cleanly with accurate rawSearch on invalid query values in createFetchHandler", async () => {
      const route = defineRoute({
        search: v.object({
          category: v.optional(v.string(), "all"),
          limit: v.optional(v.number(), 50),
        }),
      });
      const GET = route.handler((ev) => json(ev.search));
      const fetchHandler = createFetchHandler([
        {
          path: "/items",
          $$route: { require: () => ({ route }) },
          $GET: { require: () => ({ GET }) },
        },
      ]);

      const okRes = await fetchHandler(new Request("http://localhost/items?category=tools&limit=20"));
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ category: "tools", limit: 20 });

      const failRes = await fetchHandler(new Request("http://localhost/items?category=tools&limit=bad"));
      expect(failRes.status).toBe(400);
      const problem = await failRes.json();
      expect(problem.target).toBe("search");
      expect(problem.issues.length).toBeGreaterThan(0);
    });
  });

  describe("tryCompileFastJsonSerializer", () => {
    it("serializes closed object schemas accurately including escaping, nullables, optionals, and arrays", () => {
      const schema = v.object({
        id: v.number(),
        name: v.string(),
        ok: v.boolean(),
        note: v.nullable(v.string()),
        opt: v.optional(v.string()),
        tags: v.array(v.string()),
      });
      const ser = tryCompileFastJsonSerializer(schema)!;
      expect(ser).toBeDefined();

      const sample = {
        id: 42,
        name: 'A "quoted" \\ line\nend',
        ok: true,
        note: null,
        tags: ["x", "y"],
      };
      expect(JSON.parse(ser(sample))).toEqual(sample);
      expect(tryCompileFastJsonSerializer(v.looseObject({ id: v.string() }))).toBeUndefined();
    });
  });
});
