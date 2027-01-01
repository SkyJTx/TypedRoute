/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type {
  TypeValidator,
  ValidationResult,
  ValidationIssue,
  StandardSchemaV1,
  ZodLikeSchema,
  FunctionValidator,
} from "~/types/type-validator";
import {
  RouteValidationError,
  type RouteValidationTuple,
} from "~/types/route-definition";
import { EMPTY_RECORD, coerceRecordIfChanged } from "./coercion";
import {
  FAST_VALIDATION_FAIL,
  tryCompileFastValidatorWithMeta,
  type CompiledFastValidator,
} from "./jit-compiler";

/**
 * Monomorphic validation outcome structure.
 * Initializes `success`, `data`, and `issues` in a fixed constructor order so V8 Maps,
 * JavaScriptCore Structures, and SpiderMonkey Shapes remain 100% monomorphic across
 * both passing and failing validations.
 */
export class ValidationOutcome<T> {
  public readonly success: boolean;
  public readonly data: T | undefined;
  public readonly issues: ReadonlyArray<ValidationIssue> | undefined;

  public constructor(
    success: boolean,
    data: T | undefined,
    issues: ReadonlyArray<ValidationIssue> | undefined,
  ) {
    this.success = success;
    this.data = data;
    this.issues = issues;
  }

  public static ok<T>(data: T): ValidationResult<T> {
    return new ValidationOutcome<T>(true, data, undefined) as ValidationResult<T>;
  }

  public static fail<T>(issues: ReadonlyArray<ValidationIssue>): ValidationResult<T> {
    return new ValidationOutcome<T>(false, undefined, issues) as ValidationResult<T>;
  }
}

export type CompiledValidator<T = unknown> = (
  rawInput: unknown,
  shouldCoerce?: boolean,
) => ValidationResult<T>;

export type CompiledAsyncValidator<T = unknown> = (
  rawInput: unknown,
  shouldCoerce?: boolean,
) => ValidationResult<T> | Promise<ValidationResult<T>>;

const compiledValidatorCache = /* @__PURE__ */ new WeakMap<object, CompiledValidator<unknown>>();
const compiledAsyncValidatorCache = /* @__PURE__ */ new WeakMap<object, CompiledAsyncValidator<unknown>>();
const fastValidatorCache = /* @__PURE__ */ new WeakMap<object, CompiledFastValidator | null>();

function getFastValidator(validator: unknown): CompiledFastValidator | undefined {
  if (
    (typeof validator !== "object" || validator === null) &&
    typeof validator !== "function"
  ) {
    return undefined;
  }
  const key = validator as object;
  const cached = fastValidatorCache.get(key);
  if (cached !== undefined) {
    return cached === null ? undefined : cached;
  }
  const compiled =
    isStandardSchema(validator) || isZodSchema(validator)
      ? tryCompileFastValidatorWithMeta(validator, true)
      : undefined;
  fastValidatorCache.set(key, compiled ?? null);
  return compiled;
}

/**
 * Returns true if the validator has a compiled single-pass JIT fast validator available.
 */
export function hasFastValidator(validator: unknown): boolean {
  return getFastValidator(validator) !== undefined;
}

/**
 * Type guard for Standard Schema V1.
 */
export function isStandardSchema(v: unknown): v is StandardSchemaV1 {
  return typeof v === "object" && v !== null && "~standard" in v;
}

/**
 * Type guard for legacy Zod-like schemas lacking ~standard.
 */
export function isZodSchema(v: unknown): v is ZodLikeSchema {
  return (
    typeof v === "object" &&
    v !== null &&
    "safeParse" in v &&
    typeof (v as Record<string, unknown>).safeParse === "function"
  );
}

/**
 * Formats Standard Schema issues into normalized ValidationIssue objects.
 */
function formatStandardIssues(
  rawIssues: ReadonlyArray<{
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
  }>,
): ValidationIssue[] {
  const len = rawIssues.length;
  const out: ValidationIssue[] = [];
  for (let i = 0; i < len; i++) {
    const issue = rawIssues[i];
    let pathStr: string | undefined;
    if (issue.path && issue.path.length > 0) {
      const pLen = issue.path.length;
      if (pLen === 1) {
        const seg = issue.path[0];
        pathStr = typeof seg === "object" && seg !== null ? String(seg.key) : String(seg);
      } else {
        const parts: string[] = [];
        for (let j = 0; j < pLen; j++) {
          const seg = issue.path[j];
          parts.push(typeof seg === "object" && seg !== null ? String(seg.key) : String(seg));
        }
        pathStr = parts.join(".");
      }
    }
    out.push({
      message: issue.message,
      path: pathStr,
    });
  }
  return out;
}

