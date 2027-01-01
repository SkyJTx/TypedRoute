/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { isForbiddenKey, safeDecodeComponent } from "./coercion";

/**
 * Sentinel returned by optimistic JIT validators and query parsers when input fails
 * validation or requires exact slow-path fallback to the original schema library.
 */
export const FAST_VALIDATION_FAIL: unique symbol = /* @__PURE__ */ Symbol("typed-routes.fastValidationFail");

type FastValidatorFn = (input: unknown) => unknown;
type FastQueryParserFn = (searchStr: string) => unknown;
type FastJsonSerializerFn = (data: unknown) => string;

type PrimitiveDefault = string | number | boolean | null;

type JitNode =
  | {
      kind: "string";
      minLen?: number;
      maxLen?: number;
      exactLen?: number;
      regex?: RegExp;
    }
  | {
      kind: "number";
      requireFinite: boolean;
      int?: boolean;
      safeInt?: boolean;
      min?: number;
      minInclusive?: boolean;
      max?: number;
      maxInclusive?: boolean;
    }
  | { kind: "boolean" }
  | { kind: "null" }
  | { kind: "literal"; value: PrimitiveDefault }
  | { kind: "picklist"; values: readonly (string | number | boolean)[] }
  | {
      kind: "optional";
      inner: JitNode;
      exact: boolean;
      hasDefault: boolean;
      defaultValue: PrimitiveDefault | undefined;
    }
  | { kind: "nullable"; inner: JitNode }
  | {
      kind: "nullish";
      inner: JitNode;
      hasDefault: boolean;
      defaultValue: PrimitiveDefault | undefined;
    }
  | {
      kind: "array";
      item: JitNode;
      minLen?: number;
      maxLen?: number;
      exactLen?: number;
    }
  | {
      kind: "object";
      mode: "strip" | "strict" | "loose";
      entries: readonly { key: string; node: JitNode }[];
    };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isSafePrimitiveDefault(v: unknown): v is PrimitiveDefault {
  if (v === null) return true;
  const t = typeof v;
  return t === "string" || t === "boolean" || (t === "number" && Number.isFinite(v));
}

function isSafeRegex(re: unknown): re is RegExp {
  return re instanceof RegExp && !re.global && !re.sticky;
}

function applyValibotPipe(base: JitNode, pipe: readonly unknown[]): JitNode | null {
  let node: JitNode = base;
  for (let i = 1; i < pipe.length; i++) {
    const action = pipe[i];
    if (!isObj(action) || action.async === true || typeof action.type !== "string") {
      return null;
    }
    switch (action.type) {
      case "min_length": {
        if (typeof action.requirement !== "number") return null;
        if (node.kind === "string" || node.kind === "array") {
          node = {
            ...node,
            minLen:
              node.minLen === undefined
                ? action.requirement
                : Math.max(node.minLen, action.requirement),
          };
          break;
        }
        return null;
      }
      case "max_length": {
        if (typeof action.requirement !== "number") return null;
        if (node.kind === "string" || node.kind === "array") {
          node = {
            ...node,
            maxLen:
              node.maxLen === undefined
                ? action.requirement
                : Math.min(node.maxLen, action.requirement),
          };
          break;
        }
        return null;
      }
      case "length": {
        if (typeof action.requirement !== "number") return null;
        if (node.kind === "string" || node.kind === "array") {
          node = { ...node, exactLen: action.requirement };
          break;
        }
        return null;
      }
      case "min_value": {
        if (typeof action.requirement !== "number" || node.kind !== "number") return null;
        node = {
          ...node,
          min: action.requirement,
          minInclusive: true,
        };
        break;
      }
      case "max_value": {
        if (typeof action.requirement !== "number" || node.kind !== "number") return null;
        node = {
          ...node,
          max: action.requirement,
          maxInclusive: true,
        };
        break;
      }
      case "integer": {
        if (node.kind !== "number") return null;
        node = { ...node, int: true };
        break;
      }
      case "safe_integer": {
        if (node.kind !== "number") return null;
        node = { ...node, safeInt: true };
        break;
      }
      case "regex": {
        if (node.kind !== "string" || !isSafeRegex(action.requirement)) return null;
        if (node.regex !== undefined) return null; // avoid chaining multiple regexes
        node = { ...node, regex: action.requirement };
        break;
      }
      default:
        // Unknown action (transform, trim, check, email, custom, etc.) -> bail out soundly
        return null;
    }
  }
  return node;
}

