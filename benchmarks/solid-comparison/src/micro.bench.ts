/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { resolve } from "node:path";
import { appDirFor, formatNs, runJsonWorker } from "./subprocess";
import { TARGETS, type MicroWorkerResult } from "./types";

const METRIC_GROUPS: Array<{ title: string; keys: Array<{ key: string; label: string }> }> = [
  {
    title: "Typed URL / Path Generation",
    keys: [
      { key: "url.static", label: "Static (/users/new)" },
      { key: "url.single_dynamic", label: "Single param (/users/42)" },
      { key: "url.single_dynamic_search", label: "Param + search (/users/42?tab=settings)" },
      { key: "url.deep_search_hash", label: "Deep 3-param + search + hash" },
      { key: "url.encoded", label: "Percent-encoded special chars" },
      { key: "url.cold_build", label: "Cold first-build (compile/create)" },
    ],
  },
  {
    title: "Standalone router.match() Scaling (N = 10)",
    keys: [
      { key: "match.10.static_head", label: "Static head (/)" },
      { key: "match.10.static_tail", label: "Static tail" },
      { key: "match.10.deep_dynamic", label: "Deep dynamic" },
      { key: "match.10.static_sibling", label: "Static sibling (*/items/new)" },
      { key: "match.10.not_found", label: "404 catch-all" },
    ],
  },
  {
    title: "Standalone router.match() Scaling (N = 50)",
    keys: [
      { key: "match.50.static_head", label: "Static head (/)" },
      { key: "match.50.static_tail", label: "Static tail" },
      { key: "match.50.deep_dynamic", label: "Deep dynamic" },
      { key: "match.50.static_sibling", label: "Static sibling (*/items/new)" },
      { key: "match.50.not_found", label: "404 catch-all" },
    ],
  },
  {
    title: "Standalone router.match() Scaling (N = 250)",
    keys: [
      { key: "match.250.static_head", label: "Static head (/)" },
      { key: "match.250.static_tail", label: "Static tail" },
      { key: "match.250.deep_dynamic", label: "Deep dynamic" },
      { key: "match.250.static_sibling", label: "Static sibling (*/items/new)" },
      { key: "match.250.not_found", label: "404 catch-all" },
    ],
  },
  {
    title: "Validation Pipeline",
    keys: [
      { key: "validate.valid_params_search", label: "Valid params + search coerce" },
      { key: "validate.invalid_param", label: "Invalid param error path" },
      { key: "validate.lazy_params_only", label: "Lazy bypass (params only)" },
    ],
  },
];

function printTable(results: MicroWorkerResult[]): void {
  const baseline = results.find((r) => r.targetId === "solid-router");

  for (const grp of METRIC_GROUPS) {
    if (grp.title.startsWith("Standalone router.match() Scaling (N = 10)")) {
      console.log(
        "\nNote: Measures standalone router.match() / matchRoutes() (@skyjt/typed-routes-solid uses createFastRouteMatcher; @solidjs/router's internal <Router> uses its own matcher during SPA/SSR).",
      );
    }
    console.log(`\n--- [${grp.title}] ---`);
    console.log(
      "| Metric                                | " +
        results.map((r) => r.targetId.padEnd(20)).join(" | ") +
        " |",
    );
    console.log(
      "| :------------------------------------ | " +
        results.map(() => ":-------------------").join(" | ") +
        " |",
    );

    for (const item of grp.keys) {
      const baseAvg = baseline?.metrics.find((m) => m.name === item.key)?.avgNs ?? 0;
      const cells = results.map((r) => {
        const m = r.metrics.find((x) => x.name === item.key);
        if (!m) return "N/A".padEnd(20);
        const ratio =
          baseAvg > 0 && r.targetId !== "solid-router"
            ? ` (${(m.avgNs / baseAvg).toFixed(2)}x)`
            : "";
        return `${formatNs(m.avgNs)}${ratio}`.padEnd(20);
      });
      console.log(`| ${item.label.padEnd(37)} | ${cells.join(" | ")} |`);
    }
  }
}

export async function runMicroBenchmarks(): Promise<MicroWorkerResult[]> {
  console.log("=========================================================================");
  console.log("  PHASE 1: PURE ROUTER CORE MICRO-BENCHMARKS (Mitata, Subprocess-Isolated)");
  console.log("=========================================================================\n");

  const results: MicroWorkerResult[] = [];
  for (const target of TARGETS) {
    const dir = appDirFor(target);
    console.log(`>>> Running micro worker for [${target.name}]...`);
    const res = await runJsonWorker<MicroWorkerResult>(dir, resolve(dir, "src/micro-worker.ts"));
    if (!res.preflightPassed) {
      throw new Error(`Preflight failed for ${target.name}`);
    }
    results.push(res);
    console.log(
      `    [OK] solid-js@${res.solidVersion}, ${target.routerPackage}@${res.routerVersion} (${res.metrics.length} metrics)`,
    );
  }

  printTable(results);
  console.log("");
  return results;
}

if (import.meta.main) {
  runMicroBenchmarks().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
