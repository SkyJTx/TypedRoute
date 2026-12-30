/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import {
  EMPTY_RECORD,
  isForbiddenKey,
  parseFastQueryString,
  safeDecodeComponent,
} from "~/schema/coercion";
import { ValidationOutcome } from "~/schema/validator-adapter";
import type { ValidationResult } from "~/types/type-validator";
import type { RuntimeAdapter } from "~/adapters/types";

export const DEFAULT_MAX_BODY_SIZE = 1_048_576; // 1 MiB
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const EMPTY_BYTES = new Uint8Array(0);
const BODY_TOO_LARGE_ERROR = Symbol("BODY_TOO_LARGE");

export const BODY_PARSE_TOO_LARGE: unique symbol = Symbol("typed-routes.bodyTooLarge");
export const BODY_PARSE_INVALID_JSON: unique symbol = Symbol("typed-routes.bodyInvalidJson");
export const BODY_PARSE_STREAM_ERROR: unique symbol = Symbol("typed-routes.bodyStreamError");

function bodySizeLimitFailure(maxBodySize: number): ValidationResult<unknown> {
  return ValidationOutcome.fail<unknown>([
    { message: `Request body exceeds maximum allowed size of ${maxBodySize} bytes` },
  ]);
}

async function readBoundedStreamBytes(
  body: ReadableStream<Uint8Array>,
  maxBodySize: number,
): Promise<Uint8Array | null> {
  const reader = body.getReader();
  let firstChunk: Uint8Array | null = null;
  let chunks: Uint8Array[] | null = null;
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBodySize) {
          await reader.cancel().catch(() => {});
          return null;
        }
        if (firstChunk === null) {
          firstChunk = value;
        } else {
          if (chunks === null) {
            chunks = [firstChunk];
          }
          chunks.push(value);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (firstChunk === null) return EMPTY_BYTES;
  if (chunks === null) return firstChunk;
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return merged;
}

/**
 * Reads and parses a JSON request body directly while enforcing `maxBodySize` on streamed chunks.
 * Returns one of `BODY_PARSE_TOO_LARGE`, `BODY_PARSE_INVALID_JSON`, or `BODY_PARSE_STREAM_ERROR`
 * on failure so hot-path dispatchers avoid intermediate outcome wrapper allocations.
 */
export async function readBoundedJsonDirect(
  request: Request,
  maxBodySize: number,
): Promise<unknown> {
  const body = request.body;
  if (body == null) {
    return undefined;
  }
  if (!Number.isFinite(maxBodySize)) {
    try {
      return await request.json();
    } catch {
      return BODY_PARSE_INVALID_JSON;
    }
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readBoundedStreamBytes(body, maxBodySize);
  } catch {
    return BODY_PARSE_STREAM_ERROR;
  }
  if (bytes === null) {
    return BODY_PARSE_TOO_LARGE;
  }
  if (bytes.byteLength === 0) {
    return undefined;
  }
  try {
    return JSON.parse(TEXT_DECODER.decode(bytes));
  } catch {
    return BODY_PARSE_INVALID_JSON;
  }
}

function createBoundedStream(
  body: ReadableStream<Uint8Array>,
  maxBodySize: number,
): ReadableStream<Uint8Array> {
  let totalBytes = 0;
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBodySize) {
          await reader.cancel().catch(() => {});
          controller.error(BODY_TOO_LARGE_ERROR);
          return;
        }
        controller.enqueue(value);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

