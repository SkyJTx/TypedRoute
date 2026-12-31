/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { For, createEffect, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import {
  Link,
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/solid-router";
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

  const makeLinkRouter = (ids: number[]) => {
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const usersRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/users/$id",
      params: {
        parse: (raw) => ({ id: parseStrictInt(raw.id) }),
        stringify: ({ id }) => ({ id: String(id) }),
      },
      validateSearch: userSearchSchema,
      component: () => (
        <nav>
          <For each={ids}>
            {(id) => (
              <Link to="/users/$id" params={{ id }} search={{ tab: "overview" }}>
                User {id}
              </Link>
            )}
          </For>
        </nav>
      ),
    });
    const history = createMemoryHistory({ initialEntries: ["/users/1?tab=overview"] });
    const router = createRouter({
      routeTree: rootRoute.addChildren([usersRoute]),
      history,
    });
    return { router, history };
  };

  // 1. Mount 100 links
  const runMount100 = async () => {
    const { router, history } = makeLinkRouter(ids100);
    await router.load();
    const container = makeContainer();
    const t0 = performance.now();
    const dispose = render(() => <RouterProvider router={router} />, container);
    const t1 = performance.now();
    if (container.querySelectorAll("a").length !== 100) {
      throw new Error(`Expected 100 links, got ${container.querySelectorAll("a").length}`);
    }
    dispose();
    history.destroy();
    return t1 - t0;
  };

  await runMount100();
  const mount100LinksMs = await runMount100();

  // 2. Mount 1000 links & Active-state navigation
  const activeBundle = makeLinkRouter(ids1000);
  await activeBundle.router.load();
  const activeContainer = makeContainer();
  const t1000Start = performance.now();
  const disposeActive = render(() => <RouterProvider router={activeBundle.router} />, activeContainer);
  const mount1000LinksMs = performance.now() - t1000Start;
  if (activeContainer.querySelectorAll("a").length !== 1000) {
    throw new Error(`Expected 1000 links, got ${activeContainer.querySelectorAll("a").length}`);
  }

  const tActiveStart = performance.now();
  for (let i = 1; i <= 50; i++) {
    await activeBundle.router.navigate({
      to: "/users/$id",
      params: { id: (i % 1000) + 1 },
      search: { tab: "overview" },
    });
  }
  const activeStateNavMsPerNav = (performance.now() - tActiveStart) / 50;
  disposeActive();
  activeBundle.history.destroy();

  // 3. Navigation, Isolation & Recovery
  let lastRenderedText = "";
  const [mountSnapshot] = createSignal(0);

  const navRoot = createRootRoute({ component: () => <Outlet /> });
  const homeRoute = createRoute({
    getParentRoute: () => navRoot,
    path: "/",
    component: () => <div id="view">Home</div>,
  });
  const usersNewRoute = createRoute({
    getParentRoute: () => navRoot,
    path: "/users/new",
    component: () => <div id="view">Create New User</div>,
  });
  const userDetailRoute = createRoute({
    getParentRoute: () => navRoot,
    path: "/users/$id",
    params: {
      parse: (raw) => {
        paramsValidatorCalls++;
        return { id: parseStrictInt(raw.id) };
      },
      stringify: ({ id }) => ({ id: String(id) }),
    },
    validateSearch: userSearchSchema,
    errorComponent: ({ error }) => <div id="view">Invalid User ID: {error.message}</div>,
    component: () => {
      userMountCount++;
      const params = userDetailRoute.useParams();
      const search = userDetailRoute.useSearch();
      createEffect(
        () => `${params().id}:${search().tab}`,
        (val) => {
          lastRenderedText = val;
        },
      );
      return (
        <div id="view">
          User #{params().id} ({search().tab}) {mountSnapshot()}
        </div>
      );
    },
  });
  const issueRoute = createRoute({
    getParentRoute: () => navRoot,
    path: "/orgs/$orgId/projects/$projectId/issues/$issueId",
    params: {
      parse: (raw) => ({
        orgId: raw.orgId,
        projectId: raw.projectId,
        issueId: parseStrictInt(raw.issueId),
      }),
      stringify: (p) => ({
        orgId: p.orgId,
        projectId: p.projectId,
        issueId: String(p.issueId),
      }),
    },
    component: () => {
      const params = issueRoute.useParams();
      return (
        <div id="view">
          Issue #{params().issueId} {params().orgId}/{params().projectId}
        </div>
      );
    },
  });

  const navHistory = createMemoryHistory({ initialEntries: ["/users/1?tab=init"] });
  const navRouter = createRouter({
    routeTree: navRoot.addChildren([homeRoute, usersNewRoute, userDetailRoute, issueRoute]),
    history: navHistory,
  });
  await navRouter.load();

  const navContainer = makeContainer();
  const disposeNav = render(() => <RouterProvider router={navRouter} />, navContainer);
  await flushMicrotasks();

  // Warmup
  for (let i = 1; i <= 5; i++) {
    await navRouter.navigate({ to: "/users/$id", params: { id: i }, search: { tab: "init" } });
  }

  // Same-route param updates (100 navs)
  const mountsBeforeParam = userMountCount;
  const tParamStart = performance.now();
  for (let i = 1; i <= 100; i++) {
    await navRouter.navigate({ to: "/users/$id", params: { id: i }, search: { tab: "init" } });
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
    await navRouter.navigate({ to: "/users/$id", params: { id: 100 }, search: { tab: `t${i}` } });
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
    await navRouter.navigate({ to: "/" });
    await navRouter.navigate({
      to: "/orgs/$orgId/projects/$projectId/issues/$issueId",
      params: { orgId: "acme", projectId: "web", issueId: 1024 },
    });
    await navRouter.navigate({ to: "/users/new" });
    await navRouter.navigate({ to: "/users/$id", params: { id: 42 }, search: { tab: "settings" } });
  }
  const crossLayoutUsPerNav = ((performance.now() - tCrossStart) * 1000) / 100;

  // Error recovery: valid -> invalid -> valid (50 cycles)
  const mountsBeforeErr = userMountCount;
  const tErrStart = performance.now();
  for (let i = 0; i < 50; i++) {
    await navRouter.navigate({ to: "/users/$id", params: { id: 42 }, search: { tab: "ok" } });
    await navRouter.navigate({ href: "/users/invalid?tab=ok" } as any);
    await navRouter.navigate({ to: "/users/$id", params: { id: 99 }, search: { tab: "ok" } });
  }
  const errorRecoveryUsPerCycle = ((performance.now() - tErrStart) * 1000) / 50;
  const errorRecoveryMountCount = userMountCount - mountsBeforeErr;
  if (!navContainer.textContent?.includes("99")) {
    throw new Error(`Error recovery did not return to user 99: ${navContainer.textContent}`);
  }

  disposeNav();
  navHistory.destroy();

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
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const userRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/users/$id",
    params: {
      parse: (raw) => ({ id: parseStrictInt(raw.id) }),
      stringify: ({ id }) => ({ id: String(id) }),
    },
    validateSearch: v.object({ tab: v.optional(v.string(), "overview") }),
    component: () => {
      const params = userRoute.useParams();
      return <div>User #{params().id}</div>;
    },
  });
  const history = createMemoryHistory({ initialEntries: ["/users/1?tab=overview"] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([userRoute]),
    history,
  });
  await router.load();
  const container = makeContainer();
  const dispose = render(() => <RouterProvider router={router} />, container);
  for (let i = 0; i < 200; i++) {
    await router.navigate({ to: "/users/$id", params: { id: (i % 50) + 1 }, search: { tab: "w" } });
  }
  for (let i = 0; i < iterations; i++) {
    await router.navigate({
      to: "/users/$id",
      params: { id: (i % 500) + 1 },
      search: { tab: `s${i % 10}` },
    });
  }
  dispose();
  history.destroy();
}
