import { render } from "@solidjs/web";
import { createRouter, defineRoutes } from "@solidjs/router";

const Router = createRouter({
  routes: defineRoutes([
    {
      path: "/",
      component: () => (
        <main>
          <h1>Home</h1>
          <a href={Router.paths.users(42)()}>User 42</a>
        </main>
      ),
    },
    { path: "/users/:id", component: () => <div>User</div> },
    { path: "/*rest", component: () => <div>404</div> },
  ]),
});

render(() => <Router>{(p) => p.children}</Router>, document.getElementById("app")!);