async function readBoundedText(
  request: Request,
  adapter: RuntimeAdapter | undefined,
  maxBodySize: number,
  useAdapterText: boolean,
): Promise<{ ok: true; text: string } | { ok: false; failure: ValidationResult<unknown> }> {
  if (request.body != null && Number.isFinite(maxBodySize)) {
    const bytes = await readBoundedStreamBytes(request.body, maxBodySize);
    if (bytes === null) {
      return { ok: false, failure: bodySizeLimitFailure(maxBodySize) };
    }
    return { ok: true, text: bytes.byteLength === 0 ? "" : TEXT_DECODER.decode(bytes) };
  }
  const rawText =
    useAdapterText && adapter?.readText ? await adapter.readText(request) : await request.text();
  if (rawText.length > 0 && TEXT_ENCODER.encode(rawText).byteLength > maxBodySize) {
    return { ok: false, failure: bodySizeLimitFailure(maxBodySize) };
  }
  return { ok: true, text: rawText };
}

/**
 * Extracts HTTP request headers into a normalized lowercase key-value record.
 */
export function parseRequestHeaders(
  headers: Headers,
  adapter?: RuntimeAdapter,
): Record<string, string | undefined> {
  if (adapter?.parseHeaders) {
    return adapter.parseHeaders(headers);
  }
  const out = Object.create(null) as Record<string, string | undefined>;
  headers.forEach((value, key) => {
    const normalizedKey = key.toLowerCase();
    if (!isForbiddenKey(normalizedKey)) {
      out[normalizedKey] = value;
    }
  });
  return out;
}

/**
 * Fast single-pass ASCII cookie header parser.
 * Avoids RegExp and split() array allocations while guarding against prototype pollution.
 */
export function parseRequestCookies(
  cookieHeader: string | null,
): Record<string, string | undefined> {
  if (!cookieHeader) {
    return EMPTY_RECORD as Record<string, string | undefined>;
  }
  const len = cookieHeader.length;
  if (len === 0) {
    return EMPTY_RECORD as Record<string, string | undefined>;
  }

  const out = Object.create(null) as Record<string, string | undefined>;
  let i = 0;

  while (i < len) {
    while (i < len && (cookieHeader.charCodeAt(i) === 32 || cookieHeader.charCodeAt(i) === 9)) {
      i++;
    }
    if (i >= len) {
      break;
    }

    let semiIdx = cookieHeader.indexOf(";", i);
    if (semiIdx === -1) {
      semiIdx = len;
    }

    const eqIdx = cookieHeader.indexOf("=", i);
    if (eqIdx !== -1 && eqIdx < semiIdx) {
      let keyEnd = eqIdx;
      while (
        keyEnd > i &&
        (cookieHeader.charCodeAt(keyEnd - 1) === 32 || cookieHeader.charCodeAt(keyEnd - 1) === 9)
      ) {
        keyEnd--;
      }
      const rawKey = cookieHeader.slice(i, keyEnd);
      const decodedKey = safeDecodeComponent(rawKey);
      if (decodedKey.length > 0 && !isForbiddenKey(decodedKey)) {
        let valStart = eqIdx + 1;
        let valEnd = semiIdx;
        while (
          valStart < valEnd &&
          (cookieHeader.charCodeAt(valStart) === 32 || cookieHeader.charCodeAt(valStart) === 9)
        ) {
          valStart++;
        }
        while (
          valEnd > valStart &&
          (cookieHeader.charCodeAt(valEnd - 1) === 32 ||
            cookieHeader.charCodeAt(valEnd - 1) === 9)
        ) {
          valEnd--;
        }
        if (
          valEnd - valStart >= 2 &&
          cookieHeader.charCodeAt(valStart) === 34 &&
          cookieHeader.charCodeAt(valEnd - 1) === 34
        ) {
          valStart++;
          valEnd--;
        }
        out[decodedKey] = safeDecodeComponent(cookieHeader.slice(valStart, valEnd));
      }
    }

    i = semiIdx + 1;
  }

  return out;
}

export interface ParsedBodyWithMeta {
  readonly result: ValidationResult<unknown>;
  readonly allowBodyCoercion: boolean;
}

function parseContentLength(header: string | null): number {
  if (header === null || header.length === 0) {
    return -1;
  }
  const trimmed = header.trim();
  if (trimmed.length === 0) {
    return -1;
  }
  const num = Number(trimmed);
  if (Number.isNaN(num) || num < 0) {
    return -1;
  }
  return num;
}

