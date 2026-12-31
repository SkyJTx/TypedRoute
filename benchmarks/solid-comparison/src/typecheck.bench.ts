/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateRouteSpecs } from "../fixtures/route-specs";
import { appDirFor } from "./subprocess";
import { TARGETS, type TargetMetadata, type TypecheckScaleResult, type TypeSafetyScorecard } from "./types";

const SCALES = [10, 50, 150, 300] as const;

function tscDirFor(target: TargetMetadata): string {
  return resolve(appDirFor(target), ".generated-tsc");
}

function writeTsConfig(dir: string, jsxImportSource: string) {
  writeFileSync(
    resolve(dir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          jsx: "preserve",
          jsxImportSource,
        },
        include: ["./**/*.ts", "./**/*.tsx"],
      },
      null,
      2,
    ),
  );
}

function generateScaleProject(target: TargetMetadata, routeCount: number): string {
  const dir = resolve(tscDirFor(target), `scale-${routeCount}`);
  mkdirSync(dir, { recursive: true });
  const specs = generateRouteSpecs(routeCount);
  const jsxImportSource = target.solidMajor === 1 ? "solid-js" : "@solidjs/web";
  writeTsConfig(dir, jsxImportSource);

  const sampleSpecs = specs.filter((s) => !s.isCatchAll).slice(0, 50);

  if (target.id === "solid-router") {
    const routesCode = specs
      .map((s) => {
        const filters = s.numberParams.length
          ? `matchFilters: { ${s.numberParams.map((p) => `${p}: int`).join(", ")} }, `
          : "";
        const search = s.hasSearch
          ? `search: v.object({ tab: v.optional(v.string(), "overview"), page: v.optional(v.number(), 1) }), `
          : "";
        return `  { path: ${JSON.stringify(s.pattern)}, ${filters}${search}component: () => null },`;
      })
      .join("\n");
    const calls = sampleSpecs
      .map((s, i) => {
        const parts = s.pattern.split("/").filter(Boolean);
        let expr = "Router.paths";
        for (const p of parts) {
          if (p.startsWith(":")) {
            const name = p.slice(1);
            expr += `(${s.numberParams.includes(name) ? i + 1 : `"org-${i}"`})`;
          } else {
            expr += `.${p.replace(/-/g, '["' + p + '"]')}`;
          }
        }
        // safer bracket syntax for hyphenated segments
        const safeExpr = parts.reduce((acc, p) => {
          if (p.startsWith(":")) {
            const name = p.slice(1);
            return `${acc}(${s.numberParams.includes(name) ? i + 1 : `"org-${i}"`})`;
          }
          return `${acc}[${JSON.stringify(p)}]`;
        }, "Router.paths");
        void expr;
        return `export const u${i} = ${safeExpr}(${s.hasSearch ? `{ tab: "t${i}", page: ${i + 1} }` : ""});`;
      })
      .join("\n");

    writeFileSync(
      resolve(dir, "app.ts"),
      `import { createRouter, defineRoutes, int } from "@solidjs/router";\nimport * as v from "valibot";\n\nconst routes = defineRoutes([\n${routesCode}\n]);\nexport const Router = createRouter({ routes });\n${calls}\n`,
    );
  } else if (target.id === "typed-routes-solid") {
    const routeDefs = specs
      .filter((s) => s.numberParams.length > 0 || s.stringParams.length > 0 || s.hasSearch)
      .map((s) => {
        const opts: string[] = [];
        const paramFields = [
          ...s.numberParams.map((p) => `${p}: v.number()`),
          ...s.stringParams.map((p) => `${p}: v.string()`),
        ];
        if (paramFields.length > 0) {
          opts.push(`params: v.object({ ${paramFields.join(", ")} })`);
        }
        if (s.hasSearch) {
          opts.push(
            `search: v.object({ tab: v.optional(v.string(), "overview"), page: v.optional(v.number(), 1) })`,
          );
        }
        return `const r_${s.id} = defineRoute({ ${opts.join(", ")} });`;
      })
      .join("\n");
    const manifestEntries = specs
      .map((s) => {
        const hasSchema =
          s.numberParams.length > 0 || s.stringParams.length > 0 || s.hasSearch;
        const routeRef = hasSchema
          ? `, $$route: { require: () => ({ route: r_${s.id} }) }`
          : "";
        return `  { path: ${JSON.stringify(s.pattern)}, page: true${routeRef} },`;
      })
      .join("\n");
    const calls = sampleSpecs
      .map((s, i) => {
        const paramsObj: Record<string, string | number> = {};
        for (const p of s.numberParams) paramsObj[p] = i + 1;
        for (const p of s.stringParams) paramsObj[p] = `org-${i}`;
        const hasParams = Object.keys(paramsObj).length > 0;
        const optsParts: string[] = [];
        if (hasParams) optsParts.push(`params: ${JSON.stringify(paramsObj)}`);
        if (s.hasSearch) optsParts.push(`search: { tab: "t${i}", page: ${i + 1} }`);
        const opts = optsParts.length > 0 ? `, { ${optsParts.join(", ")} }` : "";
        return `export const u${i} = paths.build(${JSON.stringify(s.pattern)}${opts});`;
      })
      .join("\n");

    writeFileSync(
      resolve(dir, "app.ts"),
      `import { createRouter, defineRoute } from "@skyjt/typed-routes-solid";\nimport * as v from "valibot";\n\n${routeDefs}\nconst manifest = [\n${manifestEntries}\n] as const;\nexport const { paths } = createRouter<typeof manifest>({ routes: [] });\n${calls}\n`,
    );
  } else {
    const defs = specs
      .map((s) => {
        const paramsOpt = s.numberParams.length
          ? `params: { parse: (raw: Record<string, string>) => ({ ${s.numberParams.map((p) => `${p}: Number(raw.${p})`).join(", ")}${s.stringParams.length ? ", " + s.stringParams.map((p) => `${p}: raw.${p}`).join(", ") : ""} }), stringify: (p: { ${s.numberParams.map((p) => `${p}: number`).join("; ")}${s.stringParams.length ? "; " + s.stringParams.map((p) => `${p}: string`).join("; ") : ""} }) => ({ ${[...s.numberParams, ...s.stringParams].map((p) => `${p}: String(p.${p})`).join(", ")} }) }, `
          : "";
        const searchOpt = s.hasSearch
          ? `validateSearch: v.object({ tab: v.optional(v.string(), "overview"), page: v.optional(v.number(), 1) }), `
          : "";
        return `const r_${s.id} = createRoute({ getParentRoute: () => rootRoute, path: ${JSON.stringify(s.tanstackPattern)}, ${paramsOpt}${searchOpt}component: () => null });`;
      })
      .join("\n");
    const children = specs.map((s) => `r_${s.id}`).join(", ");
    const calls = sampleSpecs
      .map((s, i) => {
        const paramsObj: Record<string, string | number> = {};
        for (const p of s.numberParams) paramsObj[p] = i + 1;
        for (const p of s.stringParams) paramsObj[p] = `org-${i}`;
        const hasParams = Object.keys(paramsObj).length > 0;
        const fields = [`to: ${JSON.stringify(s.tanstackPattern)}`];
        if (hasParams) fields.push(`params: ${JSON.stringify(paramsObj)}`);
        if (s.hasSearch) fields.push(`search: { tab: "t${i}", page: ${i + 1} }`);
        return `export const u${i} = router.buildLocation({ ${fields.join(", ")} }).href;`;
      })
      .join("\n");

    writeFileSync(
      resolve(dir, "app.ts"),
      `import { createRootRoute, createRoute, createRouter } from "@tanstack/solid-router";\nimport * as v from "valibot";\n\nconst rootRoute = createRootRoute({});\n${defs}\nconst routeTree = rootRoute.addChildren([${children}]);\nexport const router = createRouter({ routeTree });\ndeclare module "@tanstack/solid-router" {\n  interface Register {\n    router: typeof router;\n  }\n}\n${calls}\n`,
    );
  }

  return dir;
}

