# `createRouter` and `interceptFileRoutes`

`createRouter` and `interceptFileRoutes` initialize the `@solidjs/router` instance from the `pageRoutes` manifest tuple and wrap each route component in `RouteValidationProvider` to supply reactive `RouteAccessorTuple` context (`[data, error]` accessors for `useParams()` / `useSearch()`).

```ts
// src/router.ts
import { pageRoutes } from "virtual:file-routes";
import { createRouter, interceptFileRoutes } from "@skyjt/typed-routes-solid";

export const {
  Router,
  Link,
  useNavigate,
  paths,
  routes,
} = createRouter<typeof pageRoutes>({
  routes: interceptFileRoutes(pageRoutes),
});
```

---

## Reference

### `interceptFileRoutes(entries)`

Transforms the `pageRoutes` tuple from `"virtual:file-routes"` into an array of `@solidjs/router` `RouteDefinition` objects with automatic schema validation and preloading.

#### Signature

```ts
function interceptFileRoutes<const TManifest extends readonly unknown[]>(
  entries: TManifest,
): RouteDefinition[];
```

#### Parameters

| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `entries` | `TManifest` (`readonly FileRouteEntry[]`) | **Required** | The `pageRoutes` manifest array exported by `"virtual:file-routes"`. |

#### Returns

Returns `RouteDefinition[]` ready to pass to `createRouter({ routes })`.

---

### `createRouter<TManifest>(config)`

Creates a SolidJS router instance bound to the compile-time route manifest type `TManifest`.

#### Parameters

| Parameter | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `config.routes` | `RouteDefinition[]` | **Required** | The intercepted route definitions returned by `interceptFileRoutes(pageRoutes)`. |
| `config.base` | `string` | `undefined` | Optional base path forwarded to `@solidjs/router` and `createFastRouteMatcher`. |
| `config.apps` | `CrossAppConfigs<TApps>` | `undefined` | Optional external application base URL map for cross-app `<Link>`, `useNavigate()`, and `paths.build()`. |

#### Returns

| Property | Type | Description |
| :--- | :--- | :--- |
| `Router` | `Component<RouterProps>` | Root SolidJS router component mounted in `src/App.tsx`. |
| `Link` | `TypedLinkComponent<TManifest, TApps>` | Type-safe `<Link>` component pre-bound to `TManifest` and optional `TApps`. |
| `useNavigate` | `() => TypedNavigateFn<TManifest, TApps>` | Hook returning a type-safe programmatic navigation function pre-bound to `TManifest` and optional `TApps`. |
| `paths` | `RouterPaths<TManifest, TApps>` | Object exposing `paths.build(path, options)` (and 3-arg cross-app overload) with strict compile-time param enforcement. |
| `routes` | `RouteDefinition[]` | The underlying route definitions array. |
| `config` | `RouterConfig` | Resolved router configuration. |
| `match` | `(url: string) => OutputMatch[]` | O(1) static-map + O(depth) segment radix-trie route matcher (`createFastRouteMatcher`) with exact `@solidjs/router` scoring, `matchFilters`, nested `children`, `base`, `transformUrl`, and automatic lazy-subtree fallback. |

> **Good to know**:
>
> - `interceptFileRoutes` skips wrapping schema-less routes (`!entry.$$route`) in `RouteValidationProvider`, keeping static page routes free of extra provider overhead.
> - `interceptFileRoutes` resolves `entry.$$route?.require()?.route` lazily via an internal getter (`getRouteConfig()`). If a route file imports `Link` from `src/router.ts` inside its module, `interceptFileRoutes` completes without throwing a ReferenceError during circular module initialization and resolves the route's config when the component renders or preloads.

---

## Version History

| Version | Changes |
| :--- | :--- |
| `v0.9.0` | Added O(1) static-map + O(depth) radix-trie matcher (`createFastRouteMatcher`) backing `router.match(url)`, zero-memo SSR `createRouteAccessorTuple`, proxy-direct JIT validation fast paths, skipped `RouteValidationProvider` on schema-less routes, tightened `TypedNavigateFn` to enforce required params at compile time, and consolidated `RouterConfig`, `RouterPaths`, and `FastRouteMatcherOptions` in `types/solid-route.ts`. |
| `v0.8.0` | Re-exported `createFetchHandler`, native Bun/Node server adapters, runtime adapter presets, and `getTypedResponseBody`. |
| `v0.5.0` | Removed `InterceptRoutesOptions` and `defaultErrorComponent`. Intercepts routes to provide `RouteAccessorTuple` context and `RouteValidationTuple` preloading. |
| `v0.3.0` | Added lazy `$$route` resolution for circular SSR imports, and re-exported `RouteSectionProps`, `Location`, and `RouteDefinition`. |
| `v0.1.0` | Initial release of `createRouter` and `interceptFileRoutes`. |