function classifyContentType(raw: string | null): {
  kind: "json" | "urlencoded" | "multipart" | "text" | "binary";
  allowCoercion: boolean;
} {
  if (raw === null || raw.length === 0) {
    return { kind: "json", allowCoercion: false };
  }
  if (raw === "application/json" || raw.startsWith("application/json;")) {
    return { kind: "json", allowCoercion: false };
  }
  if (
    raw === "application/x-www-form-urlencoded" ||
    raw.startsWith("application/x-www-form-urlencoded;")
  ) {
    return { kind: "urlencoded", allowCoercion: true };
  }
  if (raw.startsWith("multipart/form-data")) {
    return { kind: "multipart", allowCoercion: true };
  }
  if (raw.startsWith("text/")) {
    return { kind: "text", allowCoercion: false };
  }
  const lower = raw.toLowerCase();
  if (lower.includes("application/json") || lower.includes("+json")) {
    return { kind: "json", allowCoercion: false };
  }
  if (lower.includes("application/x-www-form-urlencoded")) {
    return { kind: "urlencoded", allowCoercion: true };
  }
  if (lower.includes("multipart/form-data")) {
    return { kind: "multipart", allowCoercion: true };
  }
  if (lower.startsWith("text/")) {
    return { kind: "text", allowCoercion: false };
  }
  return { kind: "binary", allowCoercion: false };
}

/**
 * Decodes a `Request` payload according to its `Content-Type` header and reports whether
 * body coercion is allowed (form-encoded and multipart bodies only), avoiding redundant header lookups.
 */