function parseValibotNode(schema: Record<string, unknown>): JitNode | null {
  if (schema.async === true || typeof schema.type !== "string") {
    return null;
  }

  let base: JitNode | null = null;
  switch (schema.type) {
    case "string":
      base = { kind: "string" };
      break;
    case "number":
      // Valibot v.number() accepts finite numbers and rejects NaN & Infinity
      base = { kind: "number", requireFinite: true };
      break;
    case "boolean":
      base = { kind: "boolean" };
      break;
    case "null":
      base = { kind: "null" };
      break;
    case "literal": {
      const lit = schema.literal;
      if (!isSafePrimitiveDefault(lit)) return null;
      base = { kind: "literal", value: lit };
      break;
    }
    case "picklist": {
      const opts = schema.options;
      if (!Array.isArray(opts) || opts.length === 0) return null;
      const values: (string | number | boolean)[] = [];
      for (let i = 0; i < opts.length; i++) {
        const opt = opts[i];
        const t = typeof opt;
        if (t !== "string" && t !== "number" && t !== "boolean") return null;
        values.push(opt as string | number | boolean);
      }
      base = { kind: "picklist", values };
      break;
    }
    case "optional":
    case "exact_optional":
    case "undefinedable": {
      if (!isObj(schema.wrapped)) return null;
      const inner = parseSchemaNode(schema.wrapped);
      if (inner === null) return null;
      const hasDefault = schema.default !== undefined;
      if (hasDefault && !isSafePrimitiveDefault(schema.default)) {
        return null;
      }
      base = {
        kind: "optional",
        inner,
        exact: schema.type === "exact_optional",
        hasDefault,
        defaultValue: hasDefault ? (schema.default as PrimitiveDefault) : undefined,
      };
      break;
    }
    case "nullable": {
      if (!isObj(schema.wrapped)) return null;
      // Bail out on nullable default to preserve exact Valibot semantics
      if (schema.default !== undefined) return null;
      const inner = parseSchemaNode(schema.wrapped);
      if (inner === null) return null;
      base = { kind: "nullable", inner };
      break;
    }
    case "nullish": {
      if (!isObj(schema.wrapped)) return null;
      const inner = parseSchemaNode(schema.wrapped);
      if (inner === null) return null;
      const hasDefault = schema.default !== undefined;
      if (hasDefault && !isSafePrimitiveDefault(schema.default)) {
        return null;
      }
      base = {
        kind: "nullish",
        inner,
        hasDefault,
        defaultValue: hasDefault ? (schema.default as PrimitiveDefault) : undefined,
      };
      break;
    }
    case "array": {
      if (!isObj(schema.item)) return null;
      const item = parseSchemaNode(schema.item);
      if (item === null) return null;
      base = { kind: "array", item };
      break;
    }
    case "object":
    case "strict_object":
    case "loose_object": {
      if (!isObj(schema.entries)) return null;
      const keys = Object.keys(schema.entries);
      const entries: { key: string; node: JitNode }[] = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (isForbiddenKey(key)) return null;
        const prop = schema.entries[key];
        if (!isObj(prop)) return null;
        const node = parseSchemaNode(prop);
        if (node === null) return null;
        entries.push({ key, node });
      }
      const mode =
        schema.type === "strict_object"
          ? "strict"
          : schema.type === "loose_object"
            ? "loose"
            : "strip";
      base = { kind: "object", mode, entries };
      break;
    }
    default:
      return null;
  }

  if (Array.isArray(schema.pipe) && schema.pipe.length > 1) {
    return applyValibotPipe(base, schema.pipe);
  }
  return base;
}

function applyZodChecks(base: JitNode, checks: readonly unknown[]): JitNode | null {
  let node: JitNode = base;
  for (let i = 0; i < checks.length; i++) {
    const rawCheck = checks[i];
    if (!isObj(rawCheck)) return null;
    // Zod v4 wraps checks in `_zod.def`; Zod v3 puts `kind` directly on the check object
    const z4Def = isObj(rawCheck._zod) && isObj(rawCheck._zod.def) ? rawCheck._zod.def : undefined;
    const def = z4Def ?? (isObj(rawCheck.def) ? rawCheck.def : rawCheck);
    const kind = (def.check ?? def.kind) as string | undefined;
    if (typeof kind !== "string") return null;

    switch (kind) {
      case "min_length": {
        const min = def.minimum;
        if (typeof min !== "number") return null;
        if (node.kind === "string" || node.kind === "array") {
          node = { ...node, minLen: node.minLen === undefined ? min : Math.max(node.minLen, min) };
          break;
        }
        return null;
      }
      case "max_length": {
        const max = def.maximum;
        if (typeof max !== "number") return null;
        if (node.kind === "string" || node.kind === "array") {
          node = { ...node, maxLen: node.maxLen === undefined ? max : Math.min(node.maxLen, max) };
          break;
        }
        return null;
      }
      case "min": {
        const val = def.value;
        if (typeof val !== "number") return null;
        if (node.kind === "string" || node.kind === "array") {
          node = { ...node, minLen: node.minLen === undefined ? val : Math.max(node.minLen, val) };
          break;
        }
        if (node.kind === "number") {
          node = { ...node, min: val, minInclusive: def.inclusive !== false };
          break;
        }
        return null;
      }
      case "max": {
        const val = def.value;
        if (typeof val !== "number") return null;
        if (node.kind === "string" || node.kind === "array") {
          node = { ...node, maxLen: node.maxLen === undefined ? val : Math.min(node.maxLen, val) };
          break;
        }
        if (node.kind === "number") {
          node = { ...node, max: val, maxInclusive: def.inclusive !== false };
          break;
        }
        return null;
      }
      case "greater_than": {
        if (node.kind !== "number" || typeof def.value !== "number") return null;
        node = { ...node, min: def.value, minInclusive: def.inclusive === true };
        break;
      }
      case "less_than": {
        if (node.kind !== "number" || typeof def.value !== "number") return null;
        node = { ...node, max: def.value, maxInclusive: def.inclusive === true };
        break;
      }
      case "number_format": {
        if (node.kind !== "number") return null;
        if (def.format === "safeint") {
          node = { ...node, safeInt: true };
          break;
        }
        return null;
      }
      case "int": {
        if (node.kind !== "number") return null;
        node = { ...node, int: true };
        break;
      }
      case "string_format": {
        if (node.kind !== "string" || def.format !== "regex" || !isSafeRegex(def.pattern)) {
          return null;
        }
        if (node.regex !== undefined) return null;
        node = { ...node, regex: def.pattern };
        break;
      }
      case "regex": {
        if (node.kind !== "string" || !isSafeRegex(def.regex)) return null;
        if (node.regex !== undefined) return null;
        node = { ...node, regex: def.regex };
        break;
      }
      default:
        return null;
    }
  }
  return node;
}

