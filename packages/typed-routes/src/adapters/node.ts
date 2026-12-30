/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { EMPTY_RECORD, isForbiddenKey, parseFastQueryString } from "~/schema/coercion";
import {
  DEFAULT_MAX_BODY_SIZE,
  parseRequestHeaders,
} from "~/middleware/request-parsers";
import {
  createFetchHandler,
  type FetchHandlerOptions,
} from "~/middleware/middleware";
import type { MiddlewareRouteEntry } from "~/types/route-definition";
import type { RuntimeAdapter } from "./types";

export interface NodeIncomingMessageLike {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  destroy?(): unknown;
}

export interface NodeServerResponseLike {
  statusCode: number;
  setHeader(name: string, value: string | readonly string[]): unknown;
  end(chunk?: unknown): unknown;
}

type NodeQueryParser = (str: string) => Record<string, unknown>;
type NodeStreamJsonReader = (stream: unknown) => Promise<unknown>;
type NodeStreamTextReader = (stream: unknown) => Promise<string>;

interface NodeProcessWithBuiltin {
  getBuiltinModule?: (id: string) => unknown;
}

function resolveNodeBuiltins(): {
  parseNodeQuery: NodeQueryParser | undefined;
  streamJson: NodeStreamJsonReader | undefined;
  streamText: NodeStreamTextReader | undefined;
} {
  const proc = (globalThis as { process?: NodeProcessWithBuiltin }).process;
  if (typeof proc?.getBuiltinModule !== "function") {
    return {
      parseNodeQuery: undefined,
      streamJson: undefined,
      streamText: undefined,
    };
  }

  const qs = proc.getBuiltinModule("node:querystring") as
    | { parse?: NodeQueryParser }
    | undefined;
  const consumers = proc.getBuiltinModule("node:stream/consumers") as
    | { json?: NodeStreamJsonReader; text?: NodeStreamTextReader }
    | undefined;

  return {
    parseNodeQuery: typeof qs?.parse === "function" ? qs.parse : undefined,
    streamJson: typeof consumers?.json === "function" ? consumers.json : undefined,
    streamText: typeof consumers?.text === "function" ? consumers.text : undefined,
  };
}

export function presetNode(): RuntimeAdapter {
  const { parseNodeQuery, streamJson, streamText } = resolveNodeBuiltins();

  return {
    name: "node",
    parseQuery(searchStr: string): Record<string, unknown> {
      if (!parseNodeQuery) {
        return parseFastQueryString(searchStr);
      }
      if (!searchStr) {
        return EMPTY_RECORD;
      }
      const start = searchStr.charCodeAt(0) === 63 ? 1 : 0;
      if (start >= searchStr.length) {
        return EMPTY_RECORD;
      }
      const clean = start === 0 ? searchStr : searchStr.slice(1);

      const parsed = parseNodeQuery(clean);
      if ("__proto__" in parsed || "constructor" in parsed || "prototype" in parsed) {
        const safe: Record<string, unknown> = {};
        for (const k in parsed) {
          if (!isForbiddenKey(k)) {
            safe[k] = parsed[k];
          }
        }
        return safe;
      }
      return parsed as Record<string, unknown>;
    },
    readJson(request: Request): Promise<unknown> {
      if (!request.body) {
        return Promise.resolve(undefined);
      }
      if (streamJson) {
        return streamJson(request.body);
      }
      return request.json();
    },
    readText(request: Request): Promise<string> {
      if (!request.body) {
        return Promise.resolve("");
      }
      if (streamText) {
        return streamText(request.body);
      }
      return request.text();
    },
    parseHeaders: parseRequestHeaders,
  };
}

export const nodeAdapter: RuntimeAdapter = /* @__PURE__ */ presetNode();

const PAYLOAD_TOO_LARGE = Symbol("payloadTooLarge");

