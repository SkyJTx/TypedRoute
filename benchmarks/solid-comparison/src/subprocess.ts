/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "node:net";
import { execSync } from "node:child_process";
import type { Subprocess } from "bun";
import { BENCH_HOST } from "../fixtures/payloads";
import { TARGETS, type ResolvedVersions, type TargetMetadata } from "./types";

export const SUITE_ROOT = resolve(import.meta.dir, "..");
export const JSON_RESULT_MARKER = "__JSON_RESULT__";

export function appDirFor(target: TargetMetadata): string {
  return resolve(SUITE_ROOT, "apps", target.appDirName);
}

export function forceGc(): void {
  const bunGc = (globalThis as unknown as { Bun?: { gc?: (sync: boolean) => void } }).Bun?.gc;
  if (typeof bunGc === "function") {
    bunGc(true);
  }
}

export function readInstalledPackageVersion(appDir: string, pkgName: string): string {
  const pkgJsonPath = resolve(appDir, "node_modules", pkgName, "package.json");
  if (!existsSync(pkgJsonPath)) {
    return "missing";
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { version?: string };
    return parsed.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

export function resolveAllVersions(): ResolvedVersions[] {
  return TARGETS.map((target) => {
    const dir = appDirFor(target);
    return {
      id: target.id,
      name: target.name,
      solidVersion: readInstalledPackageVersion(dir, "solid-js"),
      routerPackage: target.routerPackage,
      routerVersion: readInstalledPackageVersion(dir, target.routerPackage),
    };
  });
}

export async function getEphemeralPort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, BENCH_HOST, () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => rej(new Error("Failed to allocate ephemeral port")));
        return;
      }
      const port = addr.port;
      srv.close((err) => {
        if (err) rej(err);
        else res(port);
      });
    });
    srv.on("error", rej);
  });
}

export function killProcessTree(pid: number): void {
  if (process.platform === "win32") {
    try {
      execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" });
    } catch {
      // Already terminated
    }
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already terminated
      }
    }
  }
}

export interface RunningServer {
  readonly target: TargetMetadata;
  readonly port: number;
  readonly url: string;
  readonly proc: Subprocess;
  stop(): Promise<void>;
}

export async function spawnSolidServer(
  target: TargetMetadata,
  mode: "raw" | "validated" | "fullstack",
): Promise<RunningServer> {
  const port = await getEphemeralPort();
  const cwd = appDirFor(target);
  const url = `http://${BENCH_HOST}:${port}`;

  const proc = Bun.spawn(["bun", "run", "src/server.ts"], {
    cwd,
    env: {
      ...process.env,
      PORT: String(port),
      BENCH_MODE: mode,
      NODE_ENV: "production",
    },
    stdout: "ignore",
    stderr: "inherit",
  });

  const healthUrl = `${url}/`;
  const timeoutMs = 15_000;
  const start = Date.now();
  let ready = false;

  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(healthUrl);
      if (res.status === 200) {
        await res.text();
        ready = true;
        break;
      }
    } catch {
      // Warming up
    }
    await new Promise((r) => setTimeout(r, 80));
  }

  if (!ready) {
    killProcessTree(proc.pid);
    try {
      proc.kill();
    } catch {}
    throw new Error(`Failed to start [${target.name}] (${mode}) on ${healthUrl} within ${timeoutMs}ms`);
  }

  return {
    target,
    port,
    url,
    proc,
    async stop() {
      killProcessTree(proc.pid);
      try {
        proc.kill();
        await proc.exited;
      } catch {
        // Ignore teardown race
      }
      await new Promise((r) => setTimeout(r, 250));
    },
  };
}

export async function runJsonWorker<T>(
  appDir: string,
  scriptPath: string,
  args: readonly string[] = [],
  env?: Record<string, string>,
): Promise<T> {
  const proc = Bun.spawn(["bun", "run", scriptPath, ...args], {
    cwd: appDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(
      `Worker failed (exit ${exitCode}) in ${appDir} (${scriptPath}):\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
    );
  }

  const lines = stdout.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.startsWith(JSON_RESULT_MARKER)) {
      return JSON.parse(line.slice(JSON_RESULT_MARKER.length)) as T;
    }
  }

  throw new Error(
    `Worker did not emit ${JSON_RESULT_MARKER} in ${appDir} (${scriptPath}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
  );
}

export function extractMitataMetrics(raw: any): Array<{
  name: string;
  avgNs: number;
  p75Ns: number;
  p99Ns: number;
  opsPerSec: number;
}> {
  const out: Array<{
    name: string;
    avgNs: number;
    p75Ns: number;
    p99Ns: number;
    opsPerSec: number;
  }> = [];

  const benchmarks = Array.isArray(raw?.benchmarks) ? raw.benchmarks : [];
  for (const b of benchmarks) {
    const name = String(b?.alias ?? b?.name ?? "unknown");
    const runs = Array.isArray(b?.runs) ? b.runs : [];
    const stats = runs[0]?.stats ?? b?.stats;
    if (!stats) continue;
    const avgNs = Number(stats.avg ?? 0);
    const p75Ns = Number(stats.p75 ?? avgNs);
    const p99Ns = Number(stats.p99 ?? avgNs);
    const opsPerSec = avgNs > 0 ? Math.round(1e9 / avgNs) : 0;
    out.push({ name, avgNs, p75Ns, p99Ns, opsPerSec });
  }

  return out;
}

export function formatNs(ns: number): string {
  if (!Number.isFinite(ns) || ns === 0) return "0 ns";
  if (ns < 1_000) return `${ns.toFixed(1)} ns`;
  if (ns < 1_000_000) return `${(ns / 1_000).toFixed(2)} µs`;
  return `${(ns / 1_000_000).toFixed(2)} ms`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