function parseZodNode(schema: Record<string, unknown>): JitNode | null {
  const def = (isObj(schema._def) ? schema._def : isObj(schema.def) ? schema.def : undefined) as
    | Record<string, unknown>
    | undefined;
  if (!def) return null;
  const typeName = (def.typeName ?? def.type) as string | undefined;
  if (typeof typeName !== "string") return null;

  let base: JitNode | null = null;
  switch (typeName) {
    case "ZodString":
    case "string": {
      if (def.coerce === true) return null;
      base = { kind: "string" };
      break;
    }
    case "ZodNumber":
    case "number": {
      if (def.coerce === true) return null;
      base = { kind: "number", requireFinite: true };
      break;
    }
    case "ZodBoolean":
    case "boolean": {
      if (def.coerce === true) return null;
      base = { kind: "boolean" };
      break;
    }
    case "ZodNull":
    case "null":
      base = { kind: "null" };
      break;
    case "ZodLiteral":
    case "literal": {
      const val =
        def.value !== undefined
          ? def.value
          : Array.isArray(def.values) && def.values.length === 1
            ? def.values[0]
            : Symbol("unsupported");
      if (!isSafePrimitiveDefault(val)) return null;
      base = { kind: "literal", value: val };
      break;
    }
    case "ZodEnum":
    case "enum": {
      const vals = Array.isArray(def.values)
        ? def.values
        : isObj(def.entries)
          ? Object.values(def.entries)
          : null;
      if (!vals || vals.length === 0) return null;
      const clean: (string | number | boolean)[] = [];
      for (let i = 0; i < vals.length; i++) {
        const t = typeof vals[i];
        if (t !== "string" && t !== "number" && t !== "boolean") return null;
        clean.push(vals[i] as string | number | boolean);
      }
      base = { kind: "picklist", values: clean };
      break;
    }
    case "ZodOptional":
    case "optional": {
      if (!isObj(def.innerType)) return null;
      const inner = parseSchemaNode(def.innerType);
      if (inner === null) return null;
      base = { kind: "optional", inner, exact: false, hasDefault: false, defaultValue: undefined };
      break;
    }
    case "ZodDefault":
    case "default": {
      if (!isObj(def.innerType)) return null;
      const rawDefault = def.defaultValue;
      if (typeof rawDefault === "function" || !isSafePrimitiveDefault(rawDefault)) {
        return null;
      }
      const parsedInner = parseSchemaNode(def.innerType);
      if (parsedInner === null) return null;
      const unwrapped =
        parsedInner.kind === "optional" && !parsedInner.hasDefault
          ? parsedInner.inner
          : parsedInner;
      base = {
        kind: "optional",
        inner: unwrapped,
        exact: false,
        hasDefault: true,
        defaultValue: rawDefault,
      };
      break;
    }
    case "ZodNullable":
    case "nullable": {
      if (!isObj(def.innerType)) return null;
      const inner = parseSchemaNode(def.innerType);
      if (inner === null) return null;
      base = { kind: "nullable", inner };
      break;
    }
    case "ZodArray":
    case "array": {
      const elem = def.type ?? def.element;
      if (!isObj(elem)) return null;
      const item = parseSchemaNode(elem);
      if (item === null) return null;
      let minLen: number | undefined;
      let maxLen: number | undefined;
      let exactLen: number | undefined;
      if (isObj(def.minLength) && typeof def.minLength.value === "number") {
        minLen = def.minLength.value;
      }
      if (isObj(def.maxLength) && typeof def.maxLength.value === "number") {
        maxLen = def.maxLength.value;
      }
      if (isObj(def.exactLength) && typeof def.exactLength.value === "number") {
        exactLen = def.exactLength.value;
      }
      base = { kind: "array", item, minLen, maxLen, exactLen };
      break;
    }
    case "ZodObject":
    case "object": {
      const rawShape = typeof def.shape === "function" ? def.shape() : def.shape;
      if (!isObj(rawShape)) return null;
      let mode: "strip" | "strict" | "loose" = "strip";
      if (def.unknownKeys === "strict") {
        mode = "strict";
      } else if (def.unknownKeys === "passthrough") {
        mode = "loose";
      } else if (isObj(def.catchall)) {
        const cDef = (isObj(def.catchall._def) ? def.catchall._def : def.catchall.def) as
          | Record<string, unknown>
          | undefined;
        const cType = cDef ? (cDef.typeName ?? cDef.type) : undefined;
        if (cType === "ZodNever" || cType === "never") {
          mode = "strict";
        } else if (cType === "ZodUnknown" || cType === "unknown") {
          mode = "loose";
        } else {
          return null;
        }
      }
      const keys = Object.keys(rawShape);
      const entries: { key: string; node: JitNode }[] = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (isForbiddenKey(key)) return null;
        const prop = rawShape[key];
        if (!isObj(prop)) return null;
        const node = parseSchemaNode(prop);
        if (node === null) return null;
        entries.push({ key, node });
      }
      base = { kind: "object", mode, entries };
      break;
    }
    default:
      return null;
  }

  if (Array.isArray(def.checks) && def.checks.length > 0) {
    return applyZodChecks(base, def.checks);
  }
  return base;
}

