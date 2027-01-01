# `createMiddleware`

`createMiddleware` creates a sync-first Fetch middleware function backed by a zero-dependency compiled router that matches incoming HTTP requests against the `virtual:file-routes` manifest, validates `params`, `search`, `headers`, `cookies`, `body`, and `responses` schemas defined via `defineRoute` / `route.handler`, dispatches API handlers, and coordinates SSR validation error handling for UI pages.

```ts
// src/middleware.ts
import routes from "virtual:file-routes";
import { createMiddleware } from "@skyjt/typed-routes-solid";

export const apiMiddleware = createMiddleware(routes, {
  base: "/",
  onValidationError({ error, rawParams, rawSearch, isPage }) {
    if (isPage) {
      return;
    }
    return Response.json(
      {
        error: "Route Validation Error",
        target: error.target,
        issues: error.issues,
        received: { params: rawParams, search: rawSearch },
      },
      { status: 400 },
    );
  },
});

export default apiMiddleware;
```

---

## Reference

### Signature

```ts
function createMiddleware(
  routes: readonly MiddlewareRouteEntry[],
  options?: MiddlewareOptions,
): (eventOrRequest: MiddlewareInput, next: MiddlewareNext) => Response | Promise<Response>;
```

### Parameters

| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `routes` | `readonly MiddlewareRouteEntry[]` | **Required** | The flat route manifest array exported as the default export of `"virtual:file-routes"`. |
| `options` | `MiddlewareOptions` | `{}` | Optional configuration for path stripping, request event resolution, and validation error handling. |
| `options.base` | `string` | `"/"` | Base URL path prefix stripped from incoming request pathnames prior to route matching. |
| `options.maxBodySize` | `number` | `1_048_576` (`DEFAULT_MAX_BODY_SIZE`) | Maximum allowed request body size in bytes across `Content-Length` headers and chunked streams. Exceeding it returns a `body` validation failure without buffering unbounded payloads. |
| `options.adapter` | `RuntimeAdapter \| RuntimeAdapterPreset` | Auto-detected | Runtime adapter for platform-specific query string, body, and header parsing optimizations (`"bun"`, `"node"`, `"standard"`, or custom `RuntimeAdapter`). |
| `options.getEvent` | `() => APIEvent` | Solid `RequestContext` store | Custom supplier for the server request event when `createMiddleware` is invoked with a bare `Request` instead of a framework event object. |
| `options.onValidationError` | `(args: OnValidationErrorArgs) => Response \| Promise<Response \| void> \| void` | `undefined` | Hook invoked when `params`, `search`, `body`, `headers`, `cookies`, or `response` validation fails. Returning a `Response` short-circuits the request chain with that response. |
| `options.onApiError` | `(args: { error: HttpError; request: Request; event: APIEvent }) => Response \| Promise<Response \| void> \| void` | `defaultOnApiError` | Hook invoked when an `HttpError` is thrown inside a middleware or API handler. Defaults to RFC 9457 `application/problem+json`. |
| `options.openapi` | `OpenAPIOptions \| boolean` | `undefined` | When configured, automatically mounts `GET /openapi.json` (configurable via `specPath`) and `GET /docs` (configurable via `docsPath`) with interactive Scalar, Swagger, Redoc, Elements, or custom UI, reflecting `onValidationError` / `onApiError` contracts into the OpenAPI 3.1.0 specification. Loaded lazily via dynamic `import()` so OpenAPI code is excluded from startup until first requested. |

#### `onValidationError` Arguments

| Property | Type | Description |
| :--- | :--- | :--- |
| `error` | `RouteValidationError` | The validation error instance containing `target` (`"params" \| "search" \| "body" \| "headers" \| "cookies" \| "response"`), `issues`, `rawParams`, `rawSearch`, `rawBody`, `rawHeaders`, and `rawCookies`. |
| `rawParams` | `Record<string, string \| undefined>` | Raw uncoerced path parameters extracted from the URL pathname. |
| `rawSearch` | `Record<string, unknown>` | Raw parsed query string parameters extracted from the URL search string. |
| `request` | `Request` | The incoming Fetch `Request` instance. |
| `isPage` | `boolean` | `true` when the matched route is a UI page (`route.page === true`) accessed via `GET` or `HEAD`; `false` for API endpoints or non-`GET`/`HEAD` requests. |

