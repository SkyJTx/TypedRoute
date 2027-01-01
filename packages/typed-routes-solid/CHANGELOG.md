# @skyjt/typed-routes-solid

## 0.9.1

### Patch Changes

- **Keyed `O(depth + |active|)` Active-Link Index (`active-links.ts`, `link.ts`, `create-router.ts`)**: Replaced `@solidjs/router`'s `O(N)` `claimElement` sweep in `<Link>` with a client-only, router-scoped `ActiveLinkIndex` keyed by normalized pathname prefix (with ref-counted detached `createRoot` and `{ transparent: true }` hydration parity), preserving exact/prefix `data-active`, order-independent query `aria-current="page"` ownership, `base`/`explicitLinks`, and falling back to `claimElement` when a custom `links` plugin is configured.
- **Decoupled Route Interceptor & Schema-Less Fast-Path (`route-hooks.ts`, `interceptor.ts`, `define-route.ts`, `link.ts`, `route-context.ts`)**: Moved component-wrapping and preload hooks onto internal symbols on `SolidDefinedRoute` so `interceptFileRoutes` no longer statically imports `RouteValidationProvider` or `jit-compiler.ts` (cutting the minimal 3-route client bundle from `97.70 KB` to `75.90 KB` raw / `27.69 KB` gzip with zero leaked validation/HTTP constants), skipped `RouteValidationProvider` wrapping and no-op `preload` closures on schema-less `defineRoute({})` routes, and annotated `DEFAULT_LINK`, `RouteValidationContext`, and `activeLinkIndexes` with `/* @__PURE__ */`.
- Updated dependencies:
  - `@skyjt/typed-routes@0.11.1` (peerDependency updated to `"^0.11.1"`)

## 0.9.0

### Minor Changes

- O(1) Static-Map + Radix-Trie Route Matcher, Direct Solid 2 `<Link>` Primitives, Compile-Time Required Param Enforcement on `useNavigate`, and Validated SSR Optimizations:

  - **Fast Static-Map + Radix-Trie Matcher (`createFastRouteMatcher`, `createRouter().match`)**: Replaced `@solidjs/router`'s `O(N)` linear branch scan on `router.match(url)` with a zero-dependency static lookup map + branch-and-bound segment radix trie preserving exact `@solidjs/router` scoring, `matchFilters`, optional segments, splats, nested `children`, `base`, `transformUrl`, and automatic lazy-subtree fallback (reducing `N = 250` static/404 matching from `48.5–90.6 µs` down to `101 ns–1.24 µs`). Exported `createFastRouteMatcher`, `FastRouteMatcherOptions`, and re-exported `OutputMatch`.
  - **Direct Solid 2 `<Link>` Primitives**: Replaced deprecated `<Dynamic component="a">` in `createBoundLink` / `<Link>` with direct `@solidjs/web` server (`ssr`, `ssrAttribute`, `ssrHydrationKey`, `ssrLinkClaim`) and client (`template("<a>")`, `getNextElement`, `effect`, `claimElement`, `insert`) primitives, caching the unbound `DEFAULT_LINK` singleton and skipping empty options object allocation on static links.
  - **Zero-Memo SSR Validation & Proxy-Direct JIT Fast Paths**: Switched `createRouteAccessorTuple` to lazy plain-closure caching when `isServer` is `true`, bypassed intermediate `{ ...rawParams }` / `normalizeSearchParams` clones on the happy path when `hasFastValidator(schema)` is `true` (snapshotting only on failure), and skipped wrapping schema-less routes (`!entry.$$route`) in `RouteValidationProvider` inside `interceptFileRoutes`.
  - **Strict Required Parameter Enforcement (`TypedNavigateFn`, `TypedPaths.build`)**: Tightened local and cross-app `useNavigate()` overloads to require `options` whenever a target route defines required dynamic parameters, and re-exported `PathBuildArgs`, `HasRequiredParams`, `ParamsOptionField`, `hasFastValidator`, and `coerceRecordIfChanged` from `@skyjt/typed-routes`.
  - **Consolidated Public Types**: Moved `RouterConfig`, `RouterPaths`, and `FastRouteMatcherOptions` into `types/solid-route.ts` and re-exported them cleanly from the package root.

