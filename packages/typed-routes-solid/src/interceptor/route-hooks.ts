/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { Component } from "solid-js";
import type { RouteSectionProps } from "@solidjs/router";
import type { SolidRouteConfig } from "~/types/solid-route";

export const SOLID_ROUTE_WRAP_COMPONENT: unique symbol = /* @__PURE__ */ Symbol.for(
  "typed-routes-solid.wrapComponent",
);
export const SOLID_ROUTE_PRELOAD: unique symbol = /* @__PURE__ */ Symbol.for(
  "typed-routes-solid.runPreload",
);

export interface SolidRouteInterceptHooks {
  readonly config?: SolidRouteConfig<unknown, unknown, unknown, unknown, unknown>;
  [SOLID_ROUTE_WRAP_COMPONENT]?: (
    RawComp: Component<RouteSectionProps>,
    getRouteConfig: () => SolidRouteConfig<unknown, unknown, unknown, unknown, unknown>,
  ) => Component<RouteSectionProps>;
  [SOLID_ROUTE_PRELOAD]?: (
    args: Record<string, unknown>,
    currentConfig: SolidRouteConfig<unknown, unknown, unknown, unknown, unknown>,
  ) => unknown;
}
