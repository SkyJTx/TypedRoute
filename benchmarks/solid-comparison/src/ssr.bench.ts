/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { resolve } from "node:path";
import autocannon from "autocannon";
import pidusage from "pidusage";
import { urls } from "../fixtures/payloads";
import {
  appDirFor,
  formatNs,
  runJsonWorker,
  spawnSolidServer,
} from "./subprocess";
import {
  TARGETS,
  type HttpScenarioResult,
  type SsrMicroWorkerResult,
  type TargetHttpSummary,
} from "./types";

async function runAutocannonScenario(
  baseUrl: string,
  path: string,
  scenario: string,
  duration: number,
): Promise<HttpScenarioResult> {
  const result = await autocannon({
    url: `${baseUrl}${path}`,
    connections: 100,
    pipelining: 1,
    duration,
    method: "GET",
  });

  if (result.non2xx > 0 || result.errors > 0) {
    throw new Error(
      `Scenario [${scenario}] failed on ${path}: non2xx=${result.non2xx}, errors=${result.errors}`,
    );
  }

  return {
    scenario,
    path,
    requestsPerSec: Math.round(result.requests.average),
    latencyAvgMs: Number(result.latency.average.toFixed(2)),
    latencyP50Ms: Number(result.latency.p50.toFixed(2)),
    latencyP90Ms: Number(result.latency.p90.toFixed(2)),
    latencyP99Ms: Number(result.latency.p99.toFixed(2)),
    throughputMbSec: Number((result.throughput.average / (1024 * 1024)).toFixed(2)),
    errors: result.errors,
    timeouts: result.timeouts,
    non2xx: result.non2xx,
  };
}

function printSsrMicroTable(results: SsrMicroWorkerResult[]): void {
  const keys = [
    "ssr.sync.home",
    "ssr.sync.user_detail",
    "ssr.sync.deep_issue",
    "ssr.sync.invalid_param",
    "ssr.async.home",
    "ssr.async.user_detail",
    "ssr.async.deep_issue",
    "ssr.async.invalid_param",
  ];
  console.log(
    "\n| SSR Scenario           | " +
      results.map((r) => `${r.targetId} (${r.asyncApiLabel.includes("Stream") ? "Stream" : "Async"})`.padEnd(24)).join(" | ") +
      " |",
  );
  console.log(
    "| :--------------------- | " +
      results.map(() => ":-----------------------").join(" | ") +
      " |",
  );
  for (const key of keys) {
    const cells = results.map((r) => {
      const m = r.metrics.find((x) => x.name === key);
      return (m ? `${formatNs(m.avgNs)} (${m.opsPerSec.toLocaleString()}/s)` : "N/A").padEnd(24);
    });
    console.log(`| ${key.padEnd(22)} | ${cells.join(" | ")} |`);
  }
}

export async function runSsrMicroBenchmarks(): Promise<SsrMicroWorkerResult[]> {
  console.log("=========================================================================");
  console.log("  PHASE 3A: IN-MEMORY SSR MICRO-BENCHMARKS (Mitata, Subprocess-Isolated)");
  console.log("=========================================================================\n");

  const results: SsrMicroWorkerResult[] = [];
  for (const target of TARGETS) {
    const dir = appDirFor(target);
    console.log(`>>> Running SSR micro worker for [${target.name}]...`);
    const res = await runJsonWorker<SsrMicroWorkerResult>(dir, resolve(dir, "src/ssr-worker.ts"));
    if (!res.preflightPassed) {
      throw new Error(`SSR preflight failed for ${target.name}`);
    }
    results.push(res);
    console.log(`    [OK] async API: ${res.asyncApiLabel}`);
  }

  printSsrMicroTable(results);
  console.log("");
  return results;
}