/**
 * Extracts validation issues from unknown error payloads.
 */
function extractIssues(err: unknown): ValidationIssue[] {
  if (
    typeof err === "object" &&
    err !== null &&
    "issues" in err &&
    Array.isArray((err as Record<string, unknown>).issues)
  ) {
    const rawIssues = (err as { issues: Array<{ message?: string; path?: unknown }> }).issues;
    const len = rawIssues.length;
    const out: ValidationIssue[] = [];
    for (let i = 0; i < len; i++) {
      const item = rawIssues[i];
      out.push({
        message: String(item.message ?? "Validation failed"),
        path: Array.isArray(item.path) ? item.path.join(".") : undefined,
      });
    }
    return out;
  }
  if (err instanceof Error) {
    return [{ message: err.message }];
  }
  return [{ message: String(err) }];
}

/**
 * Pre-classifies a validator into a specialized, monomorphic execution closure.
 * Cached in a WeakMap so schema shape inspection ("~standard" in v / "safeParse" in v)
 * runs only once per validator lifetime.
 */
export function compileValidator<T>(
  validator: TypeValidator<T>,
  defaultShouldCoerce: boolean = true,
): CompiledValidator<T> {
  const key = validator as unknown as object;
  const cached = defaultShouldCoerce ? compiledValidatorCache.get(key) : undefined;
  if (cached) {
    return cached as CompiledValidator<T>;
  }

  let compiled: CompiledValidator<T>;

  if (isStandardSchema(validator)) {
    const standardValidate = validator["~standard"].validate;
    const fastEntry = defaultShouldCoerce ? getFastValidator(validator) : undefined;
    compiled = function validateStandardSchema(
      rawInput: unknown,
      shouldCoerce: boolean = defaultShouldCoerce,
    ): ValidationResult<T> {
      if (fastEntry !== undefined && shouldCoerce) {
        const fastOut = fastEntry.fn(rawInput);
        if (fastOut !== FAST_VALIDATION_FAIL) {
          return ValidationOutcome.ok<T>(fastOut as T);
        }
      }
      const direct = standardValidate(rawInput);
      if (direct instanceof Promise) {
        return ValidationOutcome.fail<T>([
          {
            message:
              "Asynchronous Standard Schema validators are not supported in synchronous route validation.",
          },
        ]);
      }
      if (!direct.issues) {
        return ValidationOutcome.ok<T>(direct.value as T);
      }
      if (shouldCoerce && typeof rawInput === "object" && rawInput !== null) {
        const coercedInput = coerceRecordIfChanged(rawInput as Record<string, unknown>);
        if (coercedInput !== null) {
          const coercedResult = standardValidate(coercedInput);
          if (coercedResult instanceof Promise) {
            return ValidationOutcome.fail<T>([
              {
                message:
                  "Asynchronous Standard Schema validators are not supported in synchronous route validation.",
              },
            ]);
          }
          if (!coercedResult.issues) {
            return ValidationOutcome.ok<T>(coercedResult.value as T);
          }
        }
      }
      return ValidationOutcome.fail<T>(formatStandardIssues(direct.issues));
    };
  } else if (isZodSchema(validator)) {
    const fastEntry = defaultShouldCoerce ? getFastValidator(validator) : undefined;
    compiled = function validateZodSchema(
      rawInput: unknown,
      shouldCoerce: boolean = defaultShouldCoerce,
    ): ValidationResult<T> {
      if (fastEntry !== undefined && shouldCoerce) {
        const fastOut = fastEntry.fn(rawInput);
        if (fastOut !== FAST_VALIDATION_FAIL) {
          return ValidationOutcome.ok<T>(fastOut as T);
        }
      }
      const direct = validator.safeParse(rawInput);
      if (direct.success) {
        return ValidationOutcome.ok<T>(direct.data as T);
      }
      if (shouldCoerce && typeof rawInput === "object" && rawInput !== null) {
        const coercedInput = coerceRecordIfChanged(rawInput as Record<string, unknown>);
        if (coercedInput !== null) {
          const coercedResult = validator.safeParse(coercedInput);
          if (coercedResult.success) {
            return ValidationOutcome.ok<T>(coercedResult.data as T);
          }
        }
      }
      return ValidationOutcome.fail<T>(extractIssues(direct.error));
    };
  } else if (typeof validator === "function") {
    const fnValidator = validator as FunctionValidator<T>;
    compiled = function validateFunctionParser(
      rawInput: unknown,
      shouldCoerce: boolean = defaultShouldCoerce,
    ): ValidationResult<T> {
      try {
        const result = fnValidator(rawInput as never);
        return ValidationOutcome.ok<T>(result);
      } catch (err) {
        if (shouldCoerce && typeof rawInput === "object" && rawInput !== null) {
          const coercedInput = coerceRecordIfChanged(rawInput as Record<string, unknown>);
          if (coercedInput !== null) {
            try {
              const coercedResult = fnValidator(coercedInput as never);
              return ValidationOutcome.ok<T>(coercedResult);
            } catch {
              // Fall through to report initial error
            }
          }
        }
        return ValidationOutcome.fail<T>(extractIssues(err));
      }
    };
  } else {
    compiled = function validatePassthrough(rawInput: unknown): ValidationResult<T> {
      return ValidationOutcome.ok<T>(rawInput as T);
    };
  }

  if (
    defaultShouldCoerce &&
    ((typeof validator === "object" && validator !== null) || typeof validator === "function")
  ) {
    compiledValidatorCache.set(key, compiled as CompiledValidator<unknown>);
  }

  return compiled;
}