function parseSchemaNode(schema: unknown): JitNode | null {
  if (!isObj(schema)) {
    return null;
  }
  if (schema.kind === "schema" && typeof schema.type === "string") {
    return parseValibotNode(schema);
  }
  if (isObj(schema._def) || isObj(schema.def)) {
    return parseZodNode(schema);
  }
  return null;
}

function parseFiniteNumCoerce(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return Number.NaN;
  const len = v.length;
  if (len === 0) return Number.NaN;
  const c0 = v.charCodeAt(0);
  if (c0 === 32 || c0 === 9) {
    let i = 1;
    while (i < len) {
      const code = v.charCodeAt(i);
      if (code !== 32 && code !== 9) break;
      i++;
    }
    if (i === len) return Number.NaN;
  }
  const n = +v;
  return Number.isFinite(n) ? n : Number.NaN;
}

export interface CompiledFastValidator {
  readonly fn: FastValidatorFn;
  readonly exactFailure: boolean;
}

function hasNonStringPicklist(node: JitNode): boolean {
  switch (node.kind) {
    case "picklist":
      for (let i = 0; i < node.values.length; i++) {
        if (typeof node.values[i] !== "string") {
          return true;
        }
      }
      return false;
    case "optional":
    case "nullable":
    case "nullish":
      return hasNonStringPicklist(node.inner);
    case "array":
      return hasNonStringPicklist(node.item);
    case "object":
      for (let i = 0; i < node.entries.length; i++) {
        if (hasNonStringPicklist(node.entries[i].node)) {
          return true;
        }
      }
      return false;
    default:
      return false;
  }
}

/**
 * Compiles a pure Valibot or Zod schema into an optimistic single-pass JS validator
 * along with exact-failure metadata indicating whether `FAST_VALIDATION_FAIL`
 * guarantees the underlying schema (including primitive coercion) would also fail.
 */
