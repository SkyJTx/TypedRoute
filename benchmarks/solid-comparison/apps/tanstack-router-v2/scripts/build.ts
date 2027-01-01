/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "vite";
import solid from "@solidjs/vite-plugin";
import { generateRouteSpecs } from "../../../fixtures/route-specs";

const appRoot = resolve(import.meta.dir, "..");
const distDir = resolve(appRoot, "dist");
const generatedDir = resolve(appRoot, ".generated-bundle-routes");

function generateLazyRouteModules() {
  rmSync(generatedDir, { recursive: true, force: true });
  mkdirSync(generatedDir, { recursive: true });
  const specs = generateRouteSpecs(50);

  for (const spec of specs) {
    const filePath = resolve(generatedDir, `${spec.id}.tsx`);
    if (spec.id === "usersDetail") {
      writeFileSync(
        filePath,
        `import { useParams, useSearch } from "@tanstack/solid-router";\nexport default function Route_usersDetail() {\n  const params = useParams({ strict: false });\n  const search = useSearch({ strict: false });\n  return <div id="user-view">User #{String((params() as any).id ?? "")} ({String((search() as any).tab ?? "overview")})</div>;\n}\n`,
      );
      continue;
    }
    writeFileSync(
      filePath,
      `export default function Route_${spec.id}() {\n  return <div>Route ${spec.id} (${spec.pattern})</div>;\n}\n`,
    );
  }

  const routeDefs = specs
    .map((spec) => {
      const parseFields = [
        ...spec.numberParams.map((p) => `${p}: Number(raw.${p})`),
        ...spec.stringParams.map((p) => `${p}: raw.${p}`),
      ].join(", ");
      const stringifyFields = [
        ...spec.numberParams.map((p) => `${p}: String(parsed.${p})`),
        ...spec.stringParams.map((p) => `${p}: parsed.${p}`),
      ].join(", ");
      const paramsOpt =
        spec.numberParams.length > 0
          ? `params: { parse: (raw: any) => ({ ${parseFields} }), stringify: (parsed: any) => ({ ${stringifyFields} }) }, `
          : "";
      const searchOpt = spec.hasSearch
        ? `validateSearch: v.object({ tab: v.optional(v.string(), "overview"), page: v.optional(v.number(), 1) }), `
        : "";
      return `const r_${spec.id} = createRoute({ getParentRoute: () => rootRoute, path: ${JSON.stringify(spec.tanstackPattern)}, ${paramsOpt}${searchOpt}component: lazyRouteComponent(() => import("./${spec.id}")) });`;
    })
    .join("\n");

  const childrenList = specs.map((spec) => `r_${spec.id}`).join(", ");

  writeFileSync(
    resolve(generatedDir, "manifest.tsx"),
    `import { Outlet, createRootRoute, createRoute, lazyRouteComponent } from "@tanstack/solid-router";\nimport * as v from "valibot";\n\nconst rootRoute = createRootRoute({ component: () => <Outlet /> });\n\n${routeDefs}\n\nexport const routeTree = rootRoute.addChildren([${childrenList}]);\n`,
  );
}

rmSync(distDir, { recursive: true, force: true });
generateLazyRouteModules();

// 1. Client DOM benchmark library bundle
await build({
  root: appRoot,
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: false, extensions: [".jsx", ".tsx"] })],
  resolve: {
    conditions: ["browser", "solid", "module", "default"],
    dedupe: ["solid-js", "@solidjs/web", "@tanstack/solid-router"],
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: resolve(distDir, "client-bench"),
    emptyOutDir: true,
    target: "esnext",
    minify: true,
    lib: {
      entry: resolve(appRoot, "src/client-bench.tsx"),
      formats: ["es"],
      fileName: () => "client-bench.js",
    },
    rollupOptions: {
      external: [],
    },
  },
});

// 2. SSR server bundle
await build({
  root: appRoot,
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: true, extensions: [".jsx", ".tsx"] })],
  resolve: {
    dedupe: ["solid-js", "@solidjs/web", "@tanstack/solid-router"],
  },
  ssr: {
    noExternal: true,
  },
  build: {
    outDir: resolve(distDir, "server"),
    emptyOutDir: true,
    target: "esnext",
    minify: false,
    ssr: resolve(appRoot, "src/ssr-entry.tsx"),
    rollupOptions: {
      output: {
        entryFileNames: "ssr-entry.js",
        format: "es",
      },
    },
  },
});

// 2b. SSR-safe router core API bundle (avoids dist/esm precompiled template() in pure-JS Bun workers)
await build({
  root: appRoot,
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: true, extensions: [".jsx", ".tsx"] })],
  resolve: {
    dedupe: ["solid-js", "@solidjs/web", "@tanstack/solid-router"],
  },
  ssr: {
    noExternal: true,
  },
  build: {
    outDir: resolve(distDir, "server"),
    emptyOutDir: false,
    target: "esnext",
    minify: false,
    ssr: resolve(appRoot, "src/router-api.ts"),
    rollupOptions: {
      output: {
        entryFileNames: "router-api.js",
        format: "es",
      },
    },
  },
});

// 3. Minimal production SPA bundle
await build({
  root: resolve(appRoot, "src/bundle/minimal"),
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: false, extensions: [".jsx", ".tsx"] })],
  resolve: {
    dedupe: ["solid-js", "@solidjs/web", "@tanstack/solid-router"],
  },
  build: {
    outDir: resolve(distDir, "bundle-minimal"),
    emptyOutDir: true,
    target: "esnext",
    minify: true,
  },
});

// 4. Full production SPA bundle
await build({
  root: resolve(appRoot, "src/bundle/full"),
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: false, extensions: [".jsx", ".tsx"] })],
  resolve: {
    dedupe: ["solid-js", "@solidjs/web", "@tanstack/solid-router"],
  },
  build: {
    outDir: resolve(distDir, "bundle-full"),
    emptyOutDir: true,
    target: "esnext",
    minify: true,
  },
});

writeFileSync(
  resolve(distDir, "client-bench/client-bench.d.ts"),
  `export function runClientBenchmarks(): Promise<import("../../src/client-bench").ClientBenchOutput>;\nexport function runMemoryNavigations(iterations: number): Promise<void>;\n`,
);
writeFileSync(
  resolve(distDir, "server/ssr-entry.d.ts"),
  `export const asyncApiLabel: string;\nexport function renderPageSync(url: string, mode?: "raw" | "validated"): Promise<string>;\nexport function renderPageAsync(url: string, mode?: "raw" | "validated"): Promise<string>;\nexport function runSsrPreflight(mode?: "raw" | "validated"): Promise<void>;\n`,
);
writeFileSync(
  resolve(distDir, "server/router-api.d.ts"),
  `export { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/solid-router";\n`,
);

console.log("[tanstack-router-v2] All 4 Vite targets built successfully.");
