/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Shared frozen empty record singleton used for zero-allocation read-only fallbacks.
 */
export const EMPTY_RECORD: Readonly<Record<string, never>> = /* @__PURE__ */ Object.freeze({});

/**
 * Detects whether a string represents a boolean literal ("true" or "false").
 */
function isBooleanString(value: string): boolean {
  return value === "true" || value === "false";
}

/**
 * Parses a string into a finite number in a single pass, returning `NaN` for empty,
 * whitespace-only, non-numeric, or non-finite values without allocating trimmed substrings.
 */
function tryParseFiniteNumber(value: string): number {
  const len = value.length;
  if (len === 0) {
    return Number.NaN;
  }
  const first = value.charCodeAt(0);
  if (first === 32 || first === 9) {
    let i = 1;
    while (i < len) {
      const code = value.charCodeAt(i);
      if (code !== 32 && code !== 9) {
        break;
      }
      i++;
    }
    if (i === len) {
      return Number.NaN;
    }
  }
  const num = +value;
  return Number.isFinite(num) ? num : Number.NaN;
}

/**
 * Coerces a single string token or array of tokens into its primitive equivalent when applicable.
 */
export function coercePrimitive(value: unknown): unknown {
  if (typeof value === "string") {
    if (isBooleanString(value)) {
      return value === "true";
    }
    const num = tryParseFiniteNumber(value);
    if (!Number.isNaN(num)) {
      return num;
    }
    return value;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    const out: unknown[] = [];
    for (let i = 0; i < len; i++) {
      out.push(coercePrimitive(value[i]));
    }
    return out;
  }
  return value;
}

/**
 * Coerces string values in a shallow record to primitives without intermediate Object.entries allocations.
 */
export function coerceRecord(record: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key in record) {
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      !Object.prototype.hasOwnProperty.call(record, key)
    ) {
      continue;
    }
    result[key] = coercePrimitive(record[key]);
  }
  return result;
}

/**
 * Coerces string values in a shallow record to primitives, returning `null` if no value changed
 * so callers can skip redundant re-validation passes on uncoercible inputs.
 */
export function coerceRecordIfChanged(
  record: Record<string, unknown>,
): Record<string, unknown> | null {
  let result: Record<string, unknown> | null = null;
  for (const key in record) {
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      !Object.prototype.hasOwnProperty.call(record, key)
    ) {
      continue;
    }
    const raw = record[key];
    const coerced = coercePrimitive(raw);
    if (result !== null) {
      result[key] = coerced;
    } else if (!Object.is(coerced, raw)) {
      result = {};
      for (const prevKey in record) {
        if (prevKey === key) {
          break;
        }
        if (
          prevKey === "__proto__" ||
          prevKey === "constructor" ||
          prevKey === "prototype" ||
          !Object.prototype.hasOwnProperty.call(record, prevKey)
        ) {
          continue;
        }
        result[prevKey] = record[prevKey];
      }
      result[key] = coerced;
    }
  }
  return result;
}

/**
 * Returns true if the key can mutate or shadow Object.prototype members.
 */
export function isForbiddenKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

/**
 * Safely decodes a URI component without throwing URIError on malformed percent sequences.
 */
export function safeDecodeComponent(str: string): string {
  if (str.indexOf("%") === -1) return str;
  try { return decodeURIComponent(str); } catch { return str; }
}

/**
 * Appends a decoded query parameter into the target record, promoting duplicate keys into arrays.
 */
function appendParam(result: Record<string, unknown>, key: string, value: string): void {
  if (isForbiddenKey(key)) {
    return;
  }
  const existing = result[key];
  if (existing !== undefined && Object.prototype.hasOwnProperty.call(result, key)) {
    if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[key] = [existing, value];
    }
  } else {
    result[key] = value;
  }
}

/**
 * Fast ASCII search query string parser that avoids native URLSearchParams host allocations.
 */
export function parseFastQueryString(searchStr: string): Record<string, unknown> {
  if (!searchStr) {
    return EMPTY_RECORD as Record<string, unknown>;
  }
  const startOffset = searchStr.charCodeAt(0) === 63 ? 1 : 0;
  const len = searchStr.length;
  if (startOffset >= len) {
    return EMPTY_RECORD as Record<string, unknown>;
  }

  const result = Object.create(null) as Record<string, string | string[]>;
  const needsDecode =
    searchStr.indexOf("%", startOffset) !== -1 || searchStr.indexOf("+", startOffset) !== -1;
  let start = startOffset;

  if (!needsDecode) {
    while (start < len) {
      let ampIdx = searchStr.indexOf("&", start);
      if (ampIdx === -1) {
        ampIdx = len;
      }

      const eqIdx = searchStr.indexOf("=", start);
      if (eqIdx === -1 || eqIdx > ampIdx) {
        if (ampIdx > start) {
          appendParam(result, searchStr.slice(start, ampIdx), "");
        }
      } else if (eqIdx > start) {
        appendParam(result, searchStr.slice(start, eqIdx), searchStr.slice(eqIdx + 1, ampIdx));
      }

      start = ampIdx + 1;
    }
    return result;
  }

  while (start < len) {
    let ampIdx = searchStr.indexOf("&", start);
    if (ampIdx === -1) {
      ampIdx = len;
    }

    const eqIdx = searchStr.indexOf("=", start);
    if (eqIdx === -1 || eqIdx > ampIdx) {
      if (ampIdx > start) {
        const rawKey = searchStr.slice(start, ampIdx);
        const key = safeDecodeComponent(rawKey);
        appendParam(result, key, "");
      }
    } else if (eqIdx > start) {
      const rawKey = searchStr.slice(start, eqIdx);
      const rawVal = searchStr.slice(eqIdx + 1, ampIdx);
      const key = safeDecodeComponent(rawKey);
      const val =
        rawVal.indexOf("%") === -1 && rawVal.indexOf("+") === -1
          ? rawVal
          : safeDecodeComponent(rawVal.replace(/\+/g, " "));
      appendParam(result, key, val);
    }

    start = ampIdx + 1;
  }

  return result;
}

/**
 * Parses raw search query strings or URLSearchParams into a structured object,
 * properly aggregating duplicate keys into arrays with zero unnecessary host allocations.
 */
export function normalizeSearchParams(
  input: string | URLSearchParams | Record<string, string | string[] | undefined>,
): Record<string, unknown> {
  if (typeof input === "string") {
    return parseFastQueryString(input);
  }

  if (input instanceof URLSearchParams) {
    const result: Record<string, unknown> = {};
    for (const [key, value] of input.entries()) {
      appendParam(result, key, value);
    }
    return result;
  }

  const result: Record<string, unknown> = {};
  for (const key in input) {
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      !Object.prototype.hasOwnProperty.call(input, key)
    ) {
      continue;
    }
    const value = input[key];
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}