### Patch Changes

- Updated dependencies:
  - `@skyjt/typed-routes@0.11.0` (peerDependency updated to `"^0.11.0"`)

## 0.8.0

### Minor Changes

- Re-exported standalone fetch handler, native server adapters, runtime adapter utilities, and typed response body helpers from `@skyjt/typed-routes`:

  - **Server Entrypoints & Native Adapters**: Re-exported `createFetchHandler`, `FetchHandlerOptions`, `toBunServeOptions`, `BunRouteRequest`, `BunNativeRouteHandler`, `BunServeAdapterResult`, `createNodeHandler`, `NodeIncomingMessageLike`, and `NodeServerResponseLike`.
  - **Runtime Adapter Utilities & Presets**: Re-exported `RuntimeAdapter`, `RuntimeAdapterPreset`, `createRuntimeAdapter`, `resolveRuntimeAdapter`, `presetStandard`, `standardAdapter`, `presetBun`, `bunAdapter`, `presetNode`, and `nodeAdapter`.
  - **Typed Response Body Accessors**: Re-exported `TYPED_RESPONSE_BODY` and `getTypedResponseBody`.

### Patch Changes

- Updated dependencies:
  - `@skyjt/typed-routes@0.10.0` (peerDependency updated to `"^0.10.0"`)

## 0.7.1

### Patch Changes

- Security Hardening for `<Link>` & `useNavigate`, Frozen Ref Guards, and Solid 2.0 RC Alignment:

  - **Navigation URI Sanitization & Tabnabbing Prevention (`<Link>`, `useNavigate`)**: Neutralized executable schemes (`javascript:`, `data:`, `vbscript:`) to `"about:blank"` in `<Link>` and rejected them with `TypeError` in `useNavigate()`, collapsed leading protocol-relative slashes (`//`), and automatically enforced `rel="noopener noreferrer"` when `target="_blank"`.
  - **Frozen Route Ref Safety (`interceptFileRoutes`)**: Guarded `ref.src` mutation against frozen objects (`Object.isFrozen`) and skipped component cache insertion when `moduleUrl` is empty.
  - **Solid 2.0 RC Alignment & Re-exports**: Aligned peer dependencies to `solid-js >=2.0.0-rc.16`, `@solidjs/web >=2.0.0-rc.16`, and `@solidjs/router >=2.0.0-next.41`, and re-exported `DEFAULT_MAX_BODY_SIZE`, `isForbiddenKey`, and `safeDecodeComponent`.
  - Updated dependencies:
    - `@skyjt/typed-routes@0.9.1`

## 0.7.0

### Minor Changes

- Cross-App Typed Navigation (`createRouter`, `<Link>`, `useNavigate`, `paths`), End-to-End Type Safety `[data, error]` Request Client, and OpenAPI 3.1 Re-Exports:

  - **Cross-App Navigation in `createRouter`, `useNavigate`, `paths`, and `<Link>`**: Extended `createRouter(routes, { apps })` with unified 2-argument local and 3-argument cross-app overloads on `paths.build`, `paths.href`, and `useNavigate()`, plus polymorphic `<Link app="..." to="..." params={...} search={...}>` rendering native `<a>` tags with automatic external `target="_blank"` and `rel="noopener noreferrer"` attributes for cross-origin apps.
  - **Full Re-Export of Request Client, OpenAPI 3.1, Cross-App & RFC 9457 Utilities**: Re-exported `createClient`, `normalizeProblemDetails`, `problem`, `getHttpStatusTitle`, `createPaths`, `buildCrossAppUrl`, `navigateCrossApp`, `joinBaseAndPath`, `generateOpenAPISpec`, `createOpenAPIHandler`, `renderOpenAPIUI`, `schemaToJsonSchema`, `inferJsonSchemaFromValue`, `resolveOpenAPIErrorContracts`, `defaultOnValidationError`, `defaultOnApiError`, `TYPED_RESPONSE_BODY`, and `getTypedResponseBody` directly from `@skyjt/typed-routes-solid`.

