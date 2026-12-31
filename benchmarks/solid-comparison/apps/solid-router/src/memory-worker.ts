/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { createRouter, defineRoutes, int } from "@solidjs/router";
import { forceGc, JSON_RESULT_MARKER } from "../../../src/subprocess";

const args = process.argv.slice(2);
const scenario = args.find((a) => a.startsWith("--scenario="))?.split("=")[1] ?? "urls";
const iterations = Number(args.find((a) => a.startsWith("--iterations="))?.split("=")[1] ?? "10000");

let sink: unknown;

async function runScenario() {
  if (scenario === "urls") {
    const Router = createRouter({
      routes: defineRoutes([
        { path: "/users/:id", matchFilters: { id: int }, component: () => null },
        { path: "/orgs/:orgId/projects/:projectId/issues/:issueId", component: () => null },
      ]),
    });
    for (let i = 0; i < 500; i++) {
      sink = Router.paths.users(i)({ tab: "settings" });
    }
    forceGc();
    const before = process.memoryUsage();
    for (let i = 0; i < iterations; i++) {
      sink = Router.paths.orgs("acme").projects("web").issues(i)(
        { status: "open", page: i % 10, sort: "desc" },
        "comments",
      );
    }
    forceGc();
    const after = process.memoryUsage();
    return { before, after };
  }

  if (scenario === "ssr") {
    const { renderPageSync } = await import("../dist/server/ssr-entry.js");
    for (let i = 0; i < 200; i++) {
      sink = renderPageSync(`/users/${(i % 50) + 1}?tab=settings`, "validated");
    }
    forceGc();
    const before = process.memoryUsage();
    for (let i = 0; i < iterations; i++) {
      sink = renderPageSync(`/users/${(i % 500) + 1}?tab=t${i % 10}`, "validated");
    }
    forceGc();
    const after = process.memoryUsage();
    return { before, after };
  }

  // nav
  const dom = await import("happy-dom");
  const win = new dom.Window({ url: "http://localhost/" });
  const EXPLICIT_GLOBALS = new Set([
    "window", "document", "navigator", "history", "location",
    "HTMLElement", "Element", "Node", "Event", "MouseEvent",
    "MutationObserver", "SVGElement", "DocumentFragment",
  ]);
  for (const key of Object.getOwnPropertyNames(win)) {
    if (!EXPLICIT_GLOBALS.has(key) && !(key in globalThis)) {
      try {
        Object.defineProperty(globalThis, key, {
          configurable: true,
          get: () => (win as any)[key],
        });
      } catch {}
    }
  }
  for (const key of EXPLICIT_GLOBALS) {
    try {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: key === "window" ? win : (win as any)[key],
      });
    } catch {}
  }

  const clientMod = await import("../dist/client-bench/client-bench.js");
  await clientMod.runMemoryNavigations(200);
  forceGc();
  const before = process.memoryUsage();
  await clientMod.runMemoryNavigations(iterations);
  forceGc();
  const after = process.memoryUsage();
  return { before, after };
}

const { before, after } = await runScenario();
if (sink === Symbol("never")) {
  console.log("never");
}

const heapDeltaBytes = after.heapUsed - before.heapUsed;
console.log(
  `${JSON_RESULT_MARKER}${JSON.stringify({
    scenario,
    iterations,
    heapDeltaKb: Number((heapDeltaBytes / 1024).toFixed(2)),
    bytesPerOp: Number((heapDeltaBytes / iterations).toFixed(2)),
    finalRssMb: Number((after.rss / (1024 * 1024)).toFixed(2)),
    rssDeltaMb: Number(((after.rss - before.rss) / (1024 * 1024)).toFixed(2)),
  })}`,
);
process.exit(0);
