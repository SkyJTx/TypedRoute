import { For } from "solid-js";
import { render } from "@solidjs/web";
import { createRouter, useNavigate } from "@solidjs/router";
import { fullRoutes } from "../../../.generated-bundle-routes/manifest";

const ids1000 = Array.from({ length: 1000 }, (_, i) => i + 1);
let navFn!: (to: string) => void;

const Router = createRouter({
  routes: fullRoutes,
});

(window as any).__BENCH__ = {
  async run() {
    const tNavStart = performance.now();
    for (let i = 1; i <= 50; i++) {
      navFn(`/users/${i}?tab=t${i}`);
      await Promise.resolve();
      await Promise.resolve();
    }
    const paramNavMsPerNav = (performance.now() - tNavStart) / 50;
    const tSearchStart = performance.now();
    for (let i = 1; i <= 50; i++) {
      navFn(`/users/50?tab=s${i}`);
      await Promise.resolve();
      await Promise.resolve();
    }
    const searchNavMsPerNav = (performance.now() - tSearchStart) / 50;
    return {
      mount1000LinksMs: (window as any).__MOUNT_MS__ ?? 0,
      clickNavMsPerNav: paramNavMsPerNav,
      paramNavMsPerNav,
      searchNavMsPerNav,
    };
  },
};

const root = document.getElementById("app")!;
const t0 = performance.now();
render(
  () => (
    <Router>
      {(p) => {
        navFn = useNavigate();
        return (
          <div>
            <nav>
              <For each={ids1000}>
                {(id) => <a href={(Router as any).paths.users(id)({ tab: "overview" })}>U{id}</a>}
              </For>
            </nav>
            <main>{p.children}</main>
          </div>
        );
      }}
    </Router>
  ),
  root,
);
(window as any).__MOUNT_MS__ = performance.now() - t0;
