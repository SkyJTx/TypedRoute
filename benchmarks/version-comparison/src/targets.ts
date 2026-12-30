/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import * as current from "@skyjt/typed-routes";
import * as v011 from "@skyjt/typed-routes-v0.1.1";
import * as v021 from "@skyjt/typed-routes-v0.2.1";
import * as v030 from "@skyjt/typed-routes-v0.3.0";
import * as v040 from "@skyjt/typed-routes-v0.4.0";
import * as v063 from "@skyjt/typed-routes-v0.6.3";
import * as v070 from "@skyjt/typed-routes-v0.7.0";
import * as v080 from "@skyjt/typed-routes-v0.8.0";
import * as v091 from "@skyjt/typed-routes-v0.9.1";

export type DefineRouteFn = (cfg: Record<string, unknown>) => unknown;
export type BuildUrlFn = (pattern: string, options?: Record<string, unknown>) => string;
export type ParseFastUrlFn = (url: string) => unknown;
export type NormalizeSearchParamsFn = (query: string) => unknown;
export type CreateMiddlewareFn = (
  routes: unknown,
) => (request: Request, next: () => Promise<Response>) => Response | Promise<Response>;

export interface VersionTarget {
  readonly id: string;
  readonly label: string;
  readonly isCurrent: boolean;
  readonly defineRoute: DefineRouteFn;
  readonly buildUrl: BuildUrlFn;
  readonly parseFastUrl: ParseFastUrlFn | undefined;
  readonly normalizeSearchParams: NormalizeSearchParamsFn;
  readonly createMiddleware: CreateMiddlewareFn;
}

interface RawVersionModule {
  readonly defineRoute: unknown;
  readonly buildUrl: unknown;
  readonly parseFastUrl?: unknown;
  readonly normalizeSearchParams: unknown;
  readonly createMiddleware: unknown;
}

function createTarget(
  id: string,
  label: string,
  mod: RawVersionModule,
  isCurrent: boolean = false,
): VersionTarget {
  return {
    id,
    label,
    isCurrent,
    defineRoute: mod.defineRoute as DefineRouteFn,
    buildUrl: mod.buildUrl as BuildUrlFn,
    parseFastUrl:
      typeof mod.parseFastUrl === "function" ? (mod.parseFastUrl as ParseFastUrlFn) : undefined,
    normalizeSearchParams: mod.normalizeSearchParams as NormalizeSearchParamsFn,
    createMiddleware: mod.createMiddleware as CreateMiddlewareFn,
  };
}

export const versionTargets: readonly VersionTarget[] = [
  createTarget("v0.1.1", "Published v0.1.1", v011),
  createTarget("v0.2.1", "Published v0.2.1", v021),
  createTarget("v0.3.0", "Published v0.3.0", v030),
  createTarget("v0.4.0", "Published v0.4.0", v040),
  createTarget("v0.6.3", "Published v0.6.3", v063),
  createTarget("v0.7.0", "Published v0.7.0", v070),
  createTarget("v0.8.0", "Published v0.8.0", v080),
  createTarget("v0.9.1", "Published v0.9.1", v091),
  createTarget("current", "Current", current, true),
];

export { current, v011, v021, v030, v040, v063, v070, v080, v091 };
