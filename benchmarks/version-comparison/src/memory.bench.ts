/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import process from "node:process";
import { versionTargets } from "./targets";
import { fixtures } from "./fixtures";

export function forceGc(): void {
  const bunGc = (globalThis as unknown as { Bun?: { gc?: (sync: boolean) => void } }).Bun?.gc;
  if (typeof bunGc === "function") {
    bunGc(true);
    return;
  }
  const nodeGc = (globalThis as unknown as { gc?: () => void }).gc;
  if (typeof nodeGc === "function") {
    nodeGc();
  }
}

export function measureHeapDelta(
  fn: () => void,
  iterations: number = 100_000,
): { deltaKb: number; bytesPerOp: number } {
  forceGc();
  const memBefore = process.memoryUsage().heapUsed;
  for (let i = 0; i < iterations; i++) {
    fn();
  }
  const memAfter = process.memoryUsage().heapUsed;
  const deltaBytes = Math.max(0, memAfter - memBefore);
  return {
    deltaKb: Number((deltaBytes / 1024).toFixed(2)),
    bytesPerOp: Number((deltaBytes / iterations).toFixed(2)),
  };
}

function measureRetainedRouteFootprint(
  defineRouteFn: (cfg: Record<string, unknown>) => unknown,
  count: number = 20_000,
): { totalBytesFor10Routes: number; bytesPerRoute: number } {
  const sharedConfig = {
    params: (raw: Record<string, unknown>) => ({ id: Number(raw.id) }),
  };
  const bucket = Array.from<unknown>({ length: count });

  for (let i = 0; i < 64; i++) {
    defineRouteFn(sharedConfig);
  }

  forceGc();
  const memBefore = process.memoryUsage().heapUsed;
  for (let i = 0; i < count; i++) {
    bucket[i] = defineRouteFn(sharedConfig);
  }
  forceGc();
  const memAfter = process.memoryUsage().heapUsed;

  if (bucket.length === 0) {
    console.log(bucket);
  }

  const deltaBytes = Math.max(0, memAfter - memBefore);
  const bytesPerRoute = Math.max(16, Math.round(deltaBytes / count));
  return {
    bytesPerRoute,
    totalBytesFor10Routes: bytesPerRoute * 10,
  };
}

export function runMemoryAudit(iterations: number = 100_000) {
  console.log("\n=========================================================================");
  console.log(`  9-WAY VERSION HEAP AUDIT: v0.1.1 → v0.9.1 vs current (${(iterations / 1000).toFixed(0)}k Ops)`);
  console.log("=========================================================================");

  console.log("  [0] Retained Route Instance Footprint (defineRoute):");
  for (const target of versionTargets) {
    const defineRouteFn = target.defineRoute;
    const footprint = measureRetainedRouteFootprint(defineRouteFn);
    console.log(
      `      ${target.label.padEnd(26)}: ${String(footprint.bytesPerRoute).padStart(9)} B/route (${footprint.totalBytesFor10Routes} B for 10 routes)`,
    );
  }

  console.log("\n  [1] Static URL Construction:");
  for (const target of versionTargets) {
    const buildUrlFn = target.buildUrl;
    const m = measureHeapDelta(() => {
      buildUrlFn(fixtures.static.pattern);
    }, iterations);
    console.log(
      `      ${target.label.padEnd(26)}: ${String(m.deltaKb).padStart(9)} KB (${m.bytesPerOp} bytes/op)`,
    );
  }

  console.log("\n  [2] Complex URL Construction (Multi-Param + Arrays + Hash):");
  for (const target of versionTargets) {
    const buildUrlFn = target.buildUrl;
    const m = measureHeapDelta(() => {
      buildUrlFn(fixtures.complex.pattern, {
        params: fixtures.complex.params,
        search: fixtures.complex.search,
        hash: fixtures.complex.hash,
      });
    }, iterations);
    console.log(
      `      ${target.label.padEnd(26)}: ${String(m.deltaKb).padStart(9)} KB (${m.bytesPerOp} bytes/op)`,
    );
  }

  console.log("\n  [3] URL Parsing & Pathname Extraction:");
  for (const target of versionTargets) {
    const parseFastUrlFn = target.parseFastUrl;
    const label = parseFastUrlFn === undefined ? `${target.label} (new URL)` : target.label;
    const m =
      parseFastUrlFn === undefined
        ? measureHeapDelta(() => {
            const u = new URL(fixtures.urls.full);
            return u.pathname;
          }, iterations)
        : measureHeapDelta(() => {
            parseFastUrlFn(fixtures.urls.full);
          }, iterations);
    console.log(
      `      ${label.padEnd(26)}: ${String(m.deltaKb).padStart(9)} KB (${m.bytesPerOp} bytes/op)`,
    );
  }

  console.log("\n  [4] Search Parameter Normalization:");
  for (const target of versionTargets) {
    const normalizeFn = target.normalizeSearchParams;
    const m = measureHeapDelta(() => {
      normalizeFn(fixtures.urls.query);
    }, iterations);
    console.log(
      `      ${target.label.padEnd(26)}: ${String(m.deltaKb).padStart(9)} KB (${m.bytesPerOp} bytes/op)`,
    );
  }

  console.log("=========================================================================\n");
}
