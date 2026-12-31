/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

export type TargetId =
  | "solid-router"
  | "tanstack-router-v2"
  | "tanstack-router-v1"
  | "typed-routes-solid";

export interface TargetMetadata {
  readonly id: TargetId;
  readonly name: string;
  readonly appDirName: string;
  readonly packageName: string;
  readonly solidMajor: 1 | 2;
  readonly routerPackage: string;
  readonly expectedSolidVersion: string;
  readonly expectedRouterVersion: string;
}

export const TARGETS: readonly TargetMetadata[] = [
  {
    id: "solid-router",
    name: "Solid 2 Native (@solidjs/router)",
    appDirName: "solid-router",
    packageName: "@solid-benchmark/solid-router",
    solidMajor: 2,
    routerPackage: "@solidjs/router",
    expectedSolidVersion: "2.0.0-rc.16",
    expectedRouterVersion: "2.0.0-next.41",
  },
  {
    id: "tanstack-router-v2",
    name: "TanStack Router v2 RC (Solid 2)",
    appDirName: "tanstack-router-v2",
    packageName: "@solid-benchmark/tanstack-router-v2",
    solidMajor: 2,
    routerPackage: "@tanstack/solid-router",
    expectedSolidVersion: "2.0.0-rc.16",
    expectedRouterVersion: "2.0.0-rc.9",
  },
  {
    id: "tanstack-router-v1",
    name: "TanStack Router v1 (Solid 1.9)",
    appDirName: "tanstack-router-v1",
    packageName: "@solid-benchmark/tanstack-router-v1",
    solidMajor: 1,
    routerPackage: "@tanstack/solid-router",
    expectedSolidVersion: "1.9.21",
    expectedRouterVersion: "1.171.1",
  },
  {
    id: "typed-routes-solid",
    name: "@skyjt/typed-routes-solid (Solid 2)",
    appDirName: "typed-routes-solid",
    packageName: "@solid-benchmark/typed-routes-solid",
    solidMajor: 2,
    routerPackage: "@skyjt/typed-routes-solid",
    expectedSolidVersion: "2.0.0-rc.16",
    expectedRouterVersion: "workspace",
  },
] as const;

export interface ResolvedVersions {
  readonly id: TargetId;
  readonly name: string;
  readonly solidVersion: string;
  readonly routerPackage: string;
  readonly routerVersion: string;
}

export interface MicroMetric {
  readonly name: string;
  readonly avgNs: number;
  readonly p75Ns: number;
  readonly p99Ns: number;
  readonly opsPerSec: number;
}

export interface MicroWorkerResult {
  readonly targetId: TargetId;
  readonly targetName: string;
  readonly solidVersion: string;
  readonly routerVersion: string;
  readonly preflightPassed: boolean;
  readonly metrics: MicroMetric[];
}

export interface ReactivityWorkerResult {
  readonly targetId: TargetId;
  readonly targetName: string;
  readonly solidVersion: string;
  readonly routerVersion: string;
  readonly mount100LinksMs: number;
  readonly mount1000LinksMs: number;
  readonly activeStateNavMsPerNav: number;
  readonly sameRouteParamUsPerNav: number;
  readonly sameRouteMountCount: number;
  readonly searchOnlyUsPerNav: number;
  readonly searchOnlyParamsValidatorCalls: number;
  readonly searchOnlySearchValidatorCalls: number;
  readonly crossLayoutUsPerNav: number;
  readonly errorRecoveryUsPerCycle: number;
  readonly errorRecoveryMountCount: number;
  readonly domMutationsChecked: boolean;
}

export interface BrowserBenchmarkResult {
  readonly skipped: boolean;
  readonly reason?: string;
  readonly results: Array<{
    readonly targetId: TargetId;
    readonly targetName: string;
    readonly mount1000LinksMs: number;
    readonly clickNavMsPerNav: number;
    readonly paramNavMsPerNav: number;
    readonly searchNavMsPerNav: number;
  }>;
}

export interface SsrMicroWorkerResult {
  readonly targetId: TargetId;
  readonly targetName: string;
  readonly solidVersion: string;
  readonly routerVersion: string;
  readonly asyncApiLabel: string;
  readonly preflightPassed: boolean;
  readonly metrics: MicroMetric[];
}

export interface HttpScenarioResult {
  readonly scenario: string;
  readonly path: string;
  readonly requestsPerSec: number;
  readonly latencyAvgMs: number;
  readonly latencyP50Ms: number;
  readonly latencyP90Ms: number;
  readonly latencyP99Ms: number;
  readonly throughputMbSec: number;
  readonly errors: number;
  readonly timeouts: number;
  readonly non2xx: number;
}

export interface TargetHttpSummary {
  readonly targetId: TargetId;
  readonly name: string;
  readonly mode: "raw" | "validated" | "fullstack";
  readonly scenarios: HttpScenarioResult[];
  readonly avgRequestsPerSec: number;
  readonly p99LatencyMs: number;
  readonly baselineChildRssMb: number;
  readonly peakChildRssMb: number;
  readonly childRssDeltaMb: number;
  readonly childCpuPercent: number;
}

export interface BundleScenarioSize {
  readonly initialRawBytes: number;
  readonly initialGzipBytes: number;
  readonly initialBrotliBytes: number;
  readonly totalRawBytes: number;
  readonly totalGzipBytes: number;
  readonly totalBrotliBytes: number;
  readonly chunkCount: number;
  readonly medianLazyRawBytes: number;
  readonly medianLazyGzipBytes: number;
}

export interface TargetBundleResult {
  readonly targetId: TargetId;
  readonly name: string;
  readonly minimal: BundleScenarioSize;
  readonly full: BundleScenarioSize;
  readonly leakedServerSymbols?: string[];
}

export interface TypecheckScaleResult {
  readonly targetId: TargetId;
  readonly name: string;
  readonly routeCount: number;
  readonly checkTimeMs: number;
  readonly totalTimeMs: number;
  readonly instantiations: number;
  readonly types: number;
  readonly memoryMb: number;
  readonly exitCode: number;
  readonly hasTs2589: boolean;
}

export interface TypeSafetyScorecard {
  readonly targetId: TargetId;
  readonly name: string;
  readonly checks: Record<string, boolean>;
  readonly passed: number;
  readonly total: number;
}

export interface MemoryScenarioResult {
  readonly scenario: string;
  readonly iterations: number;
  readonly heapDeltaKb: number;
  readonly bytesPerOp: number;
  readonly finalRssMb: number;
  readonly rssDeltaMb: number;
}

export interface MemoryWorkerResult {
  readonly targetId: TargetId;
  readonly name: string;
  readonly scenarios: MemoryScenarioResult[];
}
