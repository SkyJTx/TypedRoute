# `<Link>`

`<Link>` is a SolidJS component that renders native `<a>` anchors directly via Solid 2's `@solidjs/web` client and SSR primitives (`template`, `ssr`, `ssrLinkClaim`) paired with a router-scoped `O(depth + |active|)` `ActiveLinkIndex` on the client (falling back to `claimElement` when a custom `links` plugin is configured in `createRouter`), adding compile-time route path validation, typed path parameters (`params`), and typed search query serialization (`search`).

```tsx
import { Link } from "~/router";

export default function Navigation() {
  return (
    <Link to="/users/:id" params={{ id: 1 }} search={{ tab: "overview" }}>
      View User Profile
    </Link>
  );
}
```

---

## Reference

### Props

`<Link>` accepts the following props in addition to standard HTML `<a>` attributes (`class`, `style`, `id`, `aria-*`, etc.):

| Prop | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `app` | `keyof TApps` | `undefined` | Optional target external application key registered in `createRouter(..., { apps })` for cross-app navigation. |
| `to` | `ExtractRoutePaths<TManifest>` | **Required** | Target route path literal from `pageRoutes` (or from `TApps[AppName]` when `app` is specified). |
| `params` | `RouteParamsFor<TManifest, Path>` | Conditional | Object containing dynamic path parameters. **Required** when the route path contains `:param` or `*wildcard` segments; disallowed on static paths. |
| `search` | `RouteSearchFor<TManifest, Path>` | `undefined` | Optional search query object. Keys are inferred as `Partial<InferOutput<TSearchSchema>>` when the target route defines a `search` schema. |
| `hash` | `string` | `undefined` | Optional URL hash fragment (with or without leading `#`). |
| `state` | `TState` | `undefined` | Optional history state passed to `@solidjs/router`. |
| `replace` | `boolean` | `false` | When `true`, replaces the current history entry instead of pushing a new entry. |
| `noScroll` | `boolean` | `false` | When `true`, prevents scrolling to the top of the page after navigation. |
| `preload` | `boolean` | `true` | Controls whether `@solidjs/router` preloads the target route on hover/focus. |
| `activeClass` | `string` | `"active"` | CSS class applied when the link's `href` matches the current location. |
| `inactiveClass` | `string` | `"inactive"` | CSS class applied when the link's `href` does not match the current location. |
| `end` | `boolean` | `false` | When `true`, only matches `activeClass` when the pathname matches the end of the URL exactly. |

> **Good to know**:
>
> - Always import the bound `<Link>` returned by `createRouter<typeof pageRoutes>(...)` in `src/router.ts` so `TManifest` is pre-bound to your project's `pageRoutes` tuple.
> - **Keyed Active-Link Tracking**: On the client, `<Link>` registers with a router-scoped `ActiveLinkIndex` keyed by normalized pathname prefix (`O(depth + |active|)` per navigation) to toggle `data-active` and order-independent query `aria-current="page"` ownership while respecting `config.base` and `config.explicitLinks`. When a custom `config.links` plugin is passed to `createRouter`, `<Link>` falls back automatically to `@solidjs/web`'s `claimElement`.
> - **Built-in XSS & Tabnabbing Protection**: `<Link>` neutralizes client-executable schemes (`javascript:`, `data:`, `vbscript:`) to `"about:blank"`, collapses protocol-relative leading slashes (`//host` -> `/host`), and automatically enforces `rel="noopener noreferrer"` whenever `target="_blank"` is set.
> - Because `virtual:file-routes` splits its manifest into a leaf module (`virtual:file-routes-manifest:*`), you can safely import `<Link>` from `src/router.ts` inside route definitions and components without causing circular SSR import errors.

---

## Examples

### Linking to Dynamic Routes

```tsx
import { Link } from "~/router";

export function UserRow(props: { userId: number; name: string }) {
  return (
    <Link
      to="/users/:id"
      params={{ id: props.userId }}
      class="btn btn-outline"
    >
      Inspect {props.name}
    </Link>
  );
}
```

### Linking with Typed Search Queries

```tsx
import { Link } from "~/router";

export function RoleFilterTabs() {
  return (
    <div class="tabs">
      <Link to="/users/" search={{ role: "admin" }}>
        Admins
      </Link>
      <Link to="/users/" search={{ role: "operator", q: "sector-4" }}>
        Sector 4 Operators
      </Link>
    </div>
  );
}
```

---

## Version History

| Version | Changes |
| :--- | :--- |
| `v0.9.1` | Replaced `@solidjs/router`'s `O(N)` `claimElement` sweep with a client-only, router-scoped `O(depth + |active|)` `ActiveLinkIndex` keyed by normalized pathname prefix (respecting `base`/`explicitLinks`, hydration parity, and falling back to `claimElement` when a custom `links` plugin is configured), and annotated `DEFAULT_LINK` and `activeLinkIndexes` with `/* @__PURE__ */`. |
| `v0.9.0` | Replaced deprecated `<Dynamic component="a">` wrapper with direct Solid 2 `@solidjs/web` client (`template("<a>")`, `getNextElement`, `claimElement`) and SSR (`ssr`, `ssrAttribute`, `ssrLinkClaim`) primitives, cached the unbound `Link` singleton, and skipped options allocation on static links. |
| `v0.7.1` | Added executable URI scheme neutralization (`javascript:`, `data:`, `vbscript:` -> `"about:blank"`), leading `//` collapse on `href`, and automatic `rel="noopener noreferrer"` enforcement for all `target="_blank"` links. |
| `v0.7.0` | Added `app` prop overload (`<Link app="..." to="...">`) for cross-app typed navigation with automatic external `target="_blank"` and `rel="noopener noreferrer"` attributes. |
| `v0.3.0` | Fixed `RouteParamsFor` and `RouteSearchFor` so routes without explicit schemas infer path parameters and allow optional search queries without casts. |
| `v0.1.0` | Initial release of `<Link>` in `@skyjt/typed-routes-solid`. |
