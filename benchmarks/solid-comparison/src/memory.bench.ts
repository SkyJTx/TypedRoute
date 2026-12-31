/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { resolve } from "node:path";
import { appDirFor, runJsonWorker } from "./subprocess";
import { TARGETS, type MemoryScenarioResult, type MemoryWorkerResult } from "./types";

const SCENARIOS = [
  { id: "urls", label: "50k URL Builds", iterations: 50_000 },
  { id: "nav", label: "10k SPA Navs", iterations: 10_000 },
  { id: "ssr", label: "10k SSR Renders", iterations: 10_000 },
] as const;

export async function runMemoryAudit(): Promise<MemoryWorkerResult[]> {
  console.log("=========================================================================");
  console.log("  PHASE 6: SUBPROCESS-ISOLATED HEAP RETENTION & LEAK AUDIT");
  console.log("=========================================================================\n");

  const results: MemoryWorkerResult[] = [];

  for (const target of TARGETS) {
    const dir = appDirFor(target);
    const scenarios: MemoryScenarioResult[] = [];
    for (const sc of SCENARIOS) {
      console.log(`>>> [${target.id}] ${sc.label}...`);
      const res = await runJsonWorker<MemoryScenarioResult>(
        dir,
        resolve(dir, "src/memory-worker.ts"),
        [`--scenario=${sc.id}`, `--iterations=${sc.iterations}`],
      );
      scenarios.push(res);
    }
    results.push({ targetId: target.id, name: target.name, scenarios });
  }

  for (const sc of SCENARIOS) {
    console.log(`\n--- [${sc.label}] ---`);
    console.log("| Target                              | Heap Delta (KB) | Bytes / Op | Final RSS (MB) | RSS Delta (MB) |");
    console.log("| :---------------------------------- | --------------: | ---------: | -------------: | -------------: |");
    for (const r of results) {
      const m = r.scenarios.find((s) => s.scenario === sc.id)!;
      console.log(
        `| ${r.name.padEnd(35)} | ${(m.heapDeltaKb + " KB").padStart(15)} | ${(m.bytesPerOp + " B").padStart(10)} | ${(m.finalRssMb + " MB").padStart(14)} | ${((m.rssDeltaMb >= 0 ? "+" : "") + m.rssDeltaMb + " MB").padStart(14)} |`,
      );
    }
  }
  console.log("");
  return results;
}

if (import.meta.main) {
  runMemoryAudit().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
