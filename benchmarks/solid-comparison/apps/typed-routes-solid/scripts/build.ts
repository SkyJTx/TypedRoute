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
        `import * as v from "valibot";\nimport { defineRoute } from "@skyjt/typed-routes-solid";\n\nexport const route = defineRoute({ params: v.object({ id: v.number() }), search: v.object({ tab: v.optional(v.string(), "overview"), page: v.optional(v.number(), 1) }) });\n\nexport default function Route_usersDetail() {\n  const [params] = route.useParams();\n  const [search] = route.useSearch();\n  return <div id="user-view">User #{params()?.id ?? ""} ({search()?.tab ?? "overview"})</div>;\n}\n`,
      );
      continue;
    }
    const paramFields = [
      ...spec.numberParams.map((p) => `${p}: v.number()`),
      ...spec.stringParams.map((p) => `${p}: v.string()`),
    ];
    const paramsOpt = paramFields.length > 0 ? `params: v.object({ ${paramFields.join(", ")} }), ` : "";
    const searchOpt = spec.hasSearch
      ? `search: v.object({ tab: v.optional(v.string(), "overview"), page: v.optional(v.number(), 1) }), `
      : "";
    writeFileSync(
      filePath,
      `import * as v from "valibot";\nimport { defineRoute } from "@skyjt/typed-routes-solid";\n\nexport const route = defineRoute({ ${paramsOpt}${searchOpt}});\n\nexport default function Route_${spec.id}() {\n  return <div>Route ${spec.id} (${spec.pattern})</div>;\n}\n`,
    );
  }

  const entries = specs
    .map(
      (spec) =>
        `  {\n    path: ${JSON.stringify(spec.pattern)},\n    page: true,\n    $component: { src: ${JSON.stringify(`./${spec.id}.tsx`)}, import: () => import("./${spec.id}") },\n  },`,
    )
    .join("\n");

  writeFileSync(
    resolve(generatedDir, "manifest.tsx"),
    `import type { FileRouteEntry } from "@skyjt/typed-routes-solid";\n\nexport const fullManifest = [\n${entries}\n] as const satisfies readonly FileRouteEntry[];\n`,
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

console.log("[typed-routes-solid] All 4 Vite targets built successfully.");
