/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { bench, group, run } from "mitata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { urls } from "../../../fixtures/payloads";
import { extractMitataMetrics, JSON_RESULT_MARKER } from "../../../src/subprocess";
import {
  asyncApiLabel,
  renderPageAsync,
  renderPageSync,
  runSsrPreflight,
} from "../dist/server/ssr-entry.js";

const appDir = resolve(import.meta.dir, "..");
const solidVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/solid-js/package.json"), "utf8"),
).version;
const routerVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/@tanstack/solid-router/package.json"), "utf8"),
).version;

await runSsrPreflight("validated");

let sink = "";

group("SSR Sync", () => {
  bench("ssr.sync.home", async () => {
    sink = await renderPageSync(urls.home, "validated");
  });
  bench("ssr.sync.user_detail", async () => {
    sink = await renderPageSync(urls.userDetail, "validated");
  });
  bench("ssr.sync.deep_issue", async () => {
    sink = await renderPageSync(urls.deepIssueNoHash, "validated");
  });
  bench("ssr.sync.invalid_param", async () => {
    sink = await renderPageSync(urls.userDetailInvalid, "validated");
  });
});

group("SSR Async", () => {
  bench("ssr.async.home", async () => {
    sink = await renderPageAsync(urls.home, "validated");
  });
  bench("ssr.async.user_detail", async () => {
    sink = await renderPageAsync(urls.userDetail, "validated");
  });
  bench("ssr.async.deep_issue", async () => {
    sink = await renderPageAsync(urls.deepIssueNoHash, "validated");
  });
  bench("ssr.async.invalid_param", async () => {
    sink = await renderPageAsync(urls.userDetailInvalid, "validated");
  });
});

const raw = await run({ format: "quiet" });
const metrics = extractMitataMetrics(raw);

if (sink.length === 0) {
  throw new Error("Empty SSR sink");
}

console.log(
  `${JSON_RESULT_MARKER}${JSON.stringify({
    targetId: "tanstack-router-v2",
    targetName: "TanStack Router v2 RC (Solid 2)",
    solidVersion,
    routerVersion,
    asyncApiLabel,
    preflightPassed: true,
    metrics,
  })}`,
);
