/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSON_RESULT_MARKER } from "../../../src/subprocess";

// Register DOM globals BEFORE dynamically importing compiled client bundle
const dom = await import("happy-dom");
const windowInstance = new dom.Window({ url: "http://localhost/" });
const EXPLICIT_GLOBALS = new Set([
  "window",
  "document",
  "navigator",
  "history",
  "location",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "MutationObserver",
  "SVGElement",
  "DocumentFragment",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]);
for (const key of Object.getOwnPropertyNames(windowInstance)) {
  if (!EXPLICIT_GLOBALS.has(key) && !(key in globalThis)) {
    try {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        get: () => (windowInstance as any)[key],
      });
    } catch {
      // Skip non-configurable globals
    }
  }
}
for (const key of EXPLICIT_GLOBALS) {
  try {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value:
        key === "window"
          ? windowInstance
          : key === "requestAnimationFrame"
            ? (cb: FrameRequestCallback) => setTimeout(cb, 0)
            : key === "cancelAnimationFrame"
              ? (id: any) => clearTimeout(id)
              : (windowInstance as any)[key],
    });
  } catch {}
}

const appDir = resolve(import.meta.dir, "..");
const solidVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/solid-js/package.json"), "utf8"),
).version;
const routerVersion = JSON.parse(
  readFileSync(resolve(appDir, "node_modules/@solidjs/router/package.json"), "utf8"),
).version;

const mod = await import("../dist/client-bench/client-bench.js");
const result = await mod.runClientBenchmarks();

console.log(
  `${JSON_RESULT_MARKER}${JSON.stringify({
    targetId: "solid-router",
    targetName: "Solid 2 Native (@solidjs/router)",
    solidVersion,
    routerVersion,
    ...result,
  })}`,
);
await windowInstance.happyDOM.close();
process.exit(0);
