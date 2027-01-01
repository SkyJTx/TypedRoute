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
        `import { useParams, useSearchParams } from "@solidjs/router";\nexport default function Route_usersDetail() {\n  const params = useParams<{ id: string }>();\n  const [search] = useSearchParams();\n  return <div id="user-view">User #{params.id} ({String(search.tab ?? "overview")})</div>;\n}\n`,
      );
      continue;
    }
    writeFileSync(
      filePath,
      `export default function Route_${spec.id}() {\n  return <div>Route ${spec.id} (${spec.pattern})</div>;\n}\n`,
    );
  }

  const imports = specs
    .map((spec) => {
      const hasNumParam = spec.numberParams.length > 0;
      const filters = hasNumParam
        ? `matchFilters: { ${spec.numberParams.map((p) => `${p}: int`).join(", ")} }, `
        : "";
      const search = spec.hasSearch
        ? `search: v.object({ tab: v.optional(v.string(), "overview"), page: v.optional(v.pipe(v.unknown(), v.transform(Number), v.number()), 1) }), `
        : "";
      return `  { path: ${JSON.stringify(spec.pattern)}, ${filters}${search}component: lazy(() => import("./${spec.id}")) },`;
    })
    .join("\n");

  writeFileSync(
    resolve(generatedDir, "manifest.tsx"),
    `import { lazy } from "solid-js";\nimport { defineRoutes, int } from "@solidjs/router";\nimport * as v from "valibot";\n\nexport const fullRoutes = defineRoutes([\n${imports}\n]);\n`,
  );
}

rmSync(distDir, { recursive: true, force: true });
generateLazyRouteModules();

// 1. Client DOM benchmark library bundle (compiled under browser + solid conditions)
await build({
  root: appRoot,
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: false, extensions: [".jsx", ".tsx"] })],
  resolve: {
    conditions: ["browser", "solid", "module", "default"],
    dedupe: ["solid-js", "@solidjs/web", "@solidjs/router"],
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
    dedupe: ["solid-js", "@solidjs/web", "@solidjs/router"],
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

// 3. Minimal production SPA bundle (3 routes, Tier 1 raw, zero valibot)
await build({
  root: resolve(appRoot, "src/bundle/minimal"),
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: false, extensions: [".jsx", ".tsx"] })],
  resolve: {
    dedupe: ["solid-js", "@solidjs/web", "@solidjs/router"],
  },
  build: {
    outDir: resolve(distDir, "bundle-minimal"),
    emptyOutDir: true,
    target: "esnext",
    minify: true,
  },
});

// 4. Full production SPA bundle (50 routes, Valibot, lazy code splitting)
await build({
  root: resolve(appRoot, "src/bundle/full"),
  configFile: false,
  logLevel: "warn",
  plugins: [solid({ ssr: false, extensions: [".jsx", ".tsx"] })],
  resolve: {
    dedupe: ["solid-js", "@solidjs/web", "@solidjs/router"],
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
  `export const asyncApiLabel: string;\nexport function renderPageSync(url: string, mode?: "raw" | "validated"): string;\nexport function renderPageAsync(url: string, mode?: "raw" | "validated"): Promise<string>;\nexport function runSsrPreflight(mode?: "raw" | "validated"): void;\n`,
);

console.log("[solid-router] All 4 Vite targets built successfully.");
