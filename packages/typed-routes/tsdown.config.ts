/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    server: "src/server.ts",
    "openapi/index": "src/openapi/index.ts",
    "client/index": "src/client/request-client.ts",
    "adapters/bun": "src/adapters/bun.ts",
    "adapters/node": "src/adapters/node.ts",
    "vite/index": "src/vite/index.ts",
  },
  alias: {
    "~": "./src",
    "@": "./src",
  },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  deps: {
    neverBundle: [
      "filesystem-routing",
      "filesystem-routing/api",
      "filesystem-routing/vite",
      "vite",
    ],
  },
  outExtensions: () => ({
    js: ".js",
    dts: ".d.ts",
  }),
});