### Patch Changes

- Updated dependencies:
  - `@skyjt/typed-routes@0.9.0`

## 0.6.0

### Minor Changes

- Complete Core API Routes Suite integration and overloaded `SolidDefinedRoute.prototype.handler`:
  
  - **Overloaded `route.handler(config, fn)` & Route-Level Header/Cookie/Middleware Support**: Updated `SolidDefinedRoute` and `defineRoute` to support method-scoped `{ body, headers, cookies, search, use, responses }` schemas as well as route-level `headers`, `cookies`, and `use` middleware arrays while preserving `SolidDefinedRoute`'s single-slot memory layout.
  - **Full Re-export of Core API Route Utilities & RPC Types**: Re-exported `HttpError`, `json`, `text`, `noContent`, `redirect`, `defineMiddleware`, `registerAPIHandler`, `getAPIHandlerMeta`, `CompiledAPIHandlerMeta`, `compileAsyncValidator`, `validateDataAsync`, `parseRequestBody`, `parseRequestCookies`, `parseRequestHeaders`, `formatHandlerFlags`, `InferHandlerInput`, `InferHandlerOutput`, `InferHandlerData`, `RouteMethodHandlerFor`, and `TypedResponse` directly from `@skyjt/typed-routes-solid`.

### Patch Changes

- Updated dependencies:
  - `@skyjt/typed-routes@0.7.0`

## 0.5.1

### Patch Changes

- Lazy reactive validation, isolated `params` and `search` signal tracking, and context streamlining:
  
  - **Deferred `{ lazy: true }` Accessor Memos**: Configured `createRouteAccessorTuple` memos with `{ lazy: true }` and a shared `readValidatedData` helper so route validation only executes when a component actively reads `params()` or `search()`.
  - **Reactive Signal Isolation via Lazy `untrack()` Context**: Wrapped cross-target `rawParams` and `rawSearch` error-reporting snapshots in lazy `untrack()` callbacks inside `RouteValidationProvider`, ensuring search query updates never re-trigger `params` validation (and vice versa) and zero snapshot objects are allocated when validation succeeds.
  - **Streamlined Validation Context**: Removed unused `state` and `hash` memos from `RouteValidationProvider` and `RouteValidationContextValue`, and removed the unused `SchemaValidationError` re-export.
  - **Updated dependencies**:
    - `@skyjt/typed-routes@0.6.3`

## 0.5.0

### Minor Changes

- **`RouteAccessorTuple` Reactive Hooks**:
  - Updated `route.useParams()` and `route.useSearch()` to return reactive SolidJS `RouteAccessorTuple<T>` accessors (`const [params, paramsError] = route.useParams()`, `const [search, searchError] = route.useSearch()`), unpacked once at component setup following Solid's `createSignal` convention.
  - Added `createRouteAccessorTuple` and `RouteAccessorTuple<T>` (`readonly [data: Accessor<T | undefined>, error: Accessor<RouteValidationError | undefined>]`), pairing with Solid's `<Show when={params()}>` to promote `validParams` to a non-nullable `Accessor<TParams>` with zero component remounts on sibling navigation.
  - Removed `errorComponent`, `passThroughError`, `RouteValidationErrorProps`, and `route.useError()`. UI components handle validation errors directly in standard component render flow via `<Show>` or accessor checks.
  - Removed `InterceptRoutesOptions` and `defaultErrorComponent` from `interceptFileRoutes`.
  - Updated `interceptFileRoutes` and route preloading to pass discriminated `RouteValidationTuple` values to route `preload` functions.

### Patch Changes

- Updated dependencies
  - @skyjt/typed-routes@0.6.0

## 0.4.0

### Minor Changes

