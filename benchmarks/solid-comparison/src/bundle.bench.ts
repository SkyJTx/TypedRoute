/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { appDirFor, formatBytes } from "./subprocess";
import { TARGETS, type BundleScenarioSize, type TargetBundleResult } from "./types";

const FORBIDDEN_SERVER_SYMBOLS = [
  "generateOpenAPISpec",
  "@scalar/api-reference",
  "toBunServeOptions",
  "createNodeHandler",
  "createMiddleware",
];

function collectJsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectJsFiles(full));
    } else if (entry.endsWith(".js") || entry.endsWith(".mjs")) {
      out.push(full);
    }
  }
  return out;
}

function measureBundle(bundleDir: string): BundleScenarioSize {
  const indexHtml = readFileSync(resolve(bundleDir, "index.html"), "utf8");
  const entryMatch = indexHtml.match(/src="\.?\/?([^"]+\.js)"/);
  const entryRel = entryMatch?.[1]?.replace(/^\//, "");

  const jsFiles = collectJsFiles(bundleDir);
  let totalRawBytes = 0;
  let totalGzipBytes = 0;
  let totalBrotliBytes = 0;
  let initialRawBytes = 0;
  let initialGzipBytes = 0;
  let initialBrotliBytes = 0;
  const lazyRawSizes: number[] = [];
  const lazyGzipSizes: number[] = [];

  for (const file of jsFiles) {
    const buf = readFileSync(file);
    const raw = buf.byteLength;
    const gzip = gzipSync(buf, { level: 9 }).byteLength;
    const brotli = brotliCompressSync(buf, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).byteLength;

    totalRawBytes += raw;
    totalGzipBytes += gzip;
    totalBrotliBytes += brotli;

    if (entryRel && file.endsWith(entryRel)) {
      initialRawBytes = raw;
      initialGzipBytes = gzip;
      initialBrotliBytes = brotli;
    } else {
      lazyRawSizes.push(raw);
      lazyGzipSizes.push(gzip);
    }
  }

  lazyRawSizes.sort((a, b) => a - b);
  lazyGzipSizes.sort((a, b) => a - b);
  const mid = Math.floor(lazyRawSizes.length / 2);

  return {
    initialRawBytes,
    initialGzipBytes,
    initialBrotliBytes,
    totalRawBytes,
    totalGzipBytes,
    totalBrotliBytes,
    chunkCount: jsFiles.length,
    medianLazyRawBytes: lazyRawSizes[mid] ?? 0,
    medianLazyGzipBytes: lazyGzipSizes[mid] ?? 0,
  };
}

function auditLeakedServerSymbols(bundleDirs: string[]): string[] {
  const leaked = new Set<string>();
  for (const dir of bundleDirs) {
    for (const file of collectJsFiles(dir)) {
      const content = readFileSync(file, "utf8");
      for (const sym of FORBIDDEN_SERVER_SYMBOLS) {
        if (content.includes(sym)) {
          leaked.add(sym);
        }
      }
    }
  }
  return [...leaked];
}

export async function runBundleBenchmarks(): Promise<TargetBundleResult[]> {
  console.log("=========================================================================");
  console.log("  PHASE 4: PRODUCTION CLIENT BUNDLE SIZE & TREE-SHAKING AUDIT");
  console.log("=========================================================================\n");

  const results: TargetBundleResult[] = [];
  for (const target of TARGETS) {
    const dir = appDirFor(target);
    const minDir = resolve(dir, "dist/bundle-minimal");
    const fullDir = resolve(dir, "dist/bundle-full");
    const minimal = measureBundle(minDir);
    const full = measureBundle(fullDir);
    const leakedServerSymbols =
      target.id === "typed-routes-solid" ? auditLeakedServerSymbols([minDir, fullDir]) : undefined;
    results.push({ targetId: target.id, name: target.name, minimal, full, leakedServerSymbols });
  }

  console.log("--- [Minimal Scenario: 3 Routes, Tier 1 Raw, No Valibot] ---");
  console.log("| Target                              | Raw       | Gzip (L9) | Brotli (Q11) | Chunks |");
  console.log("| :---------------------------------- | --------: | --------: | -----------: | -----: |");
  for (const r of results) {
    console.log(
      `| ${r.name.padEnd(35)} | ${formatBytes(r.minimal.totalRawBytes).padStart(9)} | ${formatBytes(r.minimal.totalGzipBytes).padStart(9)} | ${formatBytes(r.minimal.totalBrotliBytes).padStart(12)} | ${String(r.minimal.chunkCount).padStart(6)} |`,
    );
  }

  console.log("\n--- [Full Scenario: 50 Routes, Valibot, Lazy Code-Splitting] ---");
  console.log("| Target                              | Init Gzip | Init Brotli | Total Raw  | Total Gzip | Chunks | Med Lazy Raw |");
  console.log("| :---------------------------------- | --------: | ----------: | ---------: | ---------: | -----: | -----------: |");
  for (const r of results) {
    console.log(
      `| ${r.name.padEnd(35)} | ${formatBytes(r.full.initialGzipBytes).padStart(9)} | ${formatBytes(r.full.initialBrotliBytes).padStart(11)} | ${formatBytes(r.full.totalRawBytes).padStart(10)} | ${formatBytes(r.full.totalGzipBytes).padStart(10)} | ${String(r.full.chunkCount).padStart(6)} | ${formatBytes(r.full.medianLazyRawBytes).padStart(12)} |`,
    );
  }

  const ours = results.find((r) => r.targetId === "typed-routes-solid");
  if (ours?.leakedServerSymbols && ours.leakedServerSymbols.length > 0) {
    console.log(`\n[WARN] Tree-shaking leak detected in typed-routes-solid: ${ours.leakedServerSymbols.join(", ")}`);
  } else {
    console.log("\n[OK] Zero server-only symbols leaked into @skyjt/typed-routes-solid client bundles.");
  }
  console.log("");
  return results;
}

if (import.meta.main) {
  runBundleBenchmarks().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
