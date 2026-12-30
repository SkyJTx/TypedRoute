/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { performance } from "node:perf_hooks";
import { versionTargets } from "./targets";
import { fixtures } from "./fixtures";
import { forceGc } from "./memory.bench";

export interface ThroughputResult {
  readonly id: string;
  readonly label: string;
  readonly isCurrent: boolean;
  readonly iterations: number;
  readonly elapsedMs: number;
  readonly opsPerSec: number;
  readonly nsPerOp: number;
}

export function measureThroughput(
  id: string,
  label: string,
  isCurrent: boolean,
  fn: () => void,
  iterations: number = 250_000,
): ThroughputResult {
  // Warm-up to trigger JIT optimization
  for (let i = 0; i < 2_000; i++) {
    fn();
  }
  forceGc();

  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn();
  }
  const elapsedMs = performance.now() - start;
  const opsPerSec = Math.round(iterations / (elapsedMs / 1000));
  const nsPerOp = Number(((elapsedMs * 1_000_000) / iterations).toFixed(2));

  return { id, label, isCurrent, iterations, elapsedMs: Number(elapsedMs.toFixed(2)), opsPerSec, nsPerOp };
}

function printThroughputGroup(title: string, results: readonly ThroughputResult[]) {
  const currentRes = results.find((r) => r.isCurrent) ?? results[results.length - 1];
  const baselineRes = results.find((r) => r.id === "v0.1.1") ?? results[0];
  const previousRes = results.find((r) => r.id === "v0.9.1");

  console.log(`  ${title}:`);
  for (const res of results) {
    const label = res.label.padEnd(26);
    const ops = res.opsPerSec.toLocaleString().padStart(12);
    const base = `      ${label}: ${ops} ops/sec (${res.elapsedMs.toFixed(1)} ms, ${res.nsPerOp} ns/op)`;
    if (res.isCurrent) {
      const vsBase = (res.opsPerSec / baselineRes.opsPerSec).toFixed(2);
      const summaryParts = [`${vsBase}x vs ${baselineRes.id}`];
      if (previousRes !== undefined && previousRes !== baselineRes) {
        const vsPrev = (res.opsPerSec / previousRes.opsPerSec).toFixed(2);
        summaryParts.push(`${vsPrev}x vs ${previousRes.id}`);
      }
      console.log(`${base} -> [${summaryParts.join(", ")}]`);
    } else {
      const curRatio = (currentRes.opsPerSec / res.opsPerSec).toFixed(2);
      console.log(`${base} (Current: ${curRatio}x)`);
    }
  }
}

export function runThroughputBenchmarks(iterations: number = 250_000) {
  console.log("\n=========================================================================");
  console.log(`  9-WAY VERSION SUSTAINED THROUGHPUT STRESS (${(iterations / 1000).toFixed(0)}k Iterations)`);
  console.log("=========================================================================");

  // 1. Static URL Construction Throughput
  {
    const results = versionTargets.map((target) => {
      const buildUrlFn = target.buildUrl;
      return measureThroughput(
        target.id,
        target.label,
        target.isCurrent,
        () => buildUrlFn(fixtures.static.pattern),
        iterations,
      );
    });
    printThroughputGroup("[1] Static URL Construction Throughput", results);
  }

  // 2. Dynamic Single-Param URL Throughput
  {
    const results = versionTargets.map((target) => {
      const buildUrlFn = target.buildUrl;
      return measureThroughput(
        target.id,
        target.label,
        target.isCurrent,
        () => buildUrlFn(fixtures.singleParam.pattern, { params: fixtures.singleParam.params }),
        iterations,
      );
    });
    printThroughputGroup("[2] Dynamic Single-Param URL Construction Throughput", results);
  }

  // 3. Complex Multi-Param + Query + Hash Throughput
  {
    const results = versionTargets.map((target) => {
      const buildUrlFn = target.buildUrl;
      return measureThroughput(
        target.id,
        target.label,
        target.isCurrent,
        () =>
          buildUrlFn(fixtures.complex.pattern, {
            params: fixtures.complex.params,
            search: fixtures.complex.search,
            hash: fixtures.complex.hash,
          }),
        iterations,
      );
    });
    printThroughputGroup("[3] Complex Multi-Param + Arrays + Hash Throughput", results);
  }

  // 4. URL Parsing Throughput
  {
    const results = versionTargets.map((target) => {
      const parseFastUrlFn = target.parseFastUrl;
      if (parseFastUrlFn === undefined) {
        return measureThroughput(
          target.id,
          `${target.label} (new URL)`,
          target.isCurrent,
          () => {
            const u = new URL(fixtures.urls.full);
            return u.pathname;
          },
          iterations,
        );
      }
      return measureThroughput(
        target.id,
        target.label,
        target.isCurrent,
        () => parseFastUrlFn(fixtures.urls.full),
        iterations,
      );
    });
    printThroughputGroup("[4] URL Parsing (Host & Pathname Extraction) Throughput", results);
  }

  // 5. Search Parameter Normalization Throughput
  {
    const results = versionTargets.map((target) => {
      const normalizeFn = target.normalizeSearchParams;
      return measureThroughput(
        target.id,
        target.label,
        target.isCurrent,
        () => normalizeFn(fixtures.urls.query),
        iterations,
      );
    });
    printThroughputGroup("[5] Search Parameter Normalization Throughput", results);
  }

  console.log("=========================================================================\n");
}
