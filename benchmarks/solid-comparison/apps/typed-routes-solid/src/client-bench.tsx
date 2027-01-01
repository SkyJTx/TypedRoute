/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { For, Show, createEffect, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { memoryHistory } from "@solidjs/router";
import {
  createRouter,
  defineRoute,
  interceptFileRoutes,
  type FileRouteEntry,
} from "@skyjt/typed-routes-solid";
import * as v from "valibot";

export interface ClientBenchOutput {
  mount100LinksMs: number;
  mount1000LinksMs: number;
  activeStateNavMsPerNav: number;
  sameRouteParamUsPerNav: number;
  sameRouteMountCount: number;
  searchOnlyUsPerNav: number;
  searchOnlyParamsValidatorCalls: number;
  searchOnlySearchValidatorCalls: number;
  crossLayoutUsPerNav: number;
  errorRecoveryUsPerCycle: number;
  errorRecoveryMountCount: number;
  domMutationsChecked: boolean;
}

function makeContainer(): HTMLDivElement {
  const el = document.createElement("div");
  document.body.innerHTML = "";
  document.body.appendChild(el);
  return el;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

export async function runClientBenchmarks(): Promise<ClientBenchOutput> {
  let paramsValidatorCalls = 0;
  let searchValidatorCalls = 0;
  let userMountCount = 0;

  const userParamsSchema = v.object({
    id: v.pipe(
      v.unknown(),
      v.transform((raw) => {
        paramsValidatorCalls++;
        if (typeof raw === "number") return Number.isInteger(raw) ? raw : Number.NaN;
        if (typeof raw === "string" && /^-?\d+$/.test(raw)) return Number(raw);
        return Number.NaN;
      }),
      v.number(),
      v.safeInteger(),
    ),
  });
  const userSearchSchema = v.object({
    tab: v.pipe(
      v.optional(v.string(), "overview"),
      v.transform((val) => {
        searchValidatorCalls++;
        return val;
      }),
    ),
  });
  const userRoute = defineRoute({
    params: userParamsSchema,
    search: userSearchSchema,
  });

  const issueRoute = defineRoute({
    params: v.object({
      orgId: v.string(),
      projectId: v.string(),
      issueId: v.number(),
    }),
  });

  const ids100 = Array.from({ length: 100 }, (_, i) => i + 1);
  const ids1000 = Array.from({ length: 1000 }, (_, i) => i + 1);

  const linkManifest = [
    {
      path: "/users/:id",
      page: true,
      $$route: { require: () => ({ route: userRoute }) },
      $component: {
        require: () => ({
          default: () => null,
        }),
      },
    },
  ] as const satisfies readonly FileRouteEntry[];

  // 1. Mount 100 links
  const mount100 = async () => {
    const history = memoryHistory("/users/1?tab=overview");
    let LinkComp!: any;
    const manifest: FileRouteEntry[] = [
      {
        path: "/users/:id",
        page: true,
        $$route: { require: () => ({ route: userRoute }) },
        $component: {
          require: () => ({
            default: () => (
              <nav>
                <For each={ids100}>
                  {(id) => (
                    <LinkComp to="/users/:id" params={{ id }} search={{ tab: "overview" }}>
                      User {id}
                    </LinkComp>
                  )}
                </For>
              </nav>
            ),
          }),
        },
      },
    ];
    const { Router, Link } = createRouter<typeof linkManifest>({
      history,
      routes: interceptFileRoutes(manifest),
    });
    LinkComp = Link;
    const container = makeContainer();
    const t0 = performance.now();
    const dispose = render(() => <Router>{(props) => props.children}</Router>, container);
    const t1 = performance.now();
    if (container.querySelectorAll("a").length !== 100) {
      throw new Error(`Expected 100 links, got ${container.querySelectorAll("a").length}`);
    }
    dispose();
    return t1 - t0;
  };

  await mount100();
  const mount100LinksMs = await mount100();

  // 2. Mount 1000 links & Active-state navigation
  let navFn!: (to: string) => void;
  let ActiveLink!: any;
  const activeManifest: FileRouteEntry[] = [
    {
      path: "/users/:id",
      page: true,
      $$route: { require: () => ({ route: userRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const navigate = activeUseNavigate();
            navFn = (to: string) => {
              const id = Number(to.split("/")[2].split("?")[0]);
              navigate("/users/:id", { params: { id }, search: { tab: "overview" } });
            };
            return (
              <nav>
                <For each={ids1000}>
                  {(id) => (
                    <ActiveLink to="/users/:id" params={{ id }} search={{ tab: "overview" }}>
                      User {id}
                    </ActiveLink>
                  )}
                </For>
              </nav>
            );
          },
        }),
      },
    },
  ];
  const {
    Router: ActiveRouter,
    Link,
    useNavigate: activeUseNavigate,
  } = createRouter<typeof linkManifest>({
    history: memoryHistory("/users/1?tab=overview"),
    routes: interceptFileRoutes(activeManifest),
  });
  ActiveLink = Link;

  const activeContainer = makeContainer();
  const t1000Start = performance.now();
  const disposeActive = render(
    () => <ActiveRouter>{(props) => props.children}</ActiveRouter>,
    activeContainer,
  );
  const mount1000LinksMs = performance.now() - t1000Start;
  if (activeContainer.querySelectorAll("a").length !== 1000) {
    throw new Error(`Expected 1000 links, got ${activeContainer.querySelectorAll("a").length}`);
  }

  const tActiveStart = performance.now();
  for (let i = 1; i <= 50; i++) {
    navFn(`/users/${(i % 1000) + 1}?tab=overview`);
    await flushMicrotasks();
  }
  const activeStateNavMsPerNav = (performance.now() - tActiveStart) / 50;
  disposeActive();

  // 3. Same-route param nav, Search isolation, Cross-layout, Error recovery
  const navManifestSpec = [
    { path: "/", page: true },
    { path: "/users/new", page: true },
    { path: "/users/:id", page: true },
    { path: "/orgs/:orgId/projects/:projectId/issues/:issueId", page: true },
  ] as const;

  let rawNav!: (to: string) => void;
  let lastRenderedText = "";
  const [mountSnapshot] = createSignal(0);

  const navHistory = memoryHistory("/users/1?tab=init");
  const navManifest: FileRouteEntry[] = [
    {
      path: "/",
      page: true,
      $component: {
        require: () => ({
          default: () => {
            const navigate = navUseNavigate();
            rawNav = (to: string) => {
              if (to.startsWith("/orgs/")) {
                navigate("/orgs/:orgId/projects/:projectId/issues/:issueId", {
                  params: { orgId: "acme", projectId: "web", issueId: 1024 },
                });
              } else if (to === "/users/new") {
                navigate("/users/new");
              } else {
                navigate("/users/:id", { params: { id: 42 }, search: { tab: "settings" } });
              }
            };
            return <div id="view">Home</div>;
          },
        }),
      },
    },
    {
      path: "/users/new",
      page: true,
      $component: {
        require: () => ({
          default: () => <div id="view">Create New User</div>,
        }),
      },
    },
    {
      path: "/users/:id",
      page: true,
      $$route: { require: () => ({ route: userRoute }) },
      $component: {
        require: () => ({
          default: () => {
            userMountCount++;
            const [params, paramsError] = userRoute.useParams();
            const [search] = userRoute.useSearch();
            const navigate = navUseNavigate();
            rawNav = (to: string) => {
              if (to === "/") {
                navigate("/");
              } else if (to === "/users/new") {
                navigate("/users/new");
              } else if (to.startsWith("/orgs/")) {
                navigate("/orgs/:orgId/projects/:projectId/issues/:issueId", {
                  params: { orgId: "acme", projectId: "web", issueId: 1024 },
                });
              } else if (to === "/users/invalid" || to.startsWith("/users/invalid?")) {
                (navigate as any)("/users/:id", { params: { id: "invalid" }, search: { tab: "ok" } });
              } else {
                const [pathPart, qs] = to.split("?");
                const id = Number(pathPart.split("/")[2]);
                const tab = qs ? qs.split("=")[1] : "overview";
                navigate("/users/:id", { params: { id }, search: { tab } });
              }
            };
            createEffect(
              () => `${params()?.id ?? "err"}:${search()?.tab ?? ""}`,
              (val) => {
                lastRenderedText = val;
              },
            );
            return (
              <Show
                when={params()}
                fallback={<div id="view">Invalid User ID: {paramsError()?.rawParams.id}</div>}
              >
                {(valid) => (
                  <div id="view">
                    User #{valid().id} ({search()?.tab}) {mountSnapshot()}
                  </div>
                )}
              </Show>
            );
          },
        }),
      },
    },
    {
      path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
      page: true,
      $$route: { require: () => ({ route: issueRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [params] = issueRoute.useParams();
            const navigate = navUseNavigate();
            rawNav = (to: string) => {
              if (to === "/users/new") navigate("/users/new");
              else if (to === "/") navigate("/");
              else navigate("/users/:id", { params: { id: 42 }, search: { tab: "settings" } });
            };
            return (
              <Show when={params()}>
                {(valid) => (
                  <div id="view">
                    Issue #{valid().issueId} {valid().orgId}/{valid().projectId}
                  </div>
                )}
              </Show>
            );
          },
        }),
      },
    },
  ];

  const { Router: NavRouter, useNavigate: navUseNavigate } = createRouter<typeof navManifestSpec>({
    history: navHistory,
    routes: interceptFileRoutes(navManifest),
  });

  const navContainer = makeContainer();
  const disposeNav = render(() => <NavRouter>{(props) => props.children}</NavRouter>, navContainer);
  await flushMicrotasks();

  // Warmup
  for (let i = 1; i <= 5; i++) {
    rawNav(`/users/${i}?tab=init`);
    await flushMicrotasks();
  }

  // Same-route param updates (100 navs)
  const mountsBeforeParam = userMountCount;
  const tParamStart = performance.now();
  for (let i = 1; i <= 100; i++) {
    rawNav(`/users/${i}?tab=init`);
    await flushMicrotasks();
  }
  const sameRouteParamUsPerNav = ((performance.now() - tParamStart) * 1000) / 100;
  const sameRouteMountCount = userMountCount - mountsBeforeParam + 1;
  if (!lastRenderedText.startsWith("100:")) {
    throw new Error(`Expected rendered param 100, got ${lastRenderedText}`);
  }

  // Search-only isolation (100 navs)
  paramsValidatorCalls = 0;
  searchValidatorCalls = 0;
  const tSearchStart = performance.now();
  for (let i = 1; i <= 100; i++) {
    rawNav(`/users/100?tab=t${i}`);
    await flushMicrotasks();
  }
  const searchOnlyUsPerNav = ((performance.now() - tSearchStart) * 1000) / 100;
  const searchOnlyParamsValidatorCalls = paramsValidatorCalls;
  const searchOnlySearchValidatorCalls = searchValidatorCalls;
  if (!navContainer.textContent?.includes("t100")) {
    throw new Error(`Expected DOM to contain t100, got ${navContainer.textContent}`);
  }

  // Cross-layout navigation (100 navs)
  const tCrossStart = performance.now();
  for (let i = 0; i < 25; i++) {
    rawNav("/");
    await flushMicrotasks();
    rawNav("/orgs/acme/projects/web/issues/1024");
    await flushMicrotasks();
    rawNav("/users/new");
    await flushMicrotasks();
    rawNav("/users/42?tab=settings");
    await flushMicrotasks();
  }
  const crossLayoutUsPerNav = ((performance.now() - tCrossStart) * 1000) / 100;

  // Error recovery: valid -> invalid -> valid (50 cycles) — non-throwing tuple, should NOT remount!
  const mountsBeforeErr = userMountCount;
  const tErrStart = performance.now();
  for (let i = 0; i < 50; i++) {
    rawNav("/users/42?tab=ok");
    await flushMicrotasks();
    rawNav("/users/invalid?tab=ok");
    await flushMicrotasks();
    rawNav("/users/99?tab=ok");
    await flushMicrotasks();
  }
  const errorRecoveryUsPerCycle = ((performance.now() - tErrStart) * 1000) / 50;
  const errorRecoveryMountCount = userMountCount - mountsBeforeErr;

  if (!navContainer.textContent?.includes("99")) {
    throw new Error(`Error recovery did not return to user 99: ${navContainer.textContent}`);
  }

  disposeNav();

  return {
    mount100LinksMs: Number(mount100LinksMs.toFixed(3)),
    mount1000LinksMs: Number(mount1000LinksMs.toFixed(3)),
    activeStateNavMsPerNav: Number(activeStateNavMsPerNav.toFixed(3)),
    sameRouteParamUsPerNav: Number(sameRouteParamUsPerNav.toFixed(2)),
    sameRouteMountCount,
    searchOnlyUsPerNav: Number(searchOnlyUsPerNav.toFixed(2)),
    searchOnlyParamsValidatorCalls,
    searchOnlySearchValidatorCalls,
    crossLayoutUsPerNav: Number(crossLayoutUsPerNav.toFixed(2)),
    errorRecoveryUsPerCycle: Number(errorRecoveryUsPerCycle.toFixed(2)),
    errorRecoveryMountCount,
    domMutationsChecked: true,
  };
}

