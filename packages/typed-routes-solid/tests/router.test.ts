/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, it, expect } from "vitest";
import { createComponent, createSignal, Show, type Component } from "solid-js";
import { render } from "@solidjs/testing-library";
import { createRouter as createSolidRouter, int, memoryHistory, type RouteDefinition } from "@solidjs/router";
import * as v from "valibot";
import { createRouter } from "~/router/create-router";
import { defineRoute } from "~/router/define-route";
import { Link } from "~/components/link";
import { attachActiveLink } from "~/components/active-links";

describe("Router, Link, and useNavigate API (Local & Cross-App)", () => {
  const mockManifest = [
    {
      path: "/",
      page: true,
    },
    {
      path: "/users/:id",
      page: true,
    },
  ] as const;

  const adminManifest = [
    {
      path: "/",
      page: true,
    },
    {
      path: "/audit/:reportId",
      page: true,
    },
  ] as const;

  type AppRegistry = {
    admin: typeof adminManifest;
  };

  it("creates router instance exposing Link, useNavigate, and unified local + cross-app paths.build", () => {
    const router = createRouter<typeof mockManifest, AppRegistry>({
      routes: [
        { path: "/", component: () => "Home" },
        { path: "/users/:id", component: () => "User" },
      ],
      apps: {
        admin: { baseUrl: "https://admin.example.com" },
      },
    });

    expect(router.Router).toBeDefined();
    expect(router.Link).toBeDefined();
    expect(router.useNavigate).toBeDefined();
    expect(router.paths.build("/users/:id", { params: { id: 42 } })).toBe("/users/42");
    expect(
      router.paths.build("admin", "/audit/:reportId", {
        params: { reportId: "rep-9" },
        search: { format: "pdf" },
      }),
    ).toBe("https://admin.example.com/audit/rep-9?format=pdf");
  });

  it("builds href with params and search options in Link without casts", () => {
    const element = Link<typeof mockManifest, "/users/:id">({
      to: "/users/:id",
      params: { id: "100" },
      search: { tab: "details" },
      class: "custom-class",
    });

    expect(element).toBeDefined();
  });

  it("enforces required params at compile time on paths.build, useNavigate, and Link", () => {
    const userRoute = defineRoute({
      params: v.object({ id: v.number() }),
      search: v.object({ tab: v.optional(v.string(), "overview") }),
    });
    const typedManifest = [
      { path: "/", page: true },
      { path: "/optional/:optId?", page: true },
      { path: "/users/:id", page: true, $$route: { require: () => ({ route: userRoute }) } },
    ] as const;

    const router = createRouter<typeof typedManifest, AppRegistry>({
      routes: [
        { path: "/", component: () => "Home" },
        { path: "/users/:id", component: () => "User" },
      ],
      apps: {
        admin: { baseUrl: "https://admin.example.com" },
      },
    });

    expect(router.paths.build("/")).toBe("/");
    expect(router.paths.build("/optional/:optId?")).toBe("/optional");

    const _compileChecks = () => {
      // @ts-expect-error missing required param on paths.build (local)
      router.paths.build("/users/:id");
      // @ts-expect-error missing required param on paths.build (cross-app)
      router.paths.build("admin", "/audit/:reportId");

      const nav = router.useNavigate();
      nav("/");
      nav("/optional/:optId?");
      // @ts-expect-error missing required param on useNavigate (local)
      nav("/users/:id");
      // @ts-expect-error missing required param on useNavigate (cross-app)
      nav("admin", "/audit/:reportId");

      // @ts-expect-error missing required param on Link
      router.Link({ to: "/users/:id" });
    };
    expect(typeof _compileChecks).toBe("function");
  });

  it("renders Link anchors via direct Solid 2 primitives with attributes and children", () => {
    const { container } = render(() =>
      Link<typeof mockManifest, "/users/:id">({
        to: "/users/:id",
        params: { id: 42 },
        search: { tab: "settings" },
        class: "nav-link",
        target: "_blank",
        children: "User 42",
      }),
    );
    const anchor = container.querySelector("a");
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute("href")).toBe("/users/42?tab=settings");
    expect(anchor?.getAttribute("class")).toBe("nav-link");
    expect(anchor?.getAttribute("target")).toBe("_blank");
    expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(anchor?.textContent).toBe("User 42");
  });

  it("matches @solidjs/router exactly across static, dynamic, filtered, optional, splat, nested, base, and 250-route trees", () => {
    const complexRoutes: RouteDefinition[] = [
      { path: "/", info: { name: "home" }, component: () => null },
      { path: "/users/new", info: { name: "users-new" }, component: () => null },
      {
        path: "/users/:id",
        matchFilters: { id: int },
        info: { name: "user-int" },
        component: () => null,
      },
      {
        path: "/users/:slug",
        matchFilters: { slug: /^[a-z-]+$/ },
        info: { name: "user-slug" },
        component: () => null,
      },
      {
        path: "/docs/:lang?/guide",
        info: { name: "docs-guide" },
        component: () => null,
      },
      {
        path: "/filter/:env",
        matchFilters: { env: ["dev", "prod"] },
        info: { name: "env" },
        component: () => null,
      },
      {
        path: "/orgs/:orgId",
        info: { layout: true },
        children: [
          {
            path: "/projects/:projectId",
            info: { section: "project" },
            children: [
              {
                path: "/issues/:issueId",
                matchFilters: { issueId: int },
                info: { leaf: "issue" },
                component: () => null,
              },
              { path: "/settings", info: { leaf: "settings" }, component: () => null },
            ],
          },
        ],
      },
      { path: "/files/*rest", info: { name: "files" }, component: () => null },
      { path: "/unnamed/*", info: { name: "unnamed" }, component: () => null },
      { path: "/*fallback", info: { name: "fallback" }, component: () => null },
    ];

    const fast = createRouter<typeof mockManifest>({ routes: complexRoutes });
    const native = createSolidRouter({ routes: complexRoutes });

    const testUrls = [
      "/",
      "/users/new",
      "/Users/NEW/",
      "/users/42",
      "/users/42?tab=profile#bio",
      "/users/alice-smith",
      "/users/BAD_USER",
      "/users/hello%20world",
      "/docs/guide",
      "/docs/en/guide",
      "/filter/prod",
      "/filter/staging",
      "/orgs/Acme/projects/Web/issues/1024",
      "/orgs/Acme/projects/Web/settings",
      "/orgs/Acme/projects/Web/issues/not-int",
      "/files",
      "/files/a/b%20c/d.txt",
      "/unnamed/x/y",
      "/foo//bar",
      "/nonexistent/path/404",
    ];

    for (const url of testUrls) {
      expect(fast.match(url)).toEqual(native.match(url));
    }

    // base + transformUrl parity
    const baseOpts = {
      routes: complexRoutes,
      base: "/app",
      transformUrl: (u: string) => u.replace(/\/legacy/, ""),
    };
    const fastBase = createRouter<typeof mockManifest>(baseOpts);
    const nativeBase = createSolidRouter(baseOpts);
    for (const url of ["/app", "/app/users/new", "/app/legacy/users/42", "/other"]) {
      expect(fastBase.match(url)).toEqual(nativeBase.match(url));
    }

    // Lazy children fallback parity
    const lazyRoutes: RouteDefinition[] = [
      { path: "/", component: () => null },
      {
        path: "/lazy",
        children: () => Promise.resolve([{ path: "/child", component: () => null }]),
      },
    ];
    const fastLazy = createRouter<typeof mockManifest>({ routes: lazyRoutes });
    const nativeLazy = createSolidRouter({ routes: lazyRoutes });
    expect(fastLazy.match("/lazy/child")).toEqual(nativeLazy.match("/lazy/child"));

    // 250-route parity check
    const bigRoutes: RouteDefinition[] = Array.from({ length: 250 }, (_, i): RouteDefinition =>
      i % 4 === 0
        ? { path: `/domain-${i}/items/:id`, matchFilters: { id: int }, component: () => null }
        : i % 4 === 1
          ? { path: `/domain-${i}/items/new`, component: () => null }
          : { path: `/domain-${i}/page`, component: () => null },
    );
    const fastBig = createRouter<typeof mockManifest>({ routes: bigRoutes });
    const nativeBig = createSolidRouter({ routes: bigRoutes });
    for (const url of [
      "/domain-0/items/42",
      "/domain-1/items/new",
      "/domain-249/items/new",
      "/domain-246/page",
      "/missing/route/404",
    ]) {
      expect(fastBig.match(url)).toEqual(nativeBig.match(url));
    }
  });

  it("tracks data-active and aria-current via keyed pathname-prefix index with exact/prefix, query order, authored preservation, base, external, reactive href, and ref-counted cleanup", async () => {
    const flushNav = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    const appManifest = [
      { path: "/", page: true },
      { path: "/users", page: true },
      { path: "/users2", page: true },
      { path: "/users/:id", page: true },
      { path: "/items", page: true },
    ] as const;

    let nav!: (to: string, opts?: { params?: Record<string, unknown>; search?: Record<string, unknown> }) => void;
    const [showFirst, setShowFirst] = createSignal(true);
    const [dynamicId, setDynamicId] = createSignal(1);

    const history = memoryHistory("/users/42?b=2&a=1");
    const { Router, Link: AppLink, useNavigate } = createRouter<typeof appManifest, AppRegistry>({
      history,
      apps: { admin: { baseUrl: "https://admin.example.com" } },
      routes: [
        { path: "/", component: () => "Home" },
        { path: "/users", component: () => "Users" },
        { path: "/users2", component: () => "Users2" },
        { path: "/users/:id", component: () => "UserDetail" },
        { path: "/items", component: () => "Items" },
      ],
    });

    const makeLink = (
      Comp: unknown,
      props: Record<string, unknown>,
    ) => createComponent(Comp as Component<Record<string, unknown>>, props);

    const { container, unmount } = render(() =>
      Router({
        children: (props) => {
          nav = useNavigate() as unknown as typeof nav;
          const authoredEl = document.createElement("a");
          authoredEl.setAttribute("href", "/users/42?a=1&b=2");
          authoredEl.setAttribute("aria-current", "step");
          const authoredHandle = attachActiveLink(authoredEl);
          authoredHandle?.update("/users/42?a=1&b=2", undefined, undefined);

          const dlEl = document.createElement("a");
          dlEl.setAttribute("href", "/users/42?a=1&b=2");
          dlEl.setAttribute("download", "");
          const dlHandle = attachActiveLink(dlEl);
          dlHandle?.update("/users/42?a=1&b=2", undefined, undefined);

          const navEl = document.createElement("nav");
          navEl.append(authoredEl, dlEl);

          return [
            makeLink(Show, {
              get when() {
                return showFirst();
              },
              get children() {
                return makeLink(AppLink, { to: "/", children: "Home" });
              },
            }),
            makeLink(AppLink, { to: "/users", children: "Users" }),
            makeLink(AppLink, { to: "/users2", children: "Users2" }),
            makeLink(AppLink, {
              to: "/users/:id",
              params: { id: 42 },
              search: { a: 1, b: 2 },
              children: "U42",
            }),
            makeLink(AppLink, {
              to: "/users/:id",
              get params() {
                return { id: dynamicId() };
              },
              children: "Dyn",
            }),
            navEl,
            makeLink(AppLink, {
              to: "/users/:id",
              params: { id: 42 },
              target: "_blank",
              children: "ExtTarget",
            }),
            makeLink(AppLink, {
              to: "/users/:id",
              params: { id: 42 },
              rel: "external",
              children: "ExtRel",
            }),
            makeLink(AppLink, {
              app: "admin",
              to: "/audit/:reportId",
              params: { reportId: "r1" },
              children: "Cross",
            }),
            props.children,
          ];
        },
      }),
    );

    const byText = (label: string) =>
      Array.from(container.querySelectorAll("a")).find((a) => a.textContent === label)!;
    const authoredAnchor = container.querySelector('a[aria-current="step"]')!;
    const dlAnchor = container.querySelector("a[download]")!;

    expect(byText("Home").hasAttribute("data-active")).toBe(false);
    expect(byText("Users").hasAttribute("data-active")).toBe(true);
    expect(byText("Users").getAttribute("aria-current")).toBeNull();
    expect(byText("Users2").hasAttribute("data-active")).toBe(false);
    expect(byText("U42").hasAttribute("data-active")).toBe(true);
    expect(byText("U42").getAttribute("aria-current")).toBe("page");
    expect(byText("Dyn").hasAttribute("data-active")).toBe(false);
    expect(authoredAnchor.getAttribute("aria-current")).toBe("step");
    expect(dlAnchor.hasAttribute("data-active")).toBe(false);
    expect(byText("ExtTarget").hasAttribute("data-active")).toBe(false);
    expect(byText("ExtRel").hasAttribute("data-active")).toBe(false);
    expect(byText("Cross").hasAttribute("data-active")).toBe(false);

    // Reactive params update moves link into the active bucket
    setDynamicId(42);
    await flushNav();
    expect(byText("Dyn").hasAttribute("data-active")).toBe(true);
    expect(byText("Dyn").getAttribute("aria-current")).toBeNull();

    // Unmounting the first mounted Link must NOT dispose the shared router index
    setShowFirst(false);
    await flushNav();

    // Navigate to /users2 — /users prefix must NOT match /users2
    nav("/users2");
    await flushNav();
    expect(byText("Users").hasAttribute("data-active")).toBe(false);
    expect(byText("Users2").hasAttribute("data-active")).toBe(true);
    expect(byText("Users2").getAttribute("aria-current")).toBe("page");
    expect(byText("U42").hasAttribute("data-active")).toBe(false);
    expect(byText("U42").getAttribute("aria-current")).toBeNull();
    expect(byText("Dyn").hasAttribute("data-active")).toBe(false);
    expect(authoredAnchor.getAttribute("aria-current")).toBe("step");

    // Navigate to /items — clears /users2
    nav("/items");
    await flushNav();
    expect(byText("Users2").hasAttribute("data-active")).toBe(false);
    expect(byText("Users2").getAttribute("aria-current")).toBeNull();

    unmount();

    // Base path exact-only root & out-of-base exclusion
    const baseManifest = [
      { path: "/app", page: true },
      { path: "/app/users", page: true },
      { path: "/other", page: true },
    ] as const;
    const baseHistory = memoryHistory("/app");
    const { Router: BaseRouter, Link: BaseLink } = createRouter<typeof baseManifest>({
      history: baseHistory,
      base: "/app",
      routes: [
        { path: "/", component: () => "AppHome" },
        { path: "/users", component: () => "AppUsers" },
      ],
    });
    const baseRender = render(() =>
      BaseRouter({
        children: (props) => [
          makeLink(BaseLink, { to: "/app", children: "AppHome" }),
          makeLink(BaseLink, { to: "/app/users", children: "AppUsers" }),
          makeLink(BaseLink, { to: "/other", children: "Out" }),
          props.children,
        ],
      }),
    );
    const baseByText = (label: string) =>
      Array.from(baseRender.container.querySelectorAll("a")).find((a) => a.textContent === label)!;
    expect(baseByText("AppHome").hasAttribute("data-active")).toBe(true);
    expect(baseByText("AppHome").getAttribute("aria-current")).toBe("page");
    expect(baseByText("Out").hasAttribute("data-active")).toBe(false);
    baseHistory.set({ value: "/app/users" });
    await flushNav();
    expect(baseByText("AppHome").hasAttribute("data-active")).toBe(false);
    expect(baseByText("AppUsers").hasAttribute("data-active")).toBe(true);
    expect(baseByText("Out").hasAttribute("data-active")).toBe(false);
    baseRender.unmount();

    // Custom `links` option falls back cleanly to claimElement without throwing
    const customHistory = memoryHistory("/");
    const { Router: CustomRouter, Link: CustomLink } = createRouter<typeof baseManifest>({
      history: customHistory,
      links: () => ({ track: () => false, pending: () => false }),
      routes: [{ path: "/", component: () => "Home" }],
    });
    const customRender = render(() =>
      CustomRouter({
        children: (props) => [
          makeLink(CustomLink, { to: "/app", children: "Custom" }),
          props.children,
        ],
      }),
    );
    expect(customRender.container.querySelector("a")?.getAttribute("href")).toBe("/app");
    customRender.unmount();
  });
});