async function runTscDiagnostics(cwd: string, projDir: string): Promise<{
  checkTimeMs: number;
  totalTimeMs: number;
  instantiations: number;
  types: number;
  memoryMb: number;
  exitCode: number;
  hasTs2589: boolean;
}> {
  const tscBin = resolve(cwd, "node_modules/.bin/tsc");
  const proc = Bun.spawn([tscBin, "-p", resolve(projDir, "tsconfig.json"), "--noEmit", "--extendedDiagnostics"], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const combined = stdout + "\n" + stderr;

  const parseNum = (re: RegExp) => {
    const m = combined.match(re);
    return m ? Number(m[1].replace(/,/g, "")) : 0;
  };
  const parseSec = (re: RegExp) => {
    const m = combined.match(re);
    return m ? Math.round(Number(m[1]) * 1000) : 0;
  };

  return {
    checkTimeMs: parseSec(/Check time:\s+([\d.]+)s/),
    totalTimeMs: parseSec(/Total time:\s+([\d.]+)s/),
    instantiations: parseNum(/Instantiations:\s+([\d,]+)/),
    types: parseNum(/Types:\s+([\d,]+)/),
    memoryMb: Number((parseNum(/Memory used:\s+([\d,]+)K/) / 1024).toFixed(1)),
    exitCode,
    hasTs2589: combined.includes("TS2589"),
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

async function evaluateTypeSafetyScorecard(target: TargetMetadata): Promise<TypeSafetyScorecard> {
  const dir = resolve(tscDirFor(target), "safety");
  mkdirSync(dir, { recursive: true });
  const appDir = appDirFor(target);
  const jsxImportSource = target.solidMajor === 1 ? "solid-js" : "@solidjs/web";
  writeTsConfig(dir, jsxImportSource);

  const checks: Record<string, boolean> = {};
  const checkFile = resolve(dir, "check.tsx");
  const tsconfigPath = resolve(dir, "tsconfig.json");
  const tscBin = resolve(appDir, "node_modules/.bin/tsc");

  const runCheck = async (code: string, expectError: boolean): Promise<{ ok: boolean; output: string }> => {
    writeFileSync(checkFile, code);
    const proc = Bun.spawn([tscBin, "-p", tsconfigPath, "--noEmit"], {
      cwd: appDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, codeExit] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    rmSync(checkFile, { force: true });
    return {
      ok: expectError ? codeExit !== 0 : codeExit === 0,
      output: stdout + "\n" + stderr,
    };
  };

  const writeCheck = async (code: string, expectError: boolean): Promise<boolean> => {
    const res = await runCheck(code, expectError);
    return res.ok;
  };

  if (target.id === "solid-router") {
    const base = `import { createRouter, defineRoutes, int } from "@solidjs/router";
import * as v from "valibot";
const R = createRouter({ routes: defineRoutes([
  { path: "/", component: () => null },
  { path: "/users/:id", matchFilters: { id: int }, search: v.object({ tab: v.optional(v.string(), "a") }), component: () => null },
])});\n`;
    const control = await runCheck(base + `export const ok = R.paths.users(1)({ tab: "a" });`, false);
    if (!control.ok) {
      throw new Error(`Positive control failed for ${target.id}:\n${control.output}`);
    }
    checks.pathTypo = await writeCheck(base + `R.paths.nonexistent();`, true);
    checks.missingParam = await writeCheck(base + `R.paths.users();`, true);
    checks.wrongParamType = await writeCheck(base + `R.paths.users("not-a-number");`, true);
    checks.wrongSearchType = await writeCheck(base + `R.paths.users(1)({ tab: 123 });`, true);
    checks.unknownSearchKey = await writeCheck(base + `R.paths.users(1)({ nope: "x" });`, true);
    checks.crossAppLinks = false; // Not built into @solidjs/router
    checks.checkedValidationError = false; // No [data, error] tuple contract
  } else if (target.id === "typed-routes-solid") {
    const base = `import { createRouter, defineRoute } from "@skyjt/typed-routes-solid";
import * as v from "valibot";
const userRoute = defineRoute({
  params: v.object({ id: v.number() }),
  search: v.object({ tab: v.optional(v.string(), "a") }),
});
const manifest = [
  { path: "/", page: true },
  { path: "/users/:id", page: true, $$route: { require: () => ({ route: userRoute }) } },
] as const;
const admin = [{ path: "/audit/:reportId", page: true }] as const;
const { paths } = createRouter<typeof manifest, { admin: typeof admin }>({ routes: [] });\n`;
    const control = await runCheck(
      base + `export const ok = paths.build("/users/:id", { params: { id: 1 }, search: { tab: "a" } });`,
      false,
    );
    if (!control.ok) {
      throw new Error(`Positive control failed for ${target.id}:\n${control.output}`);
    }
    checks.pathTypo = await writeCheck(base + `paths.build("/nonexistent");`, true);
    checks.missingParam = await writeCheck(base + `paths.build("/users/:id");`, true);
    checks.wrongParamType = await writeCheck(
      base + `paths.build("/users/:id", { params: { id: "not-a-number" } });`,
      true,
    );
    checks.wrongSearchType = await writeCheck(
      base + `paths.build("/users/:id", { params: { id: 1 }, search: { tab: 123 } });`,
      true,
    );
    checks.unknownSearchKey = await writeCheck(
      base + `paths.build("/users/:id", { params: { id: 1 }, search: { nope: "x" } });`,
      true,
    );
    checks.crossAppLinks = await writeCheck(
      base + `const ok: string = paths.build("admin", "/audit/:reportId", { params: { reportId: "1" } }); void ok;`,
      false,
    );
    checks.checkedValidationError = await writeCheck(
      base + `function C() { const [p] = userRoute.useParams(); const n: number = p().id; void n; return null; } void C;`,
      true,
    );
  } else {
    const base = `import { createRootRoute, createRoute, createRouter } from "@tanstack/solid-router";
import * as v from "valibot";
const root = createRootRoute({});
const home = createRoute({ getParentRoute: () => root, path: "/" });
const user = createRoute({
  getParentRoute: () => root,
  path: "/users/$id",
  params: { parse: (r: { id: string }) => ({ id: Number(r.id) }), stringify: (p: { id: number }) => ({ id: String(p.id) }) },
  validateSearch: v.object({ tab: v.optional(v.string(), "a") }),
});
const router = createRouter({ routeTree: root.addChildren([home, user]) });
declare module "@tanstack/solid-router" {
  interface Register {
    router: typeof router;
  }
}\n`;
    const control = await runCheck(
      base + `export const ok = router.buildLocation({ to: "/users/$id", params: { id: 1 }, search: { tab: "a" } });`,
      false,
    );
    if (!control.ok) {
      throw new Error(`Positive control failed for ${target.id}:\n${control.output}`);
    }
    checks.pathTypo = await writeCheck(base + `router.buildLocation({ to: "/nonexistent" });`, true);
    checks.missingParam = await writeCheck(base + `router.buildLocation({ to: "/users/$id" });`, true);
    checks.wrongParamType = await writeCheck(
      base + `router.buildLocation({ to: "/users/$id", params: { id: "bad" } });`,
      true,
    );
    checks.wrongSearchType = await writeCheck(
      base + `router.buildLocation({ to: "/users/$id", params: { id: 1 }, search: { tab: 123 } });`,
      true,
    );
    checks.unknownSearchKey = await writeCheck(
      base + `router.buildLocation({ to: "/users/$id", params: { id: 1 }, search: { nope: "x" } });`,
      true,
    );
    checks.crossAppLinks = false;
    checks.checkedValidationError = false;
  }

  const vals = Object.values(checks);
  return {
    targetId: target.id,
    name: target.name,
    checks,
    passed: vals.filter(Boolean).length,
    total: vals.length,
  };
}

export async function runTypecheckBenchmarks(): Promise<{
  scaling: TypecheckScaleResult[];
  scorecards: TypeSafetyScorecard[];
}> {
  console.log("=========================================================================");
  console.log("  PHASE 5: TYPESCRIPT SCALING & TYPE-SAFETY SCORECARD");
  console.log("=========================================================================\n");

  for (const target of TARGETS) {
    rmSync(tscDirFor(target), { recursive: true, force: true });
    mkdirSync(tscDirFor(target), { recursive: true });
  }

  const scaling: TypecheckScaleResult[] = [];
  const scorecards: TypeSafetyScorecard[] = [];

  try {
    for (const target of TARGETS) {
      const appDir = appDirFor(target);
      for (const scale of SCALES) {
        const projDir = generateScaleProject(target, scale);
        const runs = [];
        for (let i = 0; i < 3; i++) {
          runs.push(await runTscDiagnostics(appDir, projDir));
        }
        const res: TypecheckScaleResult = {
          targetId: target.id,
          name: target.name,
          routeCount: scale,
          checkTimeMs: median(runs.map((r) => r.checkTimeMs)),
          totalTimeMs: median(runs.map((r) => r.totalTimeMs)),
          instantiations: median(runs.map((r) => r.instantiations)),
          types: median(runs.map((r) => r.types)),
          memoryMb: median(runs.map((r) => r.memoryMb)),
          exitCode: runs[0].exitCode,
          hasTs2589: runs.some((r) => r.hasTs2589),
        };
        scaling.push(res);
        console.log(
          `    [${target.id}] N=${String(scale).padStart(3)} -> Check: ${res.checkTimeMs}ms | Inst: ${res.instantiations.toLocaleString()} | Mem: ${res.memoryMb}MB | exit=${res.exitCode}${res.hasTs2589 ? " (TS2589!)" : ""}`,
        );
      }
    }

    console.log("\n| Target                              | N   | Check (ms) | Instantiations | Types    | Mem (MB) | Exit |");
    console.log("| :---------------------------------- | --: | ---------: | -------------: | -------: | -------: | ---: |");
    for (const r of scaling) {
      console.log(
        `| ${r.name.padEnd(35)} | ${String(r.routeCount).padStart(3)} | ${String(r.checkTimeMs).padStart(10)} | ${r.instantiations.toLocaleString().padStart(14)} | ${r.types.toLocaleString().padStart(8)} | ${String(r.memoryMb).padStart(8)} | ${String(r.exitCode).padStart(4)} |`,
      );
    }

    console.log("\n>>> Running @ts-expect-error / static type-safety matrix...");
    for (const target of TARGETS) {
      scorecards.push(await evaluateTypeSafetyScorecard(target));
    }

    const checkCols = [
      "pathTypo",
      "missingParam",
      "wrongParamType",
      "wrongSearchType",
      "unknownSearchKey",
      "crossAppLinks",
      "checkedValidationError",
    ];
    console.log(
      "\n| Target                              | " + checkCols.join(" | ") + " | Score |",
    );
    console.log(
      "| :---------------------------------- | " + checkCols.map(() => ":---:").join(" | ") + " | ----: |",
    );
    for (const sc of scorecards) {
      console.log(
        `| ${sc.name.padEnd(35)} | ${checkCols.map((c) => (sc.checks[c] ? "PASS" : "—").padEnd(c.length)).join(" | ")} | ${`${sc.passed}/${sc.total}`.padStart(5)} |`,
      );
    }
    console.log("");
  } finally {
    for (const target of TARGETS) {
      rmSync(tscDirFor(target), { recursive: true, force: true });
    }
  }
  return { scaling, scorecards };
}

if (import.meta.main) {
  runTypecheckBenchmarks().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
