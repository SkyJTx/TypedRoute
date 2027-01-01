# Route Handlers and Middleware

TypedRoute allows you to define type-safe HTTP API handlers in `src/routes/api/` with per-method `body`, `headers`, `cookies`, `search`, and `responses` validation, composable middleware (`defineMiddleware` / `use`), typed response helpers (`json`, `text`, `noContent`, `redirect`), `HttpError` exception handling, and end-to-end RPC type inference.

---

## 1. Defining Typed API Route Handlers (`route.handler`)

`route.handler` supports two overloads:

- **1-Argument Overload (`route.handler(fn)`)**: Zero-allocation identity binding to the route's shared `params`, `search`, `headers`, and `cookies` schemas.
- **2-Argument Overload (`route.handler(config, fn)`)**: Scopes `body`, `headers`, `cookies`, `search`, `use` (middleware), and `responses` schemas to an individual HTTP verb (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, `QUERY`).

```ts
// src/routes/api/users/[id].ts
import * as v from "valibot";
import { defineRoute, HttpError, json, noContent } from "@skyjt/typed-routes-solid";

export const route = defineRoute({
  params: v.object({
    id: v.number(),
  }),
  search: v.object({
    includeMeta: v.optional(v.boolean(), false),
  }),
});

export const GET = route.handler((event) => {
  // event.params.id is inferred as `number`
  // event.search.includeMeta is inferred as `boolean`
  return json({
    id: event.params.id,
    includeMeta: event.search.includeMeta,
  });
});

export const PATCH = route.handler(
  {
    body: v.object({
      name: v.pipe(v.string(), v.nonEmpty()),
      role: v.picklist(["admin", "engineer", "operator"]),
    }),
    headers: v.object({
      "x-api-version": v.optional(v.number(), 1),
    }),
  },
  async (event) => {
    // event.body is `{ name: string; role: "admin" | "engineer" | "operator" }`
    // event.headers["x-api-version"] is `number`
    if (event.params.id === 0) {
      throw HttpError.notFound("User not found", { code: "USER_NOT_FOUND" });
    }
    return json({ id: event.params.id, updated: event.body }, 200);
  },
);

export const DELETE = route.handler(() => {
  return noContent();
});
```

> **Good to know**:
>
> - **Automatic Content-Type Body Decoding & Strict JSON Coercion**: When `body` is configured on `route.handler(config, fn)`, `createMiddleware` automatically decodes `application/json`, `application/x-www-form-urlencoded`, `multipart/form-data`, `text/*`, and binary `ArrayBuffer` payloads up to `maxBodySize` (default `DEFAULT_MAX_BODY_SIZE` = `1_048_576` bytes). JSON payloads preserve strict JSON types (strings are not coerced into numbers/booleans), while `application/x-www-form-urlencoded` and `multipart/form-data` retain string-to-primitive coercion. Malformed JSON or oversized payloads return a clean `400 Bad Request` validation error (`target: "body"`).
> - **Lowercase Header Keys**: Per the WHATWG Fetch `Headers` specification, incoming header names are normalized to lowercase (`"authorization"`, `"x-api-version"`). Always define header schema keys in lowercase.
> - **Sync-First Async Validation**: Both synchronous and asynchronous `StandardSchemaV1` / function validators are supported in `createMiddleware`. Synchronous schemas execute with zero `Promise` or microtask overhead.

---

## 2. Composable API Middleware (`defineMiddleware` & `use`)

Define reusable middlewares with `defineMiddleware` and attach them via `use: [...]` on either `defineRoute({ use })` (runs for all HTTP verbs in the route file) or `route.handler({ use }, fn)` (runs for that specific HTTP verb).

- **Return a plain object** ? Merged into `event.context` with full compile-time TypeScript inference (`MergeMiddlewareContext`).
- **Return a `Response` or throw `HttpError`** ? Short-circuits the pipeline immediately.
- **Return `void` / `undefined`** ? Continues execution without modifying `event.context`.