export async function parseRequestBodyWithMeta(
  request: Request,
  adapter?: RuntimeAdapter,
  maxBodySize: number = DEFAULT_MAX_BODY_SIZE,
): Promise<ParsedBodyWithMeta> {
  const parsedContentLength = parseContentLength(request.headers.get("content-length"));
  if (parsedContentLength > maxBodySize) {
    return { result: bodySizeLimitFailure(maxBodySize), allowBodyCoercion: false };
  }
  const ct = classifyContentType(request.headers.get("content-type"));
  const hasSafeContentLength =
    parsedContentLength >= 0 && request.headers.get("transfer-encoding") === null;

  try {
    if (ct.kind === "json") {
      if (hasSafeContentLength) {
        if (parsedContentLength === 0) {
          return { result: ValidationOutcome.ok<unknown>(undefined), allowBodyCoercion: false };
        }
        try {
          const data = adapter?.readJson ? await adapter.readJson(request) : await request.json();
          return { result: ValidationOutcome.ok<unknown>(data), allowBodyCoercion: false };
        } catch {
          return {
            result: ValidationOutcome.fail<unknown>([
              { message: "Invalid JSON payload in request body" },
            ]),
            allowBodyCoercion: false,
          };
        }
      }
      if (adapter?.readJson && (request.body == null || !Number.isFinite(maxBodySize))) {
        try {
          const data = await adapter.readJson(request);
          return { result: ValidationOutcome.ok<unknown>(data), allowBodyCoercion: false };
        } catch {
          return {
            result: ValidationOutcome.fail<unknown>([
              { message: "Invalid JSON payload in request body" },
            ]),
            allowBodyCoercion: false,
          };
        }
      }
      const textRes = await readBoundedText(request, adapter, maxBodySize, true);
      if (!textRes.ok) {
        return { result: textRes.failure, allowBodyCoercion: false };
      }
      if (textRes.text.length === 0) {
        return { result: ValidationOutcome.ok<unknown>(undefined), allowBodyCoercion: false };
      }
      try {
        return {
          result: ValidationOutcome.ok<unknown>(JSON.parse(textRes.text)),
          allowBodyCoercion: false,
        };
      } catch {
        return {
          result: ValidationOutcome.fail<unknown>([
            { message: "Invalid JSON payload in request body" },
          ]),
          allowBodyCoercion: false,
        };
      }
    }

    if (ct.kind === "urlencoded") {
      let rawText: string;
      if (hasSafeContentLength) {
        rawText =
          parsedContentLength === 0
            ? ""
            : adapter?.readText
              ? await adapter.readText(request)
              : await request.text();
      } else {
        const textRes = await readBoundedText(request, adapter, maxBodySize, true);
        if (!textRes.ok) {
          return { result: textRes.failure, allowBodyCoercion: true };
        }
        rawText = textRes.text;
      }
      const parsed =
        rawText.length > 0
          ? adapter
            ? adapter.parseQuery(rawText)
            : parseFastQueryString(rawText)
          : EMPTY_RECORD;
      return { result: ValidationOutcome.ok<unknown>(parsed), allowBodyCoercion: true };
    }

    if (ct.kind === "multipart") {
      const formData =
        request.body != null && Number.isFinite(maxBodySize) && !hasSafeContentLength
          ? await new Response(createBoundedStream(request.body, maxBodySize), {
              headers: request.headers,
            }).formData()
          : await request.formData();
      const out = Object.create(null) as Record<string, unknown>;
      formData.forEach((value, key) => {
        if (isForbiddenKey(key)) return;
        if (key in out) {
          const existing = out[key];
          if (Array.isArray(existing)) {
            existing.push(value);
          } else {
            out[key] = [existing, value];
          }
        } else {
          out[key] = value;
        }
      });
      return { result: ValidationOutcome.ok<unknown>(out), allowBodyCoercion: true };
    }

    if (ct.kind === "text") {
      if (hasSafeContentLength) {
        const rawText = parsedContentLength === 0 ? "" : await request.text();
        return { result: ValidationOutcome.ok<unknown>(rawText), allowBodyCoercion: false };
      }
      const textRes = await readBoundedText(request, adapter, maxBodySize, false);
      if (!textRes.ok) {
        return { result: textRes.failure, allowBodyCoercion: false };
      }
      return { result: ValidationOutcome.ok<unknown>(textRes.text), allowBodyCoercion: false };
    }

    if (request.body != null && Number.isFinite(maxBodySize) && !hasSafeContentLength) {
      const bytes = await readBoundedStreamBytes(request.body, maxBodySize);
      if (bytes === null) {
        return { result: bodySizeLimitFailure(maxBodySize), allowBodyCoercion: false };
      }
      return {
        result: ValidationOutcome.ok<unknown>(
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        ),
        allowBodyCoercion: false,
      };
    }

    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > maxBodySize) {
      return { result: bodySizeLimitFailure(maxBodySize), allowBodyCoercion: false };
    }
    return { result: ValidationOutcome.ok<unknown>(buffer), allowBodyCoercion: false };
  } catch (err) {
    if (err === BODY_TOO_LARGE_ERROR) {
      return { result: bodySizeLimitFailure(maxBodySize), allowBodyCoercion: ct.allowCoercion };
    }
    return {
      result: ValidationOutcome.fail<unknown>([
        { message: "Failed to read request body stream" },
      ]),
      allowBodyCoercion: ct.allowCoercion,
    };
  }
}

/**
 * Decodes a `Request` payload according to its `Content-Type` header:
 * - `application/json` or `*+json`: parsed JSON (malformed JSON returns a clean validation failure)
 * - `application/x-www-form-urlencoded`: parsed query record with primitive coercion
 * - `multipart/form-data`: plain object of form fields and `File` entries
 * - `text/*`: raw string
 * - fallback: `ArrayBuffer`
 */
export async function parseRequestBody(
  request: Request,
  adapter?: RuntimeAdapter,
  maxBodySize: number = DEFAULT_MAX_BODY_SIZE,
): Promise<ValidationResult<unknown>> {
  return (await parseRequestBodyWithMeta(request, adapter, maxBodySize)).result;
}
