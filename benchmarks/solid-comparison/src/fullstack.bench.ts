/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import autocannon from "autocannon";
import pidusage from "pidusage";
import { apiFixtures, urls } from "../fixtures/payloads";
import { spawnSolidServer } from "./subprocess";
import { TARGETS, type HttpScenarioResult, type TargetHttpSummary } from "./types";

async function runScenario(
  baseUrl: string,
  path: string,
  scenario: string,
  duration: number,
  opts?: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string> },
): Promise<HttpScenarioResult> {
  const result = await autocannon({
    url: `${baseUrl}${path}`,
    connections: 100,
    pipelining: 1,
    duration,
    method: opts?.method ?? "GET",
    body: opts?.body,
    headers: opts?.headers,
  });

  if (result.non2xx > 0 || result.errors > 0) {
    throw new Error(
      `Full-stack scenario [${scenario}] failed on ${path}: non2xx=${result.non2xx}, errors=${result.errors}`,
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

export async function runFullstackBenchmarks(durationSec = 3): Promise<TargetHttpSummary[]> {
  console.log("=========================================================================");
  console.log("  PHASE 3C: FULL-STACK MIXED SSR + TYPED API TRACK (Separate Leaderboard)");
  console.log("  typed-routes-solid unified middleware vs Hono API + SSR on others");
  console.log("=========================================================================\n");

  const summaries: TargetHttpSummary[] = [];

  for (const target of TARGETS) {
    console.log(`>>> Spawning [${target.name}] (fullstack)...`);
    const server = await spawnSolidServer(target, "fullstack");
    try {
      const postBody = JSON.stringify(apiFixtures.postUser.payload);
      const postHeaders = { "Content-Type": "application/json" };

      for (let i = 0; i < 60; i++) {
        await (await fetch(`${server.url}${urls.home}`)).text();
        await (await fetch(`${server.url}${urls.userDetail}`)).text();
        await (await fetch(`${server.url}${apiFixtures.items.path}`)).text();
        await (
          await fetch(`${server.url}${apiFixtures.postUser.path}`, {
            method: "POST",
            headers: postHeaders,
            body: postBody,
          })
        ).text();
      }
      await autocannon({ url: `${server.url}${urls.home}`, connections: 20, pipelining: 1, amount: 200 });
      await autocannon({ url: `${server.url}${urls.userDetail}`, connections: 20, pipelining: 1, amount: 200 });
      await autocannon({ url: `${server.url}${apiFixtures.items.path}`, connections: 50, pipelining: 1, amount: 1000 });
      await autocannon({
        url: `${server.url}${apiFixtures.postUser.path}`,
        connections: 50,
        pipelining: 1,
        amount: 1000,
        method: "POST",
        headers: postHeaders,
        body: postBody,
      });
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
      scenarios.push(await runScenario(server.url, urls.home, "SSR GET /", durationSec));
      await sample();
      scenarios.push(await runScenario(server.url, urls.userDetail, "SSR GET /users/42", durationSec));
      await sample();
      scenarios.push(await runScenario(server.url, apiFixtures.items.path, "API GET /api/items", durationSec));
      await sample();
      scenarios.push(
        await runScenario(server.url, apiFixtures.postUser.path, "API POST /api/users", durationSec, {
          method: "POST",
          headers: postHeaders,
          body: postBody,
        }),
      );
      await sample();

      const peakMem = Math.max(...memSamples);
      const summary: TargetHttpSummary = {
        targetId: target.id,
        name: target.name,
        mode: "fullstack",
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
        `    [OK] Avg RPS: ${summary.avgRequestsPerSec.toLocaleString()} req/s | p99: ${summary.p99LatencyMs}ms`,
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
  console.log("\nLEADERBOARD: FULL-STACK MIXED SSR + TYPED API");
  console.log("| Rank | Target                              | Avg RPS (req/s) | SSR /users/42 | API /api/items | API POST /users |");
  console.log("| :--- | :---------------------------------- | --------------: | ------------: | -------------: | --------------: |");
  sorted.forEach((s, i) => {
    const byName = (k: string) => (s.scenarios.find((x) => x.scenario === k)?.requestsPerSec ?? 0).toLocaleString();
    console.log(
      `| #${i + 1}   | ${s.name.padEnd(35)} | ${s.avgRequestsPerSec.toLocaleString().padStart(15)} | ${byName("SSR GET /users/42").padStart(13)} | ${byName("API GET /api/items").padStart(14)} | ${byName("API POST /api/users").padStart(15)} |`,
    );
  });
  console.log("");
  return summaries;
}

if (import.meta.main) {
  runFullstackBenchmarks(3).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