- **Prototype-Shared `SolidDefinedRoute` Memory Layout**:
  - Replaced the 6-property object literal and 5 per-route closures (`useParams`, `useSearch`, `useError`, `useLocation`, `handler`) in `defineRoute` with the monomorphic prototype-shared `SolidDefinedRoute` class holding a single in-object `config` slot.
  - Replaced anonymous component and preload wrappers in `interceptFileRoutes` with named functions (`BoundRouteValidationComponent`, `preloadValidatedRoute`, `resolveLazyRouteComponent`) for clear SSR and DevTools stack traces.
  - Re-exported core diagnostic and inspection utilities (`inspectRoute`, `inspectPathBuilder`, `formatRouteFlags`, `describeValidator`, `compileValidator`, `ValidationOutcome`, `PathSegment`, `ParsedUrl`, `RouteNodeMeta`, `EMPTY_RECORD`).

### Patch Changes

- Updated dependencies
  - @skyjt/typed-routes@0.5.0
## 0.3.0

### Minor Changes

- **Built-in Route Validation Error Boundary & Non-Nullable Accessors**:
  - Added `errorComponent` and `passThroughError` options to `defineRoute()`, plus `defaultErrorComponent` to `interceptFileRoutes(entries, options)`.
  - Updated `RouteValidationProvider` to short-circuit mounting `props.children` when parameter or search validation fails and render `errorComponent` / `defaultErrorComponent` with `{ error, rawParams, rawSearch }`.
  - Tightened `route.useParams()` (`Accessor<TParams>`) and `route.useSearch()` (`Accessor<TSearch>`) to non-nullable accessors so route components can read `params().id` and `search().q` directly without optional chaining or `<Show>` guards.
  - Added `route.useError()` and `route.handler()` to `DefinedRouteObject`.
  - Re-exported `RouteSectionProps`, `Location`, `RouteDefinition`, `TypedAPIEvent`, and `TypedAPIHandler` from `@skyjt/typed-routes-solid`.
  - Added lazy `$$route` config resolution in `interceptFileRoutes` for circular SSR module graphs.

### Patch Changes

- Updated dependencies
  - @skyjt/typed-routes@0.4.0

## 0.2.0

### Minor Changes

- **Bundler Migration**: Migrated from `tsup` to `tsdown` powered by Rolldown and `rolldown-plugin-dts` for high-performance library bundling.
  - **Peer Dependency Updates**: Upgraded `filesystem-routing` peer and dev dependencies to `^0.4.0`.
  - **Validation Engine**: Upgraded `zod` dev dependency to `^4.6.7` with zero breaking changes, leveraging native Standard Schema V1 (`~standard`) execution in `validator-adapter.ts`.
  - **Linter & Tooling**: Upgraded `oxlint` to `^1.89.0` and pinned `typescript` at `^5.9.3` for maximum consumer compatibility.
  - **Solid Adapter Testing**: Upgraded `@testing-library/jest-dom` to `^7.0.1`, `jsdom` to `^30.1.3`, and added `@testing-library/dom` `^10.4.0` peer dependency.

### Patch Changes

- Updated dependencies
  - @skyjt/typed-routes@0.3.0

## 0.1.4

### Patch Changes

- Relicense package under Mozilla Public License 2.0 (MPL-2.0).
- Updated dependencies
  - @skyjt/typed-routes@0.2.1

## 0.1.3

### Patch Changes

- Updated dependencies
  - @skyjt/typed-routes@0.2.0

## 0.1.2

### Patch Changes

- Use caret range `workspace:^` for `@skyjt/typed-routes` dependency so published packages require `^0.1.1`, allowing downstream consumers to automatically resolve the Solid 2.0 SSR middleware fix.

## 0.1.1

### Patch Changes

- Fix Solid 2.0 SSR runtime exceptions in `createMiddleware`:
  - Support Solid `RequestEvent` ({ request: Request, locals, response }) as middleware input alongside Fetch `Request`, resolving `HTTPError: Invalid URL` caused by `event.url` being undefined.
  - Invoke `next()` with zero arguments during fallthrough to adhere to `@solidjs/vite-plugin` middleware argument enforcement.
  - Export `MiddlewareInput` and `MiddlewareNext` types.
- Updated dependencies
  - @skyjt/typed-routes@0.1.1

## 0.1.0

### Minor Changes

- Initial release: SolidJS and `@solidjs/router` adapter for `@skyjt/typed-routes` featuring reactive routing hooks, typed `Link` component, and navigation guards.