/**
 * Executes validation for any supported schema or parser with lazy coercion fallback.
 */
export function validateData<T>(
  validator: TypeValidator<T> | undefined,
  rawInput: unknown,
): ValidationResult<T> {
  if (!validator) {
    return ValidationOutcome.ok<T>(rawInput as T);
  }
  const runValidator = compileValidator(validator);
  return runValidator(rawInput);
}

/**
 * Validates a route target ("params" | "search" | "state" | "hash") and returns a discriminated
 * [data, error] tuple, invoking `onError` when validation fails.
 */
export function evaluateRouteTarget<T>(
  target: "params" | "search" | "state" | "hash",
  schema: TypeValidator<T, unknown> | undefined,
  rawInput: unknown,
  context:
    | {
        rawParams: Record<string, string | undefined>;
        rawSearch: Record<string, unknown>;
      }
    | (() => {
        rawParams: Record<string, string | undefined>;
        rawSearch: Record<string, unknown>;
      }),
  onError?: (args: {
    error: RouteValidationError;
    rawParams: Record<string, string | undefined>;
    rawSearch: Record<string, unknown>;
  }) => void,
): RouteValidationTuple<T> {
  if (!schema) {
    return [(rawInput ?? EMPTY_RECORD) as T, undefined];
  }
  const fastEntry = getFastValidator(schema);
  if (fastEntry !== undefined) {
    const fastOut = fastEntry.fn(rawInput);
    if (fastOut !== FAST_VALIDATION_FAIL) {
      return [fastOut as T, undefined];
    }
    if (fastEntry.exactFailure) {
      const resolvedContext = typeof context === "function" ? context() : context;
      const snapshotInput =
        target === "params"
          ? resolvedContext.rawParams !== EMPTY_RECORD
            ? resolvedContext.rawParams
            : rawInput
          : target === "search"
            ? resolvedContext.rawSearch !== EMPTY_RECORD
              ? resolvedContext.rawSearch
              : rawInput
            : rawInput;
      const error = new RouteValidationError(
        target,
        () => compileValidator(schema)(snapshotInput).issues ?? [],
        resolvedContext,
      );
      if (onError) {
        onError({
          error,
          rawParams: resolvedContext.rawParams,
          rawSearch: resolvedContext.rawSearch,
        });
      }
      return [undefined, error];
    }
  }
  const res = validateData<T>(schema, rawInput);
  if (res.success) {
    return [res.data, undefined];
  }
  const resolvedContext = typeof context === "function" ? context() : context;
  const error = new RouteValidationError(target, res.issues ?? [], resolvedContext);
  if (onError) {
    onError({
      error,
      rawParams: resolvedContext.rawParams,
      rawSearch: resolvedContext.rawSearch,
    });
  }
  return [undefined, error];
}

/**
 * Pre-classifies a validator into a sync-first, async-capable execution closure for API middleware.
 * Synchronous schemas return `ValidationResult<T>` directly without allocating a Promise or
 * triggering a microtask tick. Asynchronous Standard Schema v1 or async function validators
 * resolve cleanly via Promise.
 */