export async function runMemoryNavigations(iterations: number): Promise<void> {
  const userRoute = defineRoute({
    params: v.object({ id: v.number() }),
    search: v.object({ tab: v.optional(v.string(), "overview") }),
  });
  const spec = [{ path: "/users/:id", page: true }] as const;
  let navFn!: (id: number, tab: string) => void;
  const manifest: FileRouteEntry[] = [
    {
      path: "/users/:id",
      page: true,
      $$route: { require: () => ({ route: userRoute }) },
      $component: {
        require: () => ({
          default: () => {
            const [params] = userRoute.useParams();
            const navigate = useNav();
            navFn = (id: number, tab: string) =>
              navigate("/users/:id", { params: { id }, search: { tab } });
            return (
              <Show when={params()}>
                {(valid) => <div>User #{valid().id}</div>}
              </Show>
            );
          },
        }),
      },
    },
  ];
  const { Router, useNavigate: useNav } = createRouter<typeof spec>({
    history: memoryHistory("/users/1?tab=overview"),
    routes: interceptFileRoutes(manifest),
  });
  const container = makeContainer();
  const dispose = render(() => <Router>{(props) => props.children}</Router>, container);
  for (let i = 0; i < 200; i++) {
    navFn((i % 50) + 1, "w");
    await flushMicrotasks();
  }
  for (let i = 0; i < iterations; i++) {
    navFn((i % 500) + 1, `s${i % 10}`);
    await flushMicrotasks();
  }
  dispose();
}