```ts
import { defineMiddleware, defineRoute, HttpError, json } from "@skyjt/typed-routes-solid";

export const requireAuth = defineMiddleware(async (event) => {
  const auth = event.request.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) {
    throw HttpError.unauthorized("Missing or invalid Bearer token");
  }
  return {
    currentUser: { id: 1, name: "Wriothesley", role: "admin" as const },
  };
});

export const route = defineRoute({});

export const GET = route.handler(
  {
    use: [requireAuth],
  },
  (event) => {
    // event.context.currentUser is strongly typed as `{ id: number; name: string; role: "admin" }`
    return json({ user: event.context.currentUser });
  },
);
```

---

## 3. Typed Response Helpers, `HttpError`, & RPC Type Inference

### Response Helpers & `HttpError`

- `json(data, statusOrInit?)`: Returns `TypedResponse<TData, TStatus>` (`application/json`).
- `text(data, statusOrInit?)`: Returns `TypedResponse<TText, TStatus>` (`text/plain; charset=utf-8`).
- `noContent(init?)`: Returns `TypedResponse<null, 204>`.
- `redirect(url, status?)`: Returns `TypedResponse<null, 301 | 302 | 303 | 307 | 308>`.
- `HttpError`: Throw `HttpError.badRequest()`, `HttpError.unauthorized()`, `HttpError.forbidden()`, `HttpError.notFound()`, `HttpError.conflict()`, `HttpError.unprocessable()`, `HttpError.internal()`, or `new HttpError(status, message, { code, details })`.

### End-to-End Compile-Time RPC Inference

Extract input and output contracts from any handler export with zero runtime bundle overhead:

```ts
import type {
  InferHandlerInput,
  InferHandlerOutput,
  InferHandlerData,
} from "@skyjt/typed-routes-solid";
import type { PATCH as UpdateUserPATCH } from "~/routes/api/users/[id]";

type PatchInput = InferHandlerInput<typeof UpdateUserPATCH>;
// { params: { id: number }; search: { includeMeta: boolean }; body: { name: string; role: ... }; headers: ...; cookies: ... }

type PatchOutput = InferHandlerOutput<typeof UpdateUserPATCH>;
// { status: 200; data: { id: number; updated: ... } }

type PatchData = InferHandlerData<typeof UpdateUserPATCH, 200>;
```

---

## 4. Configuring Server Middleware (`src/middleware.ts`)

Pass the default `routes` export from `"virtual:file-routes"` directly to `createMiddleware`:

```ts
// src/middleware.ts
import routes from "virtual:file-routes";
import { createMiddleware } from "@skyjt/typed-routes-solid";

export const apiMiddleware = createMiddleware(routes, {
  base: "/",
  maxBodySize: 1_048_576,
  onValidationError({ error, rawParams, rawSearch, rawBody, isPage }) {
    if (isPage) {
      return;
    }
    return Response.json(
      {
        success: false,
        error: "Route Validation Error",
        target: error.target,
        issues: error.issues,
        received: { params: rawParams, search: rawSearch, body: rawBody },
      },
      { status: 400 },
    );
  },
  onApiError({ error }) {
    return Response.json(
      {
        success: false,
        error: error.message,
        status: error.status,
        code: error.code,
        details: error.details,
      },
      { status: error.status },
    );
  },
});

export default apiMiddleware;
```

---

## 5. How `isPage` Is Calculated in `createMiddleware`

```mermaid
flowchart TD
    Entry["Route Entry in virtual:file-routes"] --> CheckType{"Route Classification"}
    CheckType -- "page: false (e.g. src/routes/api/users/[id].ts)" --> PureAPI["Pure API Route\n- Indexed per $METHOD\n- isPage = false"]
    CheckType -- "page: true, no HTTP handlers (e.g. src/routes/(main)/users/[id].tsx)" --> PurePage["Schema-Validated UI Page\n- Indexed with validation-only GET slot\n- isPage = true on GET/HEAD\n- Short-circuits to next() after validation"]
    CheckType -- "page: true + HTTP handlers (Hybrid Route)" --> Hybrid["Hybrid Page + API Route\n- GET/HEAD: isPage = true\n- POST/PUT/PATCH/DELETE/QUERY: isPage = false"]
```