export async function runSsrHttpBenchmarks(
  durationSec = 3,
  mode: "raw" | "validated" = "validated",
): Promise<TargetHttpSummary[]> {
  const title = mode === "raw" ? "TIER 1: RAW SSR" : "TIER 2: VALIDATED SSR";
  console.log("=========================================================================");
  console.log(`  PHASE 3B: LIVE BUN HTTP SSR LOAD TEST (${title})`);
  console.log(`  Duration: ${durationSec}s/scenario, Concurrency: 100, Process-Isolated`);
  console.log("=========================================================================\n");

  const summaries: TargetHttpSummary[] = [];

  for (const target of TARGETS) {
    console.log(`>>> Spawning [${target.name}] (${mode})...`);
    const server = await spawnSolidServer(target, mode);
    try {
      for (let i = 0; i < 60; i++) {
        await (await fetch(`${server.url}${urls.home}`)).text();
        await (await fetch(`${server.url}${urls.userDetail}`)).text();
        await (await fetch(`${server.url}${urls.deepIssueNoHash}`)).text();
        await (await fetch(`${server.url}${urls.userDetailInvalid}`)).text();
      }
      await autocannon({ url: `${server.url}${urls.home}`, connections: 20, pipelining: 1, amount: 200 });
      await autocannon({ url: `${server.url}${urls.userDetail}`, connections: 20, pipelining: 1, amount: 200 });
      await autocannon({ url: `${server.url}${urls.deepIssueNoHash}`, connections: 20, pipelining: 1, amount: 200 });
      await autocannon({ url: `${server.url}${urls.userDetailInvalid}`, connections: 20, pipelining: 1, amount: 200 });
      await new Promise((r) => setTimeout(r, 300));

      const statsBefore = await pidusage(server.proc.pid);
      const memSamples: number[] = [statsBefore.memory];
      const cpuSamples: number[] = [statsBefore.cpu];
      const sample = async () => {
        try {
          const s = await pidusage(server.proc.pid);
          memSamples.push(s.memory);
          cpuSamples.push(s.cpu);
        } catch {}
      };

      const scenarios: HttpScenarioResult[] = [];
      scenarios.push(await runAutocannonScenario(server.url, urls.home, "Home (20 links)", durationSec));
      await sample();
      scenarios.push(await runAutocannonScenario(server.url, urls.userDetail, "User Detail (/users/42)", durationSec));
      await sample();
      scenarios.push(await runAutocannonScenario(server.url, urls.deepIssueNoHash, "Deep Issue (3 params)", durationSec));
      await sample();
      scenarios.push(await runAutocannonScenario(server.url, urls.userDetailInvalid, "Invalid Param (graceful 200)", durationSec));
      await sample();

      const peakMem = Math.max(...memSamples);
      const summary: TargetHttpSummary = {
        targetId: target.id,
        name: target.name,
        mode,
        scenarios,
        avgRequestsPerSec: Math.round(
          scenarios.reduce((acc, s) => acc + s.requestsPerSec, 0) / scenarios.length,
        ),
        p99LatencyMs: Number(
          (scenarios.reduce((acc, s) => acc + s.latencyP99Ms, 0) / scenarios.length).toFixed(2),
        ),
        baselineChildRssMb: Number((statsBefore.memory / (1024 * 1024)).toFixed(2)),
        peakChildRssMb: Number((peakMem / (1024 * 1024)).toFixed(2)),
        childRssDeltaMb: Number(((peakMem - statsBefore.memory) / (1024 * 1024)).toFixed(2)),
        childCpuPercent: Number((cpuSamples.reduce((a, b) => a + b, 0) / cpuSamples.length).toFixed(1)),
      };
      summaries.push(summary);
      console.log(
        `    [OK] Avg RPS: ${summary.avgRequestsPerSec.toLocaleString()} req/s | p99: ${summary.p99LatencyMs}ms | Peak RSS: ${summary.peakChildRssMb}MB`,
      );
    } finally {
      try {
        pidusage.clear();
      } catch {}
      await server.stop();
    }
    await new Promise((r) => setTimeout(r, 600));
  }

  const sorted = [...summaries].sort((a, b) => b.avgRequestsPerSec - a.avgRequestsPerSec);
  console.log(`\nLEADERBOARD: ${title}`);
  console.log("| Rank | Target                              | Avg RPS (req/s) | p99 Latency | Base RSS | Peak RSS | CPU |");
  console.log("| :--- | :---------------------------------- | --------------: | ----------: | -------: | -------: | --: |");
  sorted.forEach((s, i) => {
    console.log(
      `| #${i + 1}   | ${s.name.padEnd(35)} | ${s.avgRequestsPerSec.toLocaleString().padStart(15)} | ${(s.p99LatencyMs + " ms").padStart(11)} | ${(s.baselineChildRssMb + " MB").padStart(8)} | ${(s.peakChildRssMb + " MB").padStart(8)} | ${(s.childCpuPercent + "%").padStart(3)} |`,
    );
  });
  console.log("");
  return summaries;
}

if (import.meta.main) {
  (async () => {
    await runSsrMicroBenchmarks();
    await runSsrHttpBenchmarks(3, "raw");
    await runSsrHttpBenchmarks(3, "validated");
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