function readNodeRequestBody(
  req: NodeIncomingMessageLike,
  maxBodySize: number,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    if (typeof req.on !== "function") {
      resolve(new Uint8Array(0));
      return;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    let exceeded = false;
    req.on("data", (chunk: unknown) => {
      if (exceeded) {
        return;
      }
      const bytes =
        chunk instanceof Uint8Array
          ? chunk
          : typeof chunk === "string"
            ? new TextEncoder().encode(chunk)
            : null;
      if (bytes !== null) {
        if (total + bytes.byteLength > maxBodySize) {
          exceeded = true;
          chunks.length = 0;
          req.destroy?.();
          reject(PAYLOAD_TOO_LARGE);
          return;
        }
        chunks.push(bytes);
        total += bytes.byteLength;
      }
    });
    req.on("end", () => {
      if (exceeded) {
        return;
      }
      if (chunks.length === 0) {
        resolve(new Uint8Array(0));
        return;
      }
      const merged = new Uint8Array(new ArrayBuffer(total));
      let offset = 0;
      for (let i = 0; i < chunks.length; i++) {
        merged.set(chunks[i], offset);
        offset += chunks[i].byteLength;
      }
      resolve(merged);
    });
    req.on("error", (err: unknown) => {
      if (!exceeded) {
        reject(err);
      }
    });
  });
}

function buildHeadersFromNode(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers();
  for (const key in raw) {
    const val = raw[key];
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        headers.append(key, val[i]);
      }
    } else {
      headers.set(key, val);
    }
  }
  return headers;
}

function writeWebResponseToNode(
  webRes: Response,
  method: string,
  nodeRes: NodeServerResponseLike,
): void {
  nodeRes.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    nodeRes.setHeader(key, value);
  });
  if (method === "HEAD" || webRes.body === null) {
    nodeRes.end();
    return;
  }
  void webRes.arrayBuffer().then(
    (buf) => {
      nodeRes.end(new Uint8Array(buf));
    },
    () => {
      nodeRes.statusCode = 500;
      nodeRes.end("Internal Server Error");
    },
  );
}

/**
 * Creates a Node.js `http.createServer` request listener backed by the compiled sync-first router.
 */
export function createNodeHandler(
  routes: readonly MiddlewareRouteEntry[],
  options: FetchHandlerOptions = {},
): (req: NodeIncomingMessageLike, res: NodeServerResponseLike) => void {
  const adapter =
    typeof options.adapter === "object" && options.adapter !== null
      ? options.adapter
      : nodeAdapter;
  const maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;
  const fetchHandler = createFetchHandler(routes, { ...options, adapter });

  return function typedRoutesNodeHandler(
    req: NodeIncomingMessageLike,
    res: NodeServerResponseLike,
  ): void {
    const method = req.method ?? "GET";
    const rawHost = req.headers.host;
    const host = typeof rawHost === "string" && rawHost.length > 0 ? rawHost : "localhost";
    const url = `http://${host}${req.url ?? "/"}`;
    const headers = buildHeadersFromNode(req.headers);

    const dispatch = (body: Uint8Array<ArrayBuffer> | undefined): void => {
      const init: RequestInit = body !== undefined ? { method, headers, body } : { method, headers };
      const webReq = new Request(url, init);
      const outcome = fetchHandler(webReq);
      if (outcome instanceof Response) {
        writeWebResponseToNode(outcome, method, res);
        return;
      }
      void outcome.then(
        (resolved) => writeWebResponseToNode(resolved, method, res),
        () => {
          res.statusCode = 500;
          res.end("Internal Server Error");
        },
      );
    };

    if (method === "GET" || method === "HEAD") {
      dispatch(undefined);
      return;
    }

    const rawContentLength = req.headers["content-length"];
    if (rawContentLength !== undefined) {
      const clStr = Array.isArray(rawContentLength) ? rawContentLength[0] : rawContentLength;
      if (clStr !== undefined && clStr.length > 0 && Number(clStr) > maxBodySize) {
        res.statusCode = 413;
        res.end("Payload Too Large");
        return;
      }
    }

    void readNodeRequestBody(req, maxBodySize).then(
      (bytes) => dispatch(bytes.byteLength > 0 ? bytes : undefined),
      (err: unknown) => {
        if (err === PAYLOAD_TOO_LARGE) {
          res.statusCode = 413;
          res.end("Payload Too Large");
          return;
        }
        res.statusCode = 400;
        res.end("Failed to read request body");
      },
    );
  };
}
