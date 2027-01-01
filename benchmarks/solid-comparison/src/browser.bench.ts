/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { existsSync } from "node:fs";
import { extname, resolve } from "node:path";
import { appDirFor, getEphemeralPort } from "./subprocess";
import { TARGETS, type BrowserBenchmarkResult } from "./types";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function serveBundleFull(dir: string, port: number) {
  return Bun.serve({
    port,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      let filePath = resolve(dir, "." + url.pathname);
      if (url.pathname === "/" || !existsSync(filePath)) {
        filePath = resolve(dir, "index.html");
      }
      const file = Bun.file(filePath);
      return new Response(file, {
        headers: { "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream" },
      });
    },
  });
}

export async function runBrowserBenchmarks(): Promise<BrowserBenchmarkResult> {
  console.log("=========================================================================");
  console.log("  PHASE 2B: REAL HEADLESS CHROMIUM BENCHMARK (Playwright)");
  console.log("=========================================================================\n");

  let playwright: any;
  try {
    playwright = await import("playwright");
  } catch {
    const reason =
      "Playwright package not available. Install optional dep and run: bunx playwright install chromium";
    console.log(`[SKIP] ${reason}\n`);
    return { skipped: true, reason, results: [] };
  }

  let browser: any;
  try {
    browser = await playwright.chromium.launch({ headless: true });
  } catch (err) {
    try {
      browser = await playwright.chromium.launch({ headless: true, channel: "chromium" });
    } catch (fallbackErr) {
      const reason = `Chromium browser binary unavailable (${fallbackErr instanceof Error ? fallbackErr.message.split("\n")[0] : String(fallbackErr)} / ${err instanceof Error ? err.message.split("\n")[0] : String(err)}). Install via: bunx playwright install chromium`;
      console.log(`[SKIP] ${reason}\n`);
      return { skipped: true, reason, results: [] };
    }
  }

  const results: BrowserBenchmarkResult["results"] = [];
  try {
    for (const target of TARGETS) {
      const bundleDir = resolve(appDirFor(target), "dist/bundle-full");
      const port = await getEphemeralPort();
      const server = serveBundleFull(bundleDir, port);
      const page = await browser.newPage();
      try {
        await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
        await page.waitForFunction(() => Boolean((window as any).__BENCH__), { timeout: 10_000 });
        const metrics = await page.evaluate(() => (window as any).__BENCH__.run());
        results.push({
          targetId: target.id,
          targetName: target.name,
          mount1000LinksMs: Number(metrics.mount1000LinksMs.toFixed(2)),
          clickNavMsPerNav: Number(metrics.clickNavMsPerNav.toFixed(3)),
          paramNavMsPerNav: Number(metrics.paramNavMsPerNav.toFixed(3)),
          searchNavMsPerNav: Number(metrics.searchNavMsPerNav.toFixed(3)),
        });
      } finally {
        await page.close();
        server.stop(true);
      }
    }
  } finally {
    await browser.close();
  }

  console.log("| Target                              | 1k Links Mount | Click Nav | Param Nav | Search Nav |");
  console.log("| :---------------------------------- | -------------: | --------: | --------: | ---------: |");
  for (const r of results) {
    console.log(
      `| ${r.targetName.padEnd(35)} | ${(r.mount1000LinksMs + " ms").padStart(14)} | ${(r.clickNavMsPerNav + " ms").padStart(9)} | ${(r.paramNavMsPerNav + " ms").padStart(9)} | ${(r.searchNavMsPerNav + " ms").padStart(10)} |`,
    );
  }
  console.log("");
  return { skipped: false, results };
}

if (import.meta.main) {
  runBrowserBenchmarks().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