export function compileAsyncValidator<T>(
  validator: TypeValidator<T>,
  defaultShouldCoerce: boolean = true,
): CompiledAsyncValidator<T> {
  const key = validator as unknown as object;
  const cached = defaultShouldCoerce ? compiledAsyncValidatorCache.get(key) : undefined;
  if (cached) {
    return cached as CompiledAsyncValidator<T>;
  }

  let compiled: CompiledAsyncValidator<T>;

  if (isStandardSchema(validator)) {
    const standardValidate = validator["~standard"].validate;
    compiled = function validateStandardSchemaAsync(
      rawInput: unknown,
      shouldCoerce: boolean = defaultShouldCoerce,
    ): ValidationResult<T> | Promise<ValidationResult<T>> {
      const direct = standardValidate(rawInput);
      if (direct instanceof Promise) {
        return direct.then(async (resolvedDirect) => {
          if (!resolvedDirect.issues) {
            return ValidationOutcome.ok<T>(resolvedDirect.value as T);
          }
          if (shouldCoerce && typeof rawInput === "object" && rawInput !== null) {
            const coercedInput = coerceRecordIfChanged(rawInput as Record<string, unknown>);
            if (coercedInput !== null) {
              const coercedResult = await standardValidate(coercedInput);
              if (!coercedResult.issues) {
                return ValidationOutcome.ok<T>(coercedResult.value as T);
              }
            }
          }
          return ValidationOutcome.fail<T>(formatStandardIssues(resolvedDirect.issues));
        });
      }
      if (!direct.issues) {
        return ValidationOutcome.ok<T>(direct.value as T);
      }
      if (shouldCoerce && typeof rawInput === "object" && rawInput !== null) {
        const coercedInput = coerceRecordIfChanged(rawInput as Record<string, unknown>);
        if (coercedInput !== null) {
          const coercedResult = standardValidate(coercedInput);
          if (coercedResult instanceof Promise) {
            return coercedResult.then((resolvedCoerced) => {
              if (!resolvedCoerced.issues) {
                return ValidationOutcome.ok<T>(resolvedCoerced.value as T);
              }
              return ValidationOutcome.fail<T>(formatStandardIssues(direct.issues!));
            });
          }
          if (!coercedResult.issues) {
            return ValidationOutcome.ok<T>(coercedResult.value as T);
          }
        }
      }
      return ValidationOutcome.fail<T>(formatStandardIssues(direct.issues));
    };
  } else if (isZodSchema(validator)) {
    const syncCompiled = compileValidator(validator, defaultShouldCoerce);
    compiled = syncCompiled;
  } else if (typeof validator === "function") {
    const fnValidator = validator as FunctionValidator<T>;
    compiled = function validateFunctionParserAsync(
      rawInput: unknown,
      shouldCoerce: boolean = defaultShouldCoerce,
    ): ValidationResult<T> | Promise<ValidationResult<T>> {
      try {
        const result = fnValidator(rawInput as never);
        if (result instanceof Promise) {
          return result.then(
            (val) => ValidationOutcome.ok<T>(val),
            async (err: unknown) => {
              if (shouldCoerce && typeof rawInput === "object" && rawInput !== null) {
                const coercedInput = coerceRecordIfChanged(rawInput as Record<string, unknown>);
                if (coercedInput !== null) {
                  try {
                    const coercedResult = await fnValidator(coercedInput as never);
                    return ValidationOutcome.ok<T>(coercedResult);
                  } catch {
                    // Fall through to report initial error
                  }
                }
              }
              return ValidationOutcome.fail<T>(extractIssues(err));
            },
          );
        }
        return ValidationOutcome.ok<T>(result);
      } catch (err) {
        if (shouldCoerce && typeof rawInput === "object" && rawInput !== null) {
          const coercedInput = coerceRecordIfChanged(rawInput as Record<string, unknown>);
          if (coercedInput !== null) {
            try {
              const coercedResult = fnValidator(coercedInput as never);
              if (coercedResult instanceof Promise) {
                return coercedResult.then(
                  (val) => ValidationOutcome.ok<T>(val),
                  () => ValidationOutcome.fail<T>(extractIssues(err)),
                );
              }
              return ValidationOutcome.ok<T>(coercedResult);
            } catch {
              // Fall through to report initial error
            }
          }
        }
        return ValidationOutcome.fail<T>(extractIssues(err));
      }
    };
  } else {
    compiled = function validatePassthroughAsync(rawInput: unknown): ValidationResult<T> {
      return ValidationOutcome.ok<T>(rawInput as T);
    };
  }

  if (
    defaultShouldCoerce &&
    ((typeof validator === "object" && validator !== null) || typeof validator === "function")
  ) {
    compiledAsyncValidatorCache.set(key, compiled as CompiledAsyncValidator<unknown>);
  }

  return compiled;
}

/**
 * Executes sync-first, async-capable validation for API middleware targets.
 */
export function validateDataAsync<T>(
  validator: TypeValidator<T> | undefined,
  rawInput: unknown,
): ValidationResult<T> | Promise<ValidationResult<T>> {
  if (!validator) {
    return ValidationOutcome.ok<T>(rawInput as T);
  }
  const runValidator = compileAsyncValidator(validator);
  return runValidator(rawInput);
}