export function tryCompileFastValidatorWithMeta(
  schema: unknown,
  allowCoercion: boolean,
): CompiledFastValidator | undefined {
  const root = parseSchemaNode(schema);
  if (root === null) {
    return undefined;
  }
  const exactFailure = !allowCoercion || !hasNonStringPicklist(root);

  const regexes: RegExp[] = [];
  let varCounter = 0;
  const nextVar = () => `_v${varCounter++}`;
  const lines: string[] = [];

  const emitNode = (node: JitNode, inputExpr: string, outVar: string): boolean => {
    switch (node.kind) {
      case "string": {
        lines.push(`if (typeof ${inputExpr} !== "string") return FAIL;`);
        if (node.exactLen !== undefined) {
          lines.push(`if (${inputExpr}.length !== ${node.exactLen}) return FAIL;`);
        }
        if (node.minLen !== undefined) {
          lines.push(`if (${inputExpr}.length < ${node.minLen}) return FAIL;`);
        }
        if (node.maxLen !== undefined) {
          lines.push(`if (${inputExpr}.length > ${node.maxLen}) return FAIL;`);
        }
        if (node.regex !== undefined) {
          const rIdx = regexes.length;
          regexes.push(node.regex);
          lines.push(`if (!regs[${rIdx}].test(${inputExpr})) return FAIL;`);
        }
        lines.push(`const ${outVar} = ${inputExpr};`);
        return true;
      }
      case "number": {
        if (allowCoercion) {
          lines.push(`const ${outVar} = parseNum(${inputExpr});`);
          if (node.requireFinite) {
            lines.push(`if (!Number.isFinite(${outVar})) return FAIL;`);
          } else {
            lines.push(`if (Number.isNaN(${outVar})) return FAIL;`);
          }
        } else {
          lines.push(`if (typeof ${inputExpr} !== "number") return FAIL;`);
          if (node.requireFinite) {
            lines.push(`if (!Number.isFinite(${inputExpr})) return FAIL;`);
          } else {
            lines.push(`if (Number.isNaN(${inputExpr})) return FAIL;`);
          }
          lines.push(`const ${outVar} = ${inputExpr};`);
        }
        if (node.safeInt) {
          lines.push(`if (!Number.isSafeInteger(${outVar})) return FAIL;`);
        } else if (node.int) {
          lines.push(`if (!Number.isInteger(${outVar})) return FAIL;`);
        }
        if (node.min !== undefined) {
          const op = node.minInclusive === false ? "<=" : "<";
          lines.push(`if (${outVar} ${op} ${node.min}) return FAIL;`);
        }
        if (node.max !== undefined) {
          const op = node.maxInclusive === false ? ">=" : ">";
          lines.push(`if (${outVar} ${op} ${node.max}) return FAIL;`);
        }
        return true;
      }
      case "boolean": {
        if (allowCoercion) {
          lines.push(
            `let ${outVar}; if (typeof ${inputExpr} === "boolean") ${outVar} = ${inputExpr}; else if (${inputExpr} === "true") ${outVar} = true; else if (${inputExpr} === "false") ${outVar} = false; else return FAIL;`,
          );
        } else {
          lines.push(`if (typeof ${inputExpr} !== "boolean") return FAIL;`);
          lines.push(`const ${outVar} = ${inputExpr};`);
        }
        return true;
      }
      case "null": {
        lines.push(`if (${inputExpr} !== null) return FAIL;`);
        lines.push(`const ${outVar} = null;`);
        return true;
      }
      case "literal": {
        const litCode = JSON.stringify(node.value);
        if (allowCoercion && typeof node.value === "number") {
          lines.push(`const ${outVar} = parseNum(${inputExpr});`);
          lines.push(`if (${outVar} !== ${litCode}) return FAIL;`);
        } else if (allowCoercion && typeof node.value === "boolean") {
          lines.push(
            `const ${outVar} = ${inputExpr} === ${litCode} || ${inputExpr} === ${JSON.stringify(String(node.value))} ? ${litCode} : FAIL;`,
          );
          lines.push(`if (${outVar} === FAIL) return FAIL;`);
        } else {
          lines.push(`if (${inputExpr} !== ${litCode}) return FAIL;`);
          lines.push(`const ${outVar} = ${litCode};`);
        }
        return true;
      }
      case "picklist": {
        const checks = node.values.map((v) => `${inputExpr} === ${JSON.stringify(v)}`).join(" || ");
        lines.push(`if (!(${checks})) return FAIL;`);
        lines.push(`const ${outVar} = ${inputExpr};`);
        return true;
      }
      case "optional": {
        const fallbackExpr = node.hasDefault ? JSON.stringify(node.defaultValue) : "undefined";
        lines.push(`let ${outVar};`);
        lines.push(`if (${inputExpr} === undefined) { ${outVar} = ${fallbackExpr}; } else {`);
        const innerVar = nextVar();
        if (!emitNode(node.inner, inputExpr, innerVar)) return false;
        lines.push(`${outVar} = ${innerVar};`);
        lines.push(`}`);
        return true;
      }
      case "nullable": {
        lines.push(`let ${outVar};`);
        lines.push(`if (${inputExpr} === null) { ${outVar} = null; } else {`);
        const innerVar = nextVar();
        if (!emitNode(node.inner, inputExpr, innerVar)) return false;
        lines.push(`${outVar} = ${innerVar};`);
        lines.push(`}`);
        return true;
      }
      case "nullish": {
        const fallbackExpr = node.hasDefault ? JSON.stringify(node.defaultValue) : inputExpr;
        lines.push(`let ${outVar};`);
        lines.push(
          `if (${inputExpr} === undefined || ${inputExpr} === null) { ${outVar} = ${fallbackExpr}; } else {`,
        );
        const innerVar = nextVar();
        if (!emitNode(node.inner, inputExpr, innerVar)) return false;
        lines.push(`${outVar} = ${innerVar};`);
        lines.push(`}`);
        return true;
      }
      case "array": {
        lines.push(`if (!Array.isArray(${inputExpr})) return FAIL;`);
        const lenVar = nextVar();
        lines.push(`const ${lenVar} = ${inputExpr}.length;`);
        if (node.exactLen !== undefined) {
          lines.push(`if (${lenVar} !== ${node.exactLen}) return FAIL;`);
        }
        if (node.minLen !== undefined) {
          lines.push(`if (${lenVar} < ${node.minLen}) return FAIL;`);
        }
        if (node.maxLen !== undefined) {
          lines.push(`if (${lenVar} > ${node.maxLen}) return FAIL;`);
        }
        const idxVar = nextVar();
        const itemInVar = nextVar();
        const itemOutVar = nextVar();
        lines.push(`const ${outVar} = new Array(${lenVar});`);
        lines.push(`for (let ${idxVar} = 0; ${idxVar} < ${lenVar}; ${idxVar}++) {`);
        lines.push(`const ${itemInVar} = ${inputExpr}[${idxVar}];`);
        if (!emitNode(node.item, itemInVar, itemOutVar)) return false;
        lines.push(`${outVar}[${idxVar}] = ${itemOutVar};`);
        lines.push(`}`);
        return true;
      }
      case "object": {
        lines.push(
          `if (typeof ${inputExpr} !== "object" || ${inputExpr} === null || Array.isArray(${inputExpr})) return FAIL;`,
        );
        const rawVars: string[] = [];
        const outVars: string[] = [];
        let allHavePresentValue = true;

        for (let i = 0; i < node.entries.length; i++) {
          const entry = node.entries[i];
          const kLit = JSON.stringify(entry.key);
          const rawVar = nextVar();
          const fieldOutVar = nextVar();
          rawVars.push(rawVar);
          outVars.push(fieldOutVar);
          if (entry.node.kind === "optional" && entry.node.exact) {
            // exact_optional rejects explicit `undefined` property values
            lines.push(`if (${kLit} in ${inputExpr} && ${inputExpr}[${kLit}] === undefined) return FAIL;`);
          }
          if (
            (entry.node.kind === "optional" || entry.node.kind === "nullish") &&
            !entry.node.hasDefault
          ) {
            allHavePresentValue = false;
          }
          lines.push(`const ${rawVar} = ${inputExpr}[${kLit}];`);
          if (!emitNode(entry.node, rawVar, fieldOutVar)) return false;
        }

        if (node.mode === "strict") {
          const allowed = new Set(node.entries.map((e) => e.key));
          const kVar = nextVar();
          const cond = node.entries.map((e) => `${kVar} !== ${JSON.stringify(e.key)}`).join(" && ");
          lines.push(`for (const ${kVar} in ${inputExpr}) {`);
          if (allowed.size > 0) {
            lines.push(
              `if (Object.prototype.hasOwnProperty.call(${inputExpr}, ${kVar}) && ${cond}) return FAIL;`,
            );
          } else {
            lines.push(`if (Object.prototype.hasOwnProperty.call(${inputExpr}, ${kVar})) return FAIL;`);
          }
          lines.push(`}`);
        }

        if (node.mode === "loose") {
          const kVar = nextVar();
          const fields = node.entries
            .map((e, i) => `${JSON.stringify(e.key)}: ${outVars[i]}`)
            .join(", ");
          lines.push(`const ${outVar} = { ${fields} };`);
          const cond = node.entries.map((e) => `${kVar} !== ${JSON.stringify(e.key)}`).join(" && ");
          lines.push(`for (const ${kVar} in ${inputExpr}) {`);
          lines.push(
            `if (${kVar} !== "__proto__" && ${kVar} !== "constructor" && ${kVar} !== "prototype" && Object.prototype.hasOwnProperty.call(${inputExpr}, ${kVar})${cond ? ` && ${cond}` : ""}) { ${outVar}[${kVar}] = ${inputExpr}[${kVar}]; }`,
          );
          lines.push(`}`);
        } else if (allHavePresentValue) {
          const fields = node.entries
            .map((e, i) => `${JSON.stringify(e.key)}: ${outVars[i]}`)
            .join(", ");
          lines.push(`const ${outVar} = { ${fields} };`);
        } else {
          lines.push(`const ${outVar} = {};`);
          for (let i = 0; i < node.entries.length; i++) {
            const entry = node.entries[i];
            const kLit = JSON.stringify(entry.key);
            if (
              (entry.node.kind === "optional" || entry.node.kind === "nullish") &&
              !entry.node.hasDefault
            ) {
              lines.push(
                `if (${rawVars[i]} !== undefined || ${kLit} in ${inputExpr}) { ${outVar}[${kLit}] = ${outVars[i]}; }`,
              );
            } else {
              lines.push(`${outVar}[${kLit}] = ${outVars[i]};`);
            }
          }
        }
        return true;
      }
    }
  };

  const resultVar = nextVar();
  if (!emitNode(root, "inp", resultVar)) {
    return undefined;
  }
  lines.push(`return ${resultVar};`);

  try {
    const factory = new Function("FAIL", "parseNum", "regs", `return function fastValidate(inp) {\n${lines.join("\n")}\n};`) as (
      fail: symbol,
      parseNum: typeof parseFiniteNumCoerce,
      regs: RegExp[],
    ) => FastValidatorFn;
    return {
      fn: factory(FAST_VALIDATION_FAIL, parseFiniteNumCoerce, regexes),
      exactFailure,
    };
  } catch {
    return undefined;
  }
}

