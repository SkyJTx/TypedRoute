import { render } from "@solidjs/web";
import {
  Link,
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/solid-router";

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const home = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => (
    <main>
      <h1>Home</h1>
      <Link to="/users/$id" params={{ id: "42" }}>User 42</Link>
    </main>
  ),
});
const user = createRoute({ getParentRoute: () => rootRoute, path: "/users/$id", component: () => <div>User</div> });
const catchAll = createRoute({ getParentRoute: () => rootRoute, path: "/$", component: () => <div>404</div> });

const router = createRouter({ routeTree: rootRoute.addChildren([home, user, catchAll]) });
render(() => <RouterProvider router={router} />, document.getElementById("app")!);
