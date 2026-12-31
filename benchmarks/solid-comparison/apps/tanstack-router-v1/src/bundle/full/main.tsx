import { For, type ParentProps } from "solid-js";
import { render } from "solid-js/web";
import { Link, RouterProvider, createRouter } from "@tanstack/solid-router";
import { routeTree } from "../../../.generated-bundle-routes/manifest";

const ids1000 = Array.from({ length: 1000 }, (_, i) => i + 1);
const router = createRouter({ routeTree });

(window as any).__BENCH__ = {
  async run() {
    const tNavStart = performance.now();
    for (let i = 1; i <= 50; i++) {
      await router.navigate({ to: "/users/$id", params: { id: i }, search: { tab: `t${i}` } } as any);
    }
    const paramNavMsPerNav = (performance.now() - tNavStart) / 50;
    const tSearchStart = performance.now();
    for (let i = 1; i <= 50; i++) {
      await router.navigate({ to: "/users/$id", params: { id: 50 }, search: { tab: `s${i}` } } as any);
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
    <RouterProvider
      router={router}
      InnerWrap={(props: ParentProps) => (
        <div>
          <nav>
            <For each={ids1000}>
              {(id) => (
                <Link to="/users/$id" params={{ id } as any} search={{ tab: "overview" } as any}>
                  U{id}
                </Link>
              )}
            </For>
          </nav>
          <main>{props.children}</main>
        </div>
      )}
    />
  ),
  root,
);
(window as any).__MOUNT_MS__ = performance.now() - t0;