/**
 * Compiles a pure Valibot or Zod schema into an optimistic single-pass JS validator
 * with optional targeted primitive coercion. Returns `undefined` when the schema uses
 * unsupported features or `new Function` is unavailable (CSP / edge runtimes).
 */
export function tryCompileFastValidator(
  schema: unknown,
  allowCoercion: boolean,
): FastValidatorFn | undefined {
  return tryCompileFastValidatorWithMeta(schema, allowCoercion)?.fn;
}

function isFlatScalarNode(node: JitNode): boolean {
  if (node.kind === "optional") {
    return (
      node.inner.kind === "string" ||
      node.inner.kind === "number" ||
      node.inner.kind === "boolean" ||
      node.inner.kind === "literal" ||
      node.inner.kind === "picklist"
    );
  }
  return (
    node.kind === "string" ||
    node.kind === "number" ||
    node.kind === "boolean" ||
    node.kind === "literal" ||
    node.kind === "picklist"
  );
}

/**
 * Compiles a flat scalar Valibot or Zod object schema into a single-pass query string
 * scanner + validator + coercer that skips allocating an intermediate `parseFastQueryString` record.
 * Returns `FAST_VALIDATION_FAIL` on duplicate declared keys or invalid values for exact fallback.
 */
export function tryCompileFastQueryParser(schema: unknown): FastQueryParserFn | undefined {
  const root = parseSchemaNode(schema);
  if (root === null || root.kind !== "object" || root.mode !== "strip") {
    return undefined;
  }
  const entries = root.entries;
  if (entries.length === 0 || entries.length > 16) {
    return undefined;
  }
  for (let i = 0; i < entries.length; i++) {
    if (!isFlatScalarNode(entries[i].node)) {
      return undefined;
    }
  }

  const regexes: RegExp[] = [];
  const initLines: string[] = [];
  const switchCases: string[] = [];
  const finalizeLines: string[] = [];
  const litFields: string[] = [];
  let allHaveDefault = true;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const node = entry.node;
    const isOpt = node.kind === "optional";
    const inner = isOpt ? node.inner : node;
    const hasDef = isOpt && node.hasDefault;
    if (isOpt && !hasDef) {
      allHaveDefault = false;
    }
    const valVar = `v${i}`;
    const seenVar = `s${i}`;
    initLines.push(`let ${valVar} = undefined; let ${seenVar} = false;`);

    switchCases.push(
      `case ${JSON.stringify(entry.key)}: if (${seenVar}) return FAIL; ${seenVar} = true; ${valVar} = val; break;`,
    );

    const kLit = JSON.stringify(entry.key);
    const coerceAndCheck = (expr: string, target: string): boolean => {
      switch (inner.kind) {
        case "string":
          finalizeLines.push(`if (typeof ${expr} !== "string") return FAIL;`);
          if (inner.exactLen !== undefined) {
            finalizeLines.push(`if (${expr}.length !== ${inner.exactLen}) return FAIL;`);
          }
          if (inner.minLen !== undefined) {
            finalizeLines.push(`if (${expr}.length < ${inner.minLen}) return FAIL;`);
          }
          if (inner.maxLen !== undefined) {
            finalizeLines.push(`if (${expr}.length > ${inner.maxLen}) return FAIL;`);
          }
          if (inner.regex !== undefined) {
            const rIdx = regexes.length;
            regexes.push(inner.regex);
            finalizeLines.push(`if (!regs[${rIdx}].test(${expr})) return FAIL;`);
          }
          finalizeLines.push(`${target} = ${expr};`);
          return true;
        case "number":
          finalizeLines.push(`const n${i} = parseNum(${expr});`);
          finalizeLines.push(
            inner.requireFinite
              ? `if (!Number.isFinite(n${i})) return FAIL;`
              : `if (Number.isNaN(n${i})) return FAIL;`,
          );
          if (inner.safeInt) {
            finalizeLines.push(`if (!Number.isSafeInteger(n${i})) return FAIL;`);
          } else if (inner.int) {
            finalizeLines.push(`if (!Number.isInteger(n${i})) return FAIL;`);
          }
          if (inner.min !== undefined) {
            finalizeLines.push(
              `if (n${i} ${inner.minInclusive === false ? "<=" : "<"} ${inner.min}) return FAIL;`,
            );
          }
          if (inner.max !== undefined) {
            finalizeLines.push(
              `if (n${i} ${inner.maxInclusive === false ? ">=" : ">"} ${inner.max}) return FAIL;`,
            );
          }
          finalizeLines.push(`${target} = n${i};`);
          return true;
        case "boolean":
          finalizeLines.push(
            `if (${expr} === "true") ${target} = true; else if (${expr} === "false") ${target} = false; else return FAIL;`,
          );
          return true;
        case "literal": {
          const litCode = JSON.stringify(inner.value);
          if (typeof inner.value === "number") {
            finalizeLines.push(`const l${i} = parseNum(${expr}); if (l${i} !== ${litCode}) return FAIL; ${target} = l${i};`);
          } else if (typeof inner.value === "boolean") {
            finalizeLines.push(`if (${expr} !== ${JSON.stringify(String(inner.value))}) return FAIL; ${target} = ${litCode};`);
          } else {
            finalizeLines.push(`if (${expr} !== ${litCode}) return FAIL; ${target} = ${litCode};`);
          }
          return true;
        }
        case "picklist": {
          const checks = inner.values
            .map((v) => `${expr} === ${JSON.stringify(typeof v === "string" ? v : String(v))}`)
            .join(" || ");
          finalizeLines.push(`if (!(${checks})) return FAIL;`);
          if (inner.values.every((v) => typeof v === "string")) {
            finalizeLines.push(`${target} = ${expr};`);
          } else {
            // Fall back for numeric/boolean picklists to match exact coercion
            return false;
          }
          return true;
        }
        default:
          return false;
      }
    };

    if (isOpt) {
      if (hasDef) {
        finalizeLines.push(`if (!${seenVar}) { ${valVar} = ${JSON.stringify(node.defaultValue)}; } else {`);
      } else {
        finalizeLines.push(`if (${seenVar}) {`);
      }
      if (!coerceAndCheck(valVar, valVar)) return undefined;
      finalizeLines.push(`}`);
    } else {
      finalizeLines.push(`if (!${seenVar}) return FAIL;`);
      if (!coerceAndCheck(valVar, valVar)) return undefined;
    }

    litFields.push(`${kLit}: ${valVar}`);
  }

  let returnBlock: string;
  if (allHaveDefault) {
    returnBlock = `return { ${litFields.join(", ")} };`;
  } else {
    const outLines = [`const out = {};`];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const kLit = JSON.stringify(entry.key);
      if (entry.node.kind === "optional" && !entry.node.hasDefault) {
        outLines.push(`if (s${i}) out[${kLit}] = v${i};`);
      } else {
        outLines.push(`out[${kLit}] = v${i};`);
      }
    }
    outLines.push(`return out;`);
    returnBlock = outLines.join("\n");
  }

  const body = `return function fastParseQuery(searchStr) {
${initLines.join("\n")}
const len = searchStr.length;
let pos = len > 0 && searchStr.charCodeAt(0) === 63 ? 1 : 0;
if (pos < len) {
  const needsDecode = searchStr.indexOf("%", pos) !== -1 || searchStr.indexOf("+", pos) !== -1;
  while (pos < len) {
    let ampIdx = searchStr.indexOf("&", pos);
    if (ampIdx === -1) ampIdx = len;
    const eqIdx = searchStr.indexOf("=", pos);
    if (eqIdx === -1 || eqIdx > ampIdx) {
      if (ampIdx > pos) {
        const key = needsDecode ? decode(searchStr.slice(pos, ampIdx)) : searchStr.slice(pos, ampIdx);
        const val = "";
        switch (key) {
${switchCases.join("\n")}
        }
      }
    } else if (eqIdx > pos) {
      const rawKey = searchStr.slice(pos, eqIdx);
      const rawVal = searchStr.slice(eqIdx + 1, ampIdx);
      const key = needsDecode ? decode(rawKey) : rawKey;
      const val = needsDecode && (rawVal.indexOf("%") !== -1 || rawVal.indexOf("+") !== -1)
        ? decode(rawVal.replace(/\\+/g, " "))
        : rawVal;
      switch (key) {
${switchCases.join("\n")}
      }
    }
    pos = ampIdx + 1;
  }
}
${finalizeLines.join("\n")}
${returnBlock}
};`;

  try {
    const factory = new Function("FAIL", "parseNum", "decode", "regs", body) as (
      fail: symbol,
      parseNum: typeof parseFiniteNumCoerce,
      decode: typeof safeDecodeComponent,
      regs: RegExp[],
    ) => FastQueryParserFn;
    return factory(FAST_VALIDATION_FAIL, parseFiniteNumCoerce, safeDecodeComponent, regexes);
  } catch {
    return undefined;
  }
}

