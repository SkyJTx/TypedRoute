import { render } from "@solidjs/web";
import { createRouter, interceptFileRoutes, type FileRouteEntry } from "@skyjt/typed-routes-solid";

const manifest = [
  { path: "/", page: true },
  { path: "/users/:id", page: true },
  { path: "/*rest", page: true },
] as const;

let LinkComp!: any;
const runtimeEntries: FileRouteEntry[] = [
  {
    path: "/",
    page: true,
    $component: {
      require: () => ({
        default: () => (
          <main>
            <h1>Home</h1>
            <LinkComp to="/users/:id" params={{ id: 42 }}>User 42</LinkComp>
          </main>
        ),
      }),
    },
  },
  {
    path: "/users/:id",
    page: true,
    $component: { require: () => ({ default: () => <div>User</div> }) },
  },
  {
    path: "/*rest",
    page: true,
    $component: { require: () => ({ default: () => <div>404</div> }) },
  },
];

const { Router, Link } = createRouter<typeof manifest>({
  routes: interceptFileRoutes(runtimeEntries),
});
LinkComp = Link;

render(() => <Router>{(p) => p.children}</Router>, document.getElementById("app")!);