$$\text{isPage} = (\text{route.page} === \text{true}) \land (\text{request.method} \in \{\text{"GET"}, \text{"HEAD"}\})$$

| Route Type | `route.page` | Request Method | `isPage` | Default Behavior on Validation Failure |
| :--- | :--- | :--- | :--- | :--- |
| **Pure API Route** (`src/routes/api/...`) | `false` | Any (`GET`, `POST`, `DELETE`, etc.) | `false` | Returns `400 Bad Request` JSON response (or custom `Response` returned by `onValidationError`). |
| **UI Page Route** (`src/routes/(main)/...`) | `true` | `GET` or `HEAD` | `true` | If `onValidationError` returns `void`, sets `event.validationError = error` and calls `next()` so Solid SSR renders the page component with validation error tuples `[undefined, error]`. |
| **Hybrid Route** (`page: true` + `export const POST`) | `true` | `POST`, `PUT`, `PATCH`, `DELETE`, `QUERY` | `false` | Treated as an API mutation (`isPage: false`); returns `400 Bad Request` JSON on invalid input. |

---

## 6. Runtime Adapters & Zero-Allocation Response Envelopes

`createMiddleware` includes a pluggable runtime adapter system designed to take full advantage of native C++ runtime APIs (such as Bun and Node.js primitives) while remaining 100% compliant with standard Web APIs (Deno, Cloudflare Workers).

### Built-in Presets

You can specify an adapter via `options.adapter`:

```ts
import routes from "virtual:file-routes";
import { createMiddleware, presetBun } from "@skyjt/typed-routes";

export const middleware = createMiddleware(routes, {
  // Pass string preset name or preset instance
  adapter: "bun", // or presetBun(), "node", "standard"
});
```

- **`"bun"` (`presetBun()` / `bunAdapter`)**: Utilizes `headers.toJSON()` for fast native header map extraction and native C++ body streams while avoiding JavaScript `ReadableStream` wrapper allocations.
- **`"node"` (`presetNode()` / `nodeAdapter`)**: Utilizes `"node:querystring"` with prototype pollution defense and `"node:stream/consumers"` for streaming body consumption.
- **`"standard"` (`presetStandard()` / `standardAdapter`)**: Universal pure-TypeScript web-standard implementation for Cloudflare Workers, Deno, and standards-compliant runtimes.
- **Automatic Detection (default)**: When omitted, `createMiddleware` checks `globalThis.Bun !== undefined` first, then `process.versions.node`, falling back to `standardAdapter`.

### Native Server Entrypoints & Lean Subpath Import

For standalone servers and minimal startup memory footprint, import from `@skyjt/typed-routes/server`:

- **`createFetchHandler(routes, options)`**: Standalone sync-first Web `fetch` handler with optional `onNotFound` callback (skips `MiddlewareInput` union checks and `RequestContext` lookups).
- **`toBunServeOptions(routes, options)`**: Builds `Bun.serve({ routes, fetch })` options from a single compiled router, registering static and `:param` routes into Bun's Zig route table with clean `fetch` fallback for wildcards, `QUERY`, page routes, trailing slashes, non-root `base`, and OpenAPI endpoints.
- **`createNodeHandler(routes, options)`**: Returns a Node.js `http.createServer` request listener backed by `nodeAdapter` with `maxBodySize` enforcement across `Content-Length` headers and chunked streams (`413 Payload Too Large`).

### Custom Adapters

Implement custom query or body extraction engines using `createRuntimeAdapter`:

```ts
import { createMiddleware, createRuntimeAdapter } from "@skyjt/typed-routes";

const customAdapter = createRuntimeAdapter({
  name: "custom-engine",
  parseQuery: (query) => parseWithCustomEngine(query),
  readJson: (req) => req.json(),
});

export const middleware = createMiddleware(routes, { adapter: customAdapter });
```

### Static Zero-Allocation Response Envelopes, Lazy Events, & JIT Schemas

