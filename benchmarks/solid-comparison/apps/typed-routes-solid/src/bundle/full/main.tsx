import { For } from "solid-js";
import { render } from "@solidjs/web";
import { createRouter, interceptFileRoutes } from "@skyjt/typed-routes-solid";
import { fullManifest } from "../../../.generated-bundle-routes/manifest";

const ids1000 = Array.from({ length: 1000 }, (_, i) => i + 1);
let navFn!: (to: string) => void;

const { Router, Link, useNavigate } = createRouter<typeof fullManifest>({
  routes: interceptFileRoutes(fullManifest),
});
// Cast solely to avoid TS2589 on 50-route literal manifest in bundle fixture; Phase 5 reports raw TS2589.
const TypedLink = Link as any;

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
        const navigate = useNavigate();
        navFn = (to: string) => {
          const [pathPart, qs] = to.split("?");
          const id = Number(pathPart.split("/")[2]);
          const tab = qs ? qs.split("=")[1] : "overview";
          (navigate as any)("/users/:id", { params: { id }, search: { tab } });
        };
        return (
          <div>
            <nav>
              <For each={ids1000}>
                {(id) => (
                  <TypedLink to="/users/:id" params={{ id }} search={{ tab: "overview" }}>
                    U{id}
                  </TypedLink>
                )}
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
