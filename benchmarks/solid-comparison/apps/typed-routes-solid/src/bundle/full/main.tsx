import { For } from "solid-js";
import { render } from "@solidjs/web";
import { createRouter, interceptFileRoutes } from "@skyjt/typed-routes-solid";
import { fullManifest } from "../../../.generated-bundle-routes/manifest";

const ids1000 = Array.from({ length: 1000 }, (_, i) => i + 1);
let navFn!: (to: string) => void;

const { Router, Link, useNavigate } = createRouter<typeof fullManifest>({
  routes: interceptFileRoutes(fullManifest),
});

const root = document.getElementById("app")!;

function waitForDom(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  if (predicate()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let done = false;
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        observer.disconnect();
        reject(new Error(`Timed out waiting for DOM commit: ${label}`));
      }
    }, timeoutMs);
    function check() {
      if (done) return;
      if (predicate()) {
        done = true;
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      }
    }
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-active", "aria-current", "data-status"],
    });
    queueMicrotask(check);
  });
}

function isExactActive(el: HTMLAnchorElement): boolean {
  return el.hasAttribute("data-active") && el.getAttribute("aria-current") === "page";
}

(window as any).__BENCH__ = {
  async run() {
    const main = document.querySelector("main")!;
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("nav a"));
    if (links.length !== 1000) {
      throw new Error(`Expected 1000 nav links, got ${links.length}`);
    }

    // Warmup & load lazy /users/:id chunk
    links[0].click();
    await waitForDom(
      () => (main.textContent?.includes("User #1 (overview)") ?? false) && isExactActive(links[0]),
      "warmup",
    );

    const tClickStart = performance.now();
    for (let i = 1; i <= 50; i++) {
      links[i].click();
      await waitForDom(
        () =>
          (main.textContent?.includes(`User #${i + 1} (overview)`) ?? false) &&
          isExactActive(links[i]) &&
          !isExactActive(links[i - 1]),
        `click #${i + 1}`,
      );
    }
    const clickNavMsPerNav = (performance.now() - tClickStart) / 50;

    const tNavStart = performance.now();
    for (let i = 1; i <= 50; i++) {
      navFn(`/users/${i}?tab=t${i}`);
      await waitForDom(
        () =>
          (main.textContent?.includes(`User #${i} (t${i})`) ?? false) &&
          links[i - 1].hasAttribute("data-active"),
        `param #${i}`,
      );
    }
    const paramNavMsPerNav = (performance.now() - tNavStart) / 50;

    const tSearchStart = performance.now();
    for (let i = 1; i <= 50; i++) {
      navFn(`/users/50?tab=s${i}`);
      await waitForDom(() => main.textContent?.includes(`User #50 (s${i})`) ?? false, `search s${i}`);
    }
    const searchNavMsPerNav = (performance.now() - tSearchStart) / 50;

    return {
      mount1000LinksMs: (window as any).__MOUNT_MS__ ?? 0,
      clickNavMsPerNav,
      paramNavMsPerNav,
      searchNavMsPerNav,
    };
  },
};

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
          navigate("/users/:id", { params: { id }, search: { tab } });
        };
        return (
          <div>
            <nav>
              <For each={ids1000}>
                {(id) => (
                  <Link to="/users/:id" params={{ id }} search={{ tab: "overview" }}>
                    U{id}
                  </Link>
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
