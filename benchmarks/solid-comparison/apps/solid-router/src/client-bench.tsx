/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { For, Show, createEffect, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import {
  createRouter,
  defineRoutes,
  int,
  memoryHistory,
  useNavigate,
  useParams,
  useSearchParams,
} from "@solidjs/router";
import * as v from "valibot";
import { parseStrictInt } from "../../../fixtures/payloads";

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

  const userSearchSchema = v.object({
    tab: v.pipe(
      v.optional(v.string(), "overview"),
      v.transform((val) => {
        searchValidatorCalls++;
        return val;
      }),
    ),
  });

  const ids100 = Array.from({ length: 100 }, (_, i) => i + 1);
  const ids1000 = Array.from({ length: 1000 }, (_, i) => i + 1);

  const trackedInt = Object.assign(
    (s: string) => {
      paramsValidatorCalls++;
      return int(s);
    },
    int,
  );

  // 1. Mount 100 links
  const mount100 = async () => {
    const history = memoryHistory("/users/1?tab=overview");
    const Router = createRouter({
      history,
      routes: defineRoutes([
        {
          path: "/users/:id",
          matchFilters: { id: int },
          search: userSearchSchema,
          component: () => (
            <nav>
              <For each={ids100}>
                {(id) => <a href={Router.paths.users(id)({ tab: "overview" })}>User {id}</a>}
              </For>
            </nav>
          ),
        },
      ]),
    });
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

  // Warmup
  await mount100();
  const mount100LinksMs = await mount100();

  // 2. Mount 1000 links & Active-state navigation
  let navFn!: (to: string) => void;
  const activeHistory = memoryHistory("/users/1?tab=overview");
  const ActiveRouter = createRouter({
    history: activeHistory,
    routes: defineRoutes([
      {
        path: "/users/:id",
        matchFilters: { id: int },
        search: userSearchSchema,
        component: () => {
          navFn = useNavigate();
          return (
            <nav>
              <For each={ids1000}>
                {(id) => <a href={ActiveRouter.paths.users(id)({ tab: "overview" })}>User {id}</a>}
              </For>
            </nav>
          );
        },
      },
    ]),
  });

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
  let nav!: (to: string) => void;
  let lastRenderedText = "";
  const [mountSnapshot] = createSignal(0);

  const navHistory = memoryHistory("/users/1?tab=init");
  const NavRouter = createRouter({
    history: navHistory,
    routes: defineRoutes([
      {
        path: "/",
        component: () => {
          nav = useNavigate();
          return <div id="view">Home</div>;
        },
      },
      {
        path: "/users/new",
        component: () => {
          nav = useNavigate();
          return <div id="view">Create New User</div>;
        },
      },
      {
        path: "/users/:id",
        matchFilters: { id: trackedInt as typeof int },
        search: userSearchSchema,
        component: () => {
          userMountCount++;
          nav = useNavigate();
          const params = useParams<{ id: string }>();
          const [search] = useSearchParams(NavRouter.paths.users(1));
          createEffect(
            () => `${params.id}:${search.tab}`,
            (val) => {
              lastRenderedText = val;
            },
          );
          return (
            <div id="view">
              User #{params.id} ({search.tab}) {mountSnapshot()}
            </div>
          );
        },
      },
      {
        path: "/orgs/:orgId/projects/:projectId/issues/:issueId",
        matchFilters: { issueId: int },
        component: () => {
          nav = useNavigate();
          const params = useParams<{ orgId: string; projectId: string; issueId: string }>();
          return (
            <div id="view">
              Issue #{params.issueId} {params.orgId}/{params.projectId}
            </div>
          );
        },
      },
      {
        path: "/*rest",
        component: () => {
          nav = useNavigate();
          return <div id="view">Invalid User ID</div>;
        },
      },
    ]),
  });

  const navContainer = makeContainer();
  const disposeNav = render(() => <NavRouter>{(props) => props.children}</NavRouter>, navContainer);
  await flushMicrotasks();

  // Warmup
  for (let i = 1; i <= 5; i++) {
    nav(`/users/${i}?tab=init`);
    await flushMicrotasks();
  }

  // Same-route param updates (100 navs)
  const mountsBeforeParam = userMountCount;
  const tParamStart = performance.now();
  for (let i = 1; i <= 100; i++) {
    nav(`/users/${i}?tab=init`);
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
    nav(`/users/100?tab=t${i}`);
    await flushMicrotasks();
  }
  const searchOnlyUsPerNav = ((performance.now() - tSearchStart) * 1000) / 100;
  const searchOnlyParamsValidatorCalls = paramsValidatorCalls;
  const searchOnlySearchValidatorCalls = searchValidatorCalls;
  if (!navContainer.textContent?.includes("t100")) {
    throw new Error(`Expected DOM to contain t100, got ${navContainer.textContent}`);
  }

  // Cross-layout navigation (100 navs = 25 cycles of 4)
  const tCrossStart = performance.now();
  for (let i = 0; i < 25; i++) {
    nav("/");
    await flushMicrotasks();
    nav("/orgs/acme/projects/web/issues/1024");
    await flushMicrotasks();
    nav("/users/new");
    await flushMicrotasks();
    nav("/users/42?tab=settings");
    await flushMicrotasks();
  }
  const crossLayoutUsPerNav = ((performance.now() - tCrossStart) * 1000) / 100;

  // Error recovery: valid -> invalid -> valid (50 cycles)
  const mountsBeforeErr = userMountCount;
  const tErrStart = performance.now();
  for (let i = 0; i < 50; i++) {
    nav("/users/42?tab=ok");
    await flushMicrotasks();
    nav("/users/invalid?tab=ok");
    await flushMicrotasks();
    nav("/users/99?tab=ok");
    await flushMicrotasks();
  }
  const errorRecoveryUsPerCycle = ((performance.now() - tErrStart) * 1000) / 50;
  const errorRecoveryMountCount = userMountCount - mountsBeforeErr;

  // Verify numeric parsing parity
  const parsed = parseStrictInt("99");
  if (parsed !== 99 || !navContainer.textContent?.includes("99")) {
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
  let nav!: (to: string) => void;
  const history = memoryHistory("/users/1?tab=overview");
  const Router = createRouter({
    history,
    routes: defineRoutes([
      { path: "/", component: () => { nav = useNavigate(); return <div>Home</div>; } },
      {
        path: "/users/:id",
        matchFilters: { id: int },
        component: () => {
          nav = useNavigate();
          const params = useParams<{ id: string }>();
          return (
            <Show when={params.id}>
              <div>User #{params.id}</div>
            </Show>
          );
        },
      },
    ]),
  });

  const container = makeContainer();
  const dispose = render(() => <Router>{(props) => props.children}</Router>, container);
  for (let i = 0; i < 200; i++) {
    nav(`/users/${(i % 50) + 1}?tab=w`);
    await flushMicrotasks();
  }
  for (let i = 0; i < iterations; i++) {
    nav(`/users/${(i % 500) + 1}?tab=s${i % 10}`);
    await flushMicrotasks();
  }
  dispose();
}