To eliminate garbage collection pressure on high-throughput JSON routes, `@skyjt/typed-routes` exports pre-allocated, frozen response headers:

- `STATIC_JSON_HEADERS`: Frozen `Headers` with `content-type: application/json; charset=utf-8`.
- `STATIC_JSON_200_INIT`: Frozen `ResponseInit` `{ status: 200, headers: STATIC_JSON_HEADERS }`.

On default and numeric-status calls, `json()` uses native `Response.json()` backed by cached frozen `ResponseInit` envelopes (falling back to `undefined` for non-JSON-serializable values like `undefined`). Combined with the monomorphic lazy `APIRequestEvent` (`search`, `headers`, and `cookies` parsed only when accessed) and optimistic JIT compilation for pure Valibot and Zod v3/v4 schemas (single-pass query parsing/coercion, strict JSON body checks, and closed-object JSON serialization with exact slow-path error fallback), hot routes execute synchronously with minimal allocations.

### Safe Redirects (`redirect`) & Payload Limits (`DEFAULT_MAX_BODY_SIZE`)

- `redirect(url, status?)` rejects executable URI schemes (`javascript:`, `data:`, `vbscript:`) with a `TypeError` and collapses leading protocol-relative slashes (`//attacker.com` -> `/attacker.com`) on relative destinations.
- `options.maxBodySize` defaults to `DEFAULT_MAX_BODY_SIZE` (`1_048_576` bytes / 1 MiB) and terminates oversized `Content-Length` or streaming request bodies before parsing.

---

## 7. OpenAPI 3.1 Specification, Interactive UI & Dynamic Error Reflection

Enable OpenAPI 3.1.0 generation and interactive documentation UI directly in `createMiddleware` via `options.openapi` (loaded lazily via dynamic `import()` so OpenAPI code-splits out of startup until first requested), or standalone via `generateOpenAPISpec` and `createOpenAPIHandler` (`@skyjt/typed-routes/openapi`):

```ts
// src/middleware.ts
import routes from "virtual:file-routes";
import { createMiddleware } from "@skyjt/typed-routes-solid";

export const apiMiddleware = createMiddleware(routes, {
  base: "/",
  openapi: {
    specPath: "/openapi.json",
    docsPath: "/docs",
    ui: "scalar", // "scalar" | "swagger" | "redoc" | "elements" | CustomOpenAPIUIRenderer | false
    info: {
      title: "Fortress Operations API",
      version: "1.0.0",
    },
  },
});
```

- **Zero-Allocation `TYPED_RESPONSE_BODY` Tagging**: `json(data, statusOrInit)` attaches the raw payload reference via the `TYPED_RESPONSE_BODY` symbol on the returned `Response` with zero `Object.defineProperty` or wrapper object overhead. On the middleware hot path, routes without `responses` validators skip attaching the expando entirely while direct helper calls and OpenAPI error probing retain full metadata.
- **Dynamic Error Handler Reflection (`resolveOpenAPIErrorContracts`)**: Both default RFC 9457 error handlers (`defaultOnValidationError`, `defaultOnApiError`) and any custom `onValidationError` / `onApiError` callbacks returning `json(...)` or `problem(...)` are probed once at startup and automatically reflected into `components.schemas` and `400` / `500` operation responses in `/openapi.json`.

---

## 8. End-to-End Type Safety `[data, error]` Request Client (`createClient`)

Use `createClient<typeof routes>()` to call your API routes with full compile-time path, parameter, query, request body, and response type safety. Every request resolves to a `Promise<[data, null] | [null, ProblemDetails]>` tuple:

```ts
import type routes from "virtual:file-routes";
import { createClient } from "@skyjt/typed-routes-solid";

export const apiClient = createClient<typeof routes>();

const [data, error] = await apiClient.get("/api/users/:id", {
  params: { id: 1 },
});

if (error) {
  // Conforms to RFC 9457 ProblemDetails: { type, title, status, detail, instance }
  console.error(error.status, error.title, error.detail);
} else {
  console.log(data.user);
}
```
