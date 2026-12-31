/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveAllVersions, SUITE_ROOT } from "./subprocess";
import { runMicroBenchmarks } from "./micro.bench";
import { runReactivityBenchmarks } from "./reactivity.bench";
import { runBrowserBenchmarks } from "./browser.bench";
import { runSsrHttpBenchmarks, runSsrMicroBenchmarks } from "./ssr.bench";
import { runFullstackBenchmarks } from "./fullstack.bench";
import { runBundleBenchmarks } from "./bundle.bench";
import { runTypecheckBenchmarks } from "./typecheck.bench";
import { runMemoryAudit } from "./memory.bench";

const versions = resolveAllVersions();

console.log("=========================================================================");
console.log("  SOLID TYPED ROUTES COMPARISON BENCHMARK SUITE");
console.log("=========================================================================");
console.log("Resolved Contender Versions:");
for (const v of versions) {
  console.log(`  - ${v.name}: solid-js@${v.solidVersion}, ${v.routerPackage}@${v.routerVersion}`);
}
console.log("");

const micro = await runMicroBenchmarks();
const reactivity = await runReactivityBenchmarks();
const browser = await runBrowserBenchmarks();
const ssrMicro = await runSsrMicroBenchmarks();
const ssrHttpRaw = await runSsrHttpBenchmarks(3, "raw");
const ssrHttpValidated = await runSsrHttpBenchmarks(3, "validated");
const fullstack = await runFullstackBenchmarks(3);
const bundle = await runBundleBenchmarks();
const typecheck = await runTypecheckBenchmarks();
const memory = await runMemoryAudit();

const resultsDir = resolve(SUITE_ROOT, "results");
mkdirSync(resultsDir, { recursive: true });
const report = {
  timestamp: new Date().toISOString(),
  bunVersion: Bun.version,
  versions,
  micro,
  reactivity,
  browser,
  ssrMicro,
  ssrHttpRaw,
  ssrHttpValidated,
  fullstack,
  bundle,
  typecheck,
  memory,
};
writeFileSync(resolve(resultsDir, "latest.json"), JSON.stringify(report, null, 2));

console.log("=========================================================================");
console.log(`  ALL PHASES COMPLETE -> ${resolve(resultsDir, "latest.json")}`);
console.log("=========================================================================\n");