---

### Returns

`createMiddleware` returns a sync-first middleware function `(eventOrRequest: MiddlewareInput, next: MiddlewareNext) => Response | Promise<Response>` — returning `Response` synchronously whenever validation, middleware hooks, and the matched route handler are synchronous (zero `Promise` or microtask overhead):

- **`eventOrRequest`**: Accepts either a standard Fetch `Request` (Hono, Bun, Cloudflare Workers, Node) or a Solid Start `RequestEvent` (`{ request: Request, locals, response }`).
- **`next`**: Fallback callback `() => Response | Promise<Response>`. Always invoked with **zero arguments** (`next()`) for compatibility with `@solidjs/vite-plugin` (`start.middleware`).

> **Good to know**:
>
> - **Zero-dependency two-tier compiled router**: `createMiddleware` compiles the route manifest into per-method static lookup tables, a zero-split dynamic trie with `maxDepth` disambiguation, shared per-ref module caches across `GET`/`HEAD`, and specialized sync-first per-route dispatchers (with dedicated single-target fast paths for params-only, route-search-only, and JSON body-only routes).
> - **Optimistic JIT schema compilation & JSON serialization**: Pure Valibot and Zod v3/v4 schemas are optimistically compiled into single-pass validators, flat scalar query string parsers/coercers, strict JSON body validators, and closed-object JSON response serializers. Any unsupported schema feature, CSP restriction (`new Function` unavailable), or validation failure falls back soundly to the exact original validator for deterministic `RouteValidationError` reporting.
> - **Monomorphic `APIRequestEvent` & lazy parsing**: Standalone/request dispatches construct a monomorphic `APIRequestEvent` with lazy memoized `search`, `headers`, and `cookies` getters (keeping `_searchStr` monomorphic with `LAZY_SEARCH_STR`) so unvalidated handlers skip unused header/cookie/query parsing. `toBunServeOptions` tracks `needsSearch` per entry and passes `LAZY_SEARCH_STR` to avoid eager `req.url` materialization and `?` scanning on routes without search schemas.
> - **Zero-expando hot-path responses**: While dispatching routes with no response validators, `json()`, `text()`, `noContent()`, and `redirect()` skip attaching the `[TYPED_RESPONSE_BODY]` expando (with depth-counted `try`/`finally` unwinding so direct helper calls and OpenAPI error probing retain full metadata).
> - **Zero-allocation URL parsing & open-redirect sanitization**: Incoming requests are scanned with ASCII offsets (`parseFastUrl` / inline fast path). Base prefixes are stripped without `new URL()` host allocations, backslashes are normalized, and consecutive leading slashes (`//attacker.com` -> `/attacker.com`) are collapsed before matching.
> - **Bounded request body ingestion & `Content-Length` fast-path**: When a valid `Content-Length` header is present without `Transfer-Encoding` and within `options.maxBodySize` (default `DEFAULT_MAX_BODY_SIZE` = `1_048_576` bytes), body parsing takes the direct zero-wrapper native adapter `readJson()` / `readText()` fast-path (`bunAdapter`, `nodeAdapter`, and `standardAdapter` return native Promises directly without redundant `async` wrapper frames). On JSON body-only routes, `dispatchBodyOnlyJson` runs as a flattened single `async` function caching `request.headers` once, inlining `APIRequestEvent` construction, and using a bounded-stream reader (`readBoundedJsonDirect`) that avoids intermediate `chunks` array allocation on single-chunk streams and skips outcome wrapper objects while preserving strict chunk-by-chunk `maxBodySize` enforcement and redacted stream exceptions. JSON bodies enforce strict JSON types without coercing strings into numbers/booleans, while form-urlencoded and multipart bodies retain primitive coercion.
> - **How `isPage` is calculated**: Each compiled route entry computes `isPage` deterministically during compilation as:
>   $$\text{isPage} = (\text{route.page} === \text{true}) \land (\text{request.method} \in \{\text{"GET"}, \text{"HEAD"}\})$$
> - **When `isPage` is `true` on validation failure**: If `options.onValidationError` is omitted or returns `void`/`undefined`, `createMiddleware` attaches `event.validationError = error` onto the request event and calls `return next()` so Solid SSR proceeds to render the UI page with validation error tuples (`[undefined, error]`). If `options.onValidationError` returns a `Response` (for example, `Response.redirect(...)`), that response is returned immediately.
> - **When `isPage` is `false` on validation failure**: If `options.onValidationError` returns `void`/`undefined`, `createMiddleware` automatically returns a `400 Bad Request` RFC 9457 Problem Details JSON response (`application/problem+json`).

