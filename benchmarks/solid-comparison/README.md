# Solid Typed Routes Comparison Benchmark (`@benchmarks/solid-comparison`)

Process-isolated, workspace-in-workspace benchmark suite comparing **four explicit SolidJS typed routing contenders**:

1. **Solid 2 Native (`@solidjs/router`)** — `apps/solid-router` (`solid-js@2.0.0-rc.16`, `@solidjs/router@2.0.0-next.41`)
2. **TanStack Router v2 RC (Solid 2)** — `apps/tanstack-router-v2` (`solid-js@2.0.0-rc.16`, `@tanstack/solid-router@2.0.0-rc.9`)
3. **TanStack Router v1 Stable (Solid 1.9)** — `apps/tanstack-router-v1` (`solid-js@1.9.21`, `@tanstack/solid-router@1.171.1`, `vite-plugin-solid`)
4. **`@skyjt/typed-routes-solid` (Solid 2)** — `apps/typed-routes-solid` (`solid-js@2.0.0-rc.16`, workspace packages)

---

## Architecture & Fairness Rules

- **Workspace-in-Workspace Isolation**: Solid 1.9 and Solid 2.0 RC dependencies are quarantined inside each sub-workspace app so monorepo packages remain uncontaminated.
- **Process Isolation**: Every phase runs each contender inside its own `Bun.spawn` child process to eliminate JIT tier pollution, DOM global leakage, `builderCache` cross-talk, and GC interference.
- **Two Validation Tiers**: Tier 1 (raw unvalidated routing) and Tier 2 (Valibot-validated routing with identical runtime coerced `number` outputs).
- **Preflight Correctness Gates**: Every phase verifies exact href strings, parsed/coerced params and search values, and graceful error handling (HTTP 200 fallback, never 500) before timing begins.
- **Honest Solid 2 vs Solid 1 SSR APIs**: Solid 2 contenders use `renderToString` and `await renderToStream(...)` (since `renderToStringAsync` was removed in Solid 2). Solid 1 uses `renderToString` and `renderToStringAsync`.
- **Invalid-Param Query-String Symmetry**: `urls.userDetailInvalid` carries `?tab=settings` (and Phase 2A error recovery uses `/users/invalid?tab=ok`) to match the valid URL shape. Both TanStack Router v1 and v2 drop `router.state.matches` to `[]` (rendering empty HTML during SSR) when `params.parse` throws simultaneously with a `validateSearch` default-value search rewrite on bare `/users/invalid`, whereas Solid 2 Native and `@skyjt/typed-routes-solid` handle `/users/invalid` even without query params.

---

## Phases

| Phase | Script | Measures |
| :--- | :--- | :--- |
| **1. Core Microbenchmarks** | `bench:micro` | URL building, standalone `router.match()` scaling (`N=10, 50, 250`) with equalized `matchFilters`, validation & lazy bypass (Mitata) |
| **2A. Client Reactivity & DOM** | `bench:reactivity` | 100/1000 link mount, active-state nav, param/search isolation, error recovery with Valibot parity across all contenders (`happy-dom` on compiled client bundles) |
| **2B. Real Browser (Optional)** | `bench:browser` | Real `.click()` + DOM-commit measurement in headless Chromium via Playwright (with `channel: "chromium"` fallback; auto-skips if Chromium is not installed) |
| **3A/3B. SSR Micro & Live HTTP** | `bench:ssr` | Sync/async SSR microbenchmarks + `Bun.serve` + Autocannon live load tests with concurrent warmups (`raw` & `validated`) |
| **3C. Full-Stack Mixed Track** | `bench:fullstack` | Separate leaderboard with concurrent warmups: unified middleware (`typed-routes-solid`) vs Hono API + SSR |
| **4. Production Bundle Size** | `bench:bundle` | Vite minimal (3-route) vs full (50-route code-split) Raw/Gzip/Brotli + server symbol leak audit |
| **5. TypeScript Scaling & Safety** | `bench:typecheck` | `tsc --extendedDiagnostics` at `N=10, 50, 150, 300` + 7-check static safety scorecard |
| **6. Memory & Leak Audit** | `bench:memory` | `Bun.gc(true)` heap retention over 50k URL builds, 10k SPA navs, and 10k SSR renders |

---

## Commands

```bash
# Run the full suite (writes results/latest.json)
bun --filter @benchmarks/solid-comparison bench

# Run individual phases
bun --filter @benchmarks/solid-comparison bench:micro
bun --filter @benchmarks/solid-comparison bench:reactivity
bun --filter @benchmarks/solid-comparison bench:browser
bun --filter @benchmarks/solid-comparison bench:ssr
bun --filter @benchmarks/solid-comparison bench:fullstack
bun --filter @benchmarks/solid-comparison bench:bundle
bun --filter @benchmarks/solid-comparison bench:typecheck
bun --filter @benchmarks/solid-comparison bench:memory

# Install Chromium for Phase 2B (optional)
bunx playwright install chromium
```
