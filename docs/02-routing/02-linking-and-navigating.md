# Linking and Navigating

TypedRoute provides compile-time checked navigation primitives created from your `pageRoutes` manifest tuple in `src/router.ts`.

---

## Initializing the Router (`src/router.ts`)

Pass `typeof pageRoutes` as the type argument to `createRouter`:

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

## Declarative Navigation with `<Link>`

Use `<Link>` to render an `<a>` element with compile-time validation for `to`, `params`, and `search`:

```tsx
import { Link } from "~/router";

export function UserDirectoryActions() {
  return (
    <nav>
      {/* Static route: params is disallowed */}
      <Link to="/">Home</Link>

      {/* Dynamic route with schema: params={{ id: number }} is required */}
      <Link to="/users/:id" params={{ id: 42 }}>
        View User 42
      </Link>

      {/* Route with optional search schema: search keys are optional */}
      <Link to="/users/" search={{ role: "admin", q: "wriothesley" }}>
        Filter Admins
      </Link>
    </nav>
  );
}
```

---

## Programmatic Navigation with `useNavigate()`

Call `useNavigate()` inside a component to navigate imperatively in event handlers or actions:

```tsx
import { useNavigate } from "~/router";

export function SearchToolbar() {
  const navigate = useNavigate();

  const applyFilter = (role: "all" | "admin" | "operator") => {
    navigate("/users/", {
      search: { role },
      replace: true,
    });
  };

  return (
    <button type="button" onClick={() => applyFilter("admin")}>
      Show Admins
    </button>
  );
}
```

> **Good to know**:
>
> - Omitting `params` (or the entire `options` argument) on routes with required dynamic segments (`:id`, `*rest`, `[...catchAll]`) is a compile-time error across `<Link>`, `useNavigate()`, and `paths.build()` for both local and cross-app targets. Static routes and optional-only parameter routes (`:optId?`) remain callable without an options object.
> - Route manifest lookup (`FindRouteEntry`, `RouteParamsFor`, `RouteSearchFor`) uses an O(1) mapped key table rather than linear tuple recursion, scaling cleanly past 300+ routes without hitting `TS2589`.
> - If a route defines `params: v.object({ id: v.number() })` in `defineRoute`, `RouteParamsFor` infers `{ id: number }`.
> - If a dynamic route `/posts/:slug` does **not** export `defineRoute({ params })`, `RouteParamsFor` automatically falls back to `ExtractPathParams<"/posts/:slug">`, inferring `{ slug: string | number }`.
> - `RouteSearchFor` automatically wraps schema output keys in `Partial<...>`, allowing callers to omit keys that have schema defaults (`v.optional(v.string(), "")`).

---

## Cross-App Typed Navigation

In multi-application or micro-frontend monorepos, pass an `apps` map to `createRouter<typeof pageRoutes, { docs: typeof docsRoutes }>()` (or standalone `createPaths()`) to unlock unified 2-argument local and 3-argument cross-app overloads:

```ts
// src/router.ts
import { pageRoutes } from "virtual:file-routes";
import type { pageRoutes as docsRoutes } from "../../docs-app/file-routes";
import { createRouter, interceptFileRoutes } from "@skyjt/typed-routes-solid";

export const { Router, Link, useNavigate, paths } = createRouter<
  typeof pageRoutes,
  { docs: typeof docsRoutes }
>({
  routes: interceptFileRoutes(pageRoutes),
  apps: {
    docs: {
      baseUrl: "https://docs.example.com",
      target: "_blank",
    },
  },
});
```

```tsx
// Local vs Cross-App usage
paths.build("/users/:id", { params: { id: 42 } });
paths.build("docs", "/guides/:slug", { params: { slug: "getting-started" } });

const navigate = useNavigate();
navigate("/users/:id", { params: { id: 42 } });
navigate("docs", "/guides/:slug", { params: { slug: "getting-started" } });

<Link to="/users/:id" params={{ id: 42 }}>Profile</Link>
<Link app="docs" to="/guides/:slug" params={{ slug: "getting-started" }}>
  Read Guide
</Link>
```