---

## Related Server Entrypoints & Adapters

### `createFetchHandler(routes, options?: FetchHandlerOptions)`

Standalone sync-first Web `fetch` handler `(request: Request) => Response | Promise<Response>` optimized for Bun, Deno, Cloudflare Workers, and standalone servers. Skips `MiddlewareInput` union checks and `globalThis[RequestContext]` lookups on the hot path, and accepts `options.onNotFound?: (request: Request) => Response | Promise<Response>` (defaults to `404 Not Found`).

### `toBunServeOptions(routes, options?: FetchHandlerOptions)`

Builds native `Bun.serve({ routes, fetch })` options from a single compiled router instance (no duplicate route module evaluation). Static and standard `:param` HTTP routes are promoted directly into Bun's Zig route table while executing each route's compiled JS dispatcher and validators. Wildcards, `QUERY`, page routes, non-root `base` paths, trailing slashes, and OpenAPI endpoints fall through cleanly to `fetch`.

### `createNodeHandler(routes, options?: FetchHandlerOptions)`

Creates a Node.js `http.createServer` request listener `(req, res) => void` backed by the compiled sync-first router and `nodeAdapter`. Enforces `options.maxBodySize` (default `DEFAULT_MAX_BODY_SIZE`) on both `Content-Length` headers and chunked request streams, destroying oversized streams and returning `413 Payload Too Large`.

### Modular Subpath Exports

| Subpath | Contents |
| :--- | :--- |
| `@skyjt/typed-routes/server` | Lean server runtime (`createMiddleware`, `createFetchHandler`, `toBunServeOptions`, `createNodeHandler`, `defineRoute`, response helpers, parsers) without OpenAPI, UI templates, client, or URL builder. |
| `@skyjt/typed-routes/openapi` | Standalone OpenAPI 3.1 generator, JSON Schema converter, and UI renderer. |
| `@skyjt/typed-routes/client` | `createClient` and `normalizeProblemDetails`. |
| `@skyjt/typed-routes/adapters/bun` | `presetBun`, `bunAdapter`, and `toBunServeOptions`. |
| `@skyjt/typed-routes/adapters/node` | `presetNode`, `nodeAdapter`, and `createNodeHandler`. |
| `@skyjt/typed-routes/vite` | Vite plugin for `filesystem-routing`. |

---

## Examples

### Composing with Hono (`app.use`)

```ts
// server/index.ts
import { Hono } from "hono";
import { apiMiddleware } from "~/middleware";

const app = new Hono();

app.use("*", async (c, next) => {
  let fellThrough = false;
  const response = await apiMiddleware(c.req.raw, async () => {
    fellThrough = true;
    await next();
    return c.res;
  });
  if (!fellThrough) {
    return response;
  }
});
```

### Redirecting Invalid UI Page Requests in Middleware

```ts
import routes from "virtual:file-routes";
import { createMiddleware } from "@skyjt/typed-routes-solid";

export default createMiddleware(routes, {
  onValidationError({ error, request, isPage }) {
    if (isPage && error.target === "params") {
      return Response.redirect(new URL("/404", request.url), 302);
    }
  },
});
```

---

## Version History