function fastEscapeJsonString(str: string): string {
  const len = str.length;
  for (let i = 0; i < len; i++) {
    const c = str.charCodeAt(i);
    if (c === 34 || c === 92 || c < 32 || (c >= 0xd800 && c <= 0xdfff)) {
      return JSON.stringify(str);
    }
  }
  return `"${str}"`;
}

function canCompileSerializer(node: JitNode): boolean {
  switch (node.kind) {
    case "string":
    case "number":
    case "boolean":
    case "null":
    case "literal":
    case "picklist":
      return true;
    case "optional":
    case "nullable":
    case "nullish":
      return canCompileSerializer(node.inner);
    case "array":
      return canCompileSerializer(node.item);
    case "object":
      if (node.mode === "loose") return false;
      return node.entries.every((e) => canCompileSerializer(e.node));
  }
}

/**
 * Compiles a closed object Valibot or Zod schema into a fast direct JSON serializer.
 * Returns `undefined` when the schema contains open/loose shapes or `new Function` is unavailable.
 */
export function tryCompileFastJsonSerializer(schema: unknown): FastJsonSerializerFn | undefined {
  const root = parseSchemaNode(schema);
  if (root === null || root.kind !== "object" || !canCompileSerializer(root)) {
    return undefined;
  }

  let varCtr = 0;
  const nextVar = () => `s${varCtr++}`;

  const emitExpr = (node: JitNode, expr: string): string => {
    switch (node.kind) {
      case "string":
        return `esc(${expr})`;
      case "number":
        return `"" + ${expr}`;
      case "boolean":
        return `(${expr} ? "true" : "false")`;
      case "null":
        return `"null"`;
      case "literal":
        return JSON.stringify(JSON.stringify(node.value));
      case "picklist":
        if (node.values.every((v) => typeof v === "string")) {
          return `esc(${expr})`;
        }
        return `JSON.stringify(${expr})`;
      case "nullable":
        return `(${expr} === null ? "null" : ${emitExpr(node.inner, expr)})`;
      case "optional":
      case "nullish":
        return emitExpr(node.inner, expr);
      case "array": {
        const outV = nextVar();
        const iV = nextVar();
        const arrV = nextVar();
        return `(() => { const ${arrV} = ${expr}; let ${outV} = "["; for (let ${iV} = 0; ${iV} < ${arrV}.length; ${iV}++) { if (${iV} > 0) ${outV} += ","; ${outV} += ${emitExpr(node.item, `${arrV}[${iV}]`)}; } return ${outV} + "]"; })()`;
      }
      case "object": {
        const outV = nextVar();
        const firstV = nextVar();
        const parts: string[] = [`let ${outV} = "{"; let ${firstV} = true;`];
        for (let i = 0; i < node.entries.length; i++) {
          const entry = node.entries[i];
          const valV = nextVar();
          const kPrefix = JSON.stringify(`${JSON.stringify(entry.key)}:`);
          const propNode = entry.node;
          parts.push(`const ${valV} = ${expr}[${JSON.stringify(entry.key)}];`);
          if (propNode.kind === "optional" || propNode.kind === "nullish") {
            parts.push(`if (${valV} !== undefined) {`);
            if (propNode.kind === "nullish") {
              parts.push(
                `${outV} += (${firstV} ? "" : ",") + ${kPrefix} + (${valV} === null ? "null" : ${emitExpr(propNode.inner, valV)}); ${firstV} = false;`,
              );
            } else {
              parts.push(
                `${outV} += (${firstV} ? "" : ",") + ${kPrefix} + ${emitExpr(propNode.inner, valV)}; ${firstV} = false;`,
              );
            }
            parts.push(`}`);
          } else {
            parts.push(
              `${outV} += (${firstV} ? "" : ",") + ${kPrefix} + ${emitExpr(propNode, valV)}; ${firstV} = false;`,
            );
          }
        }
        parts.push(`return ${outV} + "}";`);
        return `(() => { ${parts.join(" ")} })()`;
      }
    }
  };

  const body = `return function fastSerializeJson(d) { return ${emitExpr(root, "d")}; };`;

  try {
    const factory = new Function("esc", body) as (
      esc: typeof fastEscapeJsonString,
    ) => FastJsonSerializerFn;
    return factory(fastEscapeJsonString);
  } catch {
    return undefined;
  }
}
