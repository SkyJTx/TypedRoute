/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { resolve } from "node:path";
import { appDirFor, runJsonWorker } from "./subprocess";
import { TARGETS, type ReactivityWorkerResult } from "./types";

export async function runReactivityBenchmarks(): Promise<ReactivityWorkerResult[]> {
  console.log("=========================================================================");
  console.log("  PHASE 2A: CLIENT REACTIVITY, LINKS & SPA NAVIGATION (happy-dom)");
  console.log("=========================================================================\n");

  const results: ReactivityWorkerResult[] = [];
  for (const target of TARGETS) {
    const dir = appDirFor(target);
    console.log(`>>> Running client DOM worker for [${target.name}]...`);
    const res = await runJsonWorker<ReactivityWorkerResult>(
      dir,
      resolve(dir, "src/client-worker.ts"),
    );
    results.push(res);
    console.log(
      `    [OK] 1k links: ${res.mount1000LinksMs}ms | param nav: ${res.sameRouteParamUsPerNav}µs | search nav: ${res.searchOnlyUsPerNav}µs (paramsCalls=${res.searchOnlyParamsValidatorCalls})`,
    );
  }

  console.log(
    "\n| Target                              | 100 Links | 1000 Links | Active Nav | Param Nav | Mounts | Search Nav | Params Calls | Search Calls | Cross-Layout | Err Recovery | Err Mounts |",
  );
  console.log(
    "| :---------------------------------- | --------: | ---------: | ---------: | --------: | -----: | ---------: | -----------: | -----------: | -----------: | -----------: | ---------: |",
  );
  for (const r of results) {
    console.log(
      `| ${r.targetName.padEnd(35)} | ${(r.mount100LinksMs + " ms").padStart(9)} | ${(r.mount1000LinksMs + " ms").padStart(10)} | ${(r.activeStateNavMsPerNav + " ms").padStart(10)} | ${(r.sameRouteParamUsPerNav + " µs").padStart(9)} | ${String(r.sameRouteMountCount).padStart(6)} | ${(r.searchOnlyUsPerNav + " µs").padStart(10)} | ${String(r.searchOnlyParamsValidatorCalls).padStart(12)} | ${String(r.searchOnlySearchValidatorCalls).padStart(12)} | ${(r.crossLayoutUsPerNav + " µs").padStart(12)} | ${(r.errorRecoveryUsPerCycle + " µs").padStart(12)} | ${String(r.errorRecoveryMountCount).padStart(10)} |`,
    );
  }
  console.log("");
  return results;
}

if (import.meta.main) {
  runReactivityBenchmarks().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