| Version | Changes |
| :--- | :--- |
| `v0.11.1` | Flattened `dispatchBodyOnlyJson` into a single `async` frame caching `request.headers` once with inlined `APIRequestEvent` construction, added `LAZY_SEARCH_STR` / `needsSearch` in `toBunServeOptions` to skip eager `req.url` extraction on routes without search schemas, kept `APIRequestEvent._searchStr` monomorphic in `dispatchRouteSearchOnly`, skipped `[TYPED_RESPONSE_BODY]` expando writes on routes without response validators (with depth-counted `try`/`finally` unwinding), and added `/* @__PURE__ */` annotations plus a pure IIFE wrapper for `RouteValidationError`. |
| `v0.11.0` | Integrated JIT fast validation (`hasFastValidator`, `coerceRecordIfChanged`) into `validateData` / `evaluateRouteTarget`, refactored `RouteValidationError` to stack-free lazy `.issues`/`.message`/`.stack` computation, and added O(1) mapped route type lookup with strict compile-time required param enforcement. |
| `v0.10.0` | Replaced runtime `radix3` / `createAPIMatcher` dispatch with a zero-dependency two-tier sync-first compiled router (`Response \| Promise<Response>`), added `createFetchHandler`, optimistic JIT schema compilation & closed-object JSON serialization (Valibot & Zod v3/v4), monomorphic lazy `APIRequestEvent`, `Content-Length` body fast-path, `Response.json()` fast-path in `json()`, native `toBunServeOptions` and `createNodeHandler` adapters (with `maxBodySize` stream limits), lazy dynamic `import()` OpenAPI code-splitting, and lean subpath exports (`/server`, `/openapi`, `/client`, `/adapters/bun`, `/adapters/node`). |
| `v0.9.1` | Added `options.maxBodySize` (`DEFAULT_MAX_BODY_SIZE = 1_048_576`) streaming DoS limit, safe `URIError`-tolerant query decoding returning `Object.create(null)`, pre-decode cookie key filtering, non-coercing JSON body validation, `__proto__`/`constructor`/`prototype` filtering in `problem()`, and safe `<script>` JSON serialization in Swagger HTML UI. |
| `v0.9.0` | Added built-in `openapi` option (`generateOpenAPISpec`, `createOpenAPIHandler`, `renderOpenAPIUI`), RFC 9457 Problem Details defaults (`defaultOnValidationError`, `defaultOnApiError`, `problem()`), dynamic OpenAPI error contract reflection, static page route precedence (`UNCONFIGURED_PAGE_REF`), zero-allocation `TYPED_RESPONSE_BODY` symbol tagging, and browser-safe `presetNode` resolution via `process.getBuiltinModule`. |
| `v0.8.0` | Added pluggable `adapter` option supporting `"bun"`, `"node"`, and `"standard"` runtime presets, custom `RuntimeAdapter` implementations, environment auto-detection, and zero-allocation static response headers. |
| `v0.7.0` | Added sync-first async validator execution (`compileAsyncValidator`), Content-Type body/header/cookie parsing and validation, composable `use` middleware chains with context merging, response schema verification, and `HttpError` / `onApiError` handling. |
| `v0.6.2` | Added protocol-relative URL sanitization and backslash neutralization in `parseFastUrl` to defend against open redirect vulnerabilities (`//evil.com` -> `/evil.com`). |
| `v0.6.1` | Streamlined middleware request pipeline to 1.47 µs (32% latency reduction, 35% heap reduction), monomorphic pre-compiled route validator caching on `RouteNodeMeta`, direct active `Request` reuse in `getScopedEvent`, and leading-slash ASCII short-circuit in `parseFastUrl`. |
| `v0.4.0` | Accepted `virtual:file-routes` without casts (`MiddlewareRouteEntry`), added deterministic `isPage` calculation via `MatchedRouteMetadata`, and enabled UI page validation fallthrough to SSR. |
| `v0.2.0` | Added zero-allocation ASCII URL scanner (`parseFastUrl`). |
| `v0.1.1` | Added support for Solid 2.0 `RequestEvent` objects and zero-argument `next()` invocation. |
| `v0.1.0` | Initial release of `createMiddleware`. |
