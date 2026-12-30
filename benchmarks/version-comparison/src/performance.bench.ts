/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { bench, group, summary } from "mitata";
import { versionTargets } from "./targets";
import { fixtures, createMockRoutes } from "./fixtures";
import { forceGc } from "./memory.bench";

export function registerPerformanceBenchmarks() {
  const sharedRouteConfig = {
    params: (raw: never) => ({ id: Number((raw as Record<string, unknown>).id) }),
    search: (raw: never) => raw as Record<string, unknown>,
  };

  // Group 0: Route Definition Instance Creation
  forceGc();
  group("0. Route Definition Instance Creation: defineRoute", () => {
    summary(() => {
      for (const target of versionTargets) {
        const defineRouteFn = target.defineRoute;
        const name = target.isCurrent
          ? "Current defineRoute (Prototype Shared)"
          : `${target.label} defineRoute`;
        bench(name, () => {
          defineRouteFn(sharedRouteConfig);
        });
      }
    });
  });

  // Group 1: Static Route Construction
  forceGc();
  group("1. URL Construction: Static Route", () => {
    summary(() => {
      for (const target of versionTargets) {
        const buildUrlFn = target.buildUrl;
        bench(`${target.label} buildUrl`, () => {
          buildUrlFn(fixtures.static.pattern);
        });
      }
    });
  });

  // Group 2: Dynamic Single Parameter
  forceGc();
  group("2. URL Construction: Dynamic Single Parameter", () => {
    summary(() => {
      for (const target of versionTargets) {
        const buildUrlFn = target.buildUrl;
        bench(`${target.label} buildUrl`, () => {
          buildUrlFn(fixtures.singleParam.pattern, { params: fixtures.singleParam.params });
        });
      }
    });
  });

  // Group 3: Complex Multi-Param + Array Search + Hash
  forceGc();
  group("3. URL Construction: Complex Multi-Param + Array Search + Hash", () => {
    summary(() => {
      for (const target of versionTargets) {
        const buildUrlFn = target.buildUrl;
        bench(`${target.label} buildUrl`, () => {
          buildUrlFn(fixtures.complex.pattern, {
            params: fixtures.complex.params,
            search: fixtures.complex.search,
            hash: fixtures.complex.hash,
          });
        });
      }
    });
  });

  // Group 4: URL Parsing
  forceGc();
  group("4. URL Parsing: Host & Pathname Extraction", () => {
    summary(() => {
      for (const target of versionTargets) {
        const parseFastUrlFn = target.parseFastUrl;
        if (parseFastUrlFn === undefined) {
          bench(`${target.label} new URL(url) (C++ Host Allocation)`, () => {
            const url = new URL(fixtures.urls.full);
            return url.pathname;
          });
        } else {
          const name = target.isCurrent
            ? "Current parseFastUrl (Monomorphic ParsedUrl)"
            : `${target.label} parseFastUrl`;
          bench(name, () => {
            parseFastUrlFn(fixtures.urls.full);
          });
        }
      }
    });
  });

  // Group 5: Query Parameter Parsing
  forceGc();
  group("5. Query Parameter Parsing: Multi-key & Arrays", () => {
    summary(() => {
      for (const target of versionTargets) {
        const normalizeFn = target.normalizeSearchParams;
        bench(`${target.label} normalizeSearchParams`, () => {
          normalizeFn(fixtures.urls.query);
        });
      }
    });
  });

  // Group 6: Full Middleware Pipeline
  const middlewares = versionTargets.map((target) => {
    const routes = createMockRoutes(
      target.defineRoute as unknown as Parameters<typeof createMockRoutes>[0],
    );
    return {
      label: `${target.label} createMiddleware`,
      middleware: target.createMiddleware(routes),
    };
  });
  const dummyNext = async () => new Response("fallback");

  forceGc();
  group("6. Full Middleware Request Pipeline", () => {
    summary(() => {
      for (const { label, middleware } of middlewares) {
        bench(label, async () => {
          await middleware(fixtures.urls.request, dummyNext);
        });
      }
    });
  });
}
