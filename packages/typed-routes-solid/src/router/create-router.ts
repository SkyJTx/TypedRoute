/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import {
  createRouter as createSolidRouter,
  type RouteDefinition,
} from "@solidjs/router";
import {
  createPaths,
  type AppManifestMap,
} from "@skyjt/typed-routes";
import { createBoundLink } from "~/components/link";
import { useNavigate } from "~/hooks/use-navigate";
import { createFastRouteMatcher } from "~/router/route-matcher";
import type {
  RouterConfig,
  RouterPaths,
  TypedLinkComponent,
  TypedNavigateFn,
} from "~/types/solid-route";

export type { RouterConfig, RouterPaths } from "~/types/solid-route";

/**
 * Creates a SolidJS router instance bound to the primary route manifest and optional external application manifests.
 */
export function createRouter<
  const TManifest extends readonly unknown[],
  TApps extends AppManifestMap = Record<string, never>,
>(config: RouterConfig<RouteDefinition[], TApps>) {
  const routerInstance = createSolidRouter(config);
  const corePaths = createPaths<TManifest, TApps>(config.apps);

  const paths: RouterPaths<TManifest, TApps> = {
    ...(routerInstance.paths as Record<string, unknown> | undefined),
    build: corePaths.build,
  };

  const boundLink: TypedLinkComponent<TManifest, TApps> = createBoundLink<
    TManifest,
    TApps
  >(config.apps, {
    base: config.base,
    explicitLinks: config.explicitLinks,
    links: config.links,
  });

  const boundUseNavigate = (): TypedNavigateFn<TManifest, TApps> =>
    useNavigate<TManifest, TApps>(config.apps);

  const fastMatch = createFastRouteMatcher(config.routes, {
    base: config.base,
    transformUrl: config.transformUrl,
    fallback: (url: string) => routerInstance.match(url),
  });

  return {
    Router: routerInstance,
    paths,
    Link: boundLink,
    useNavigate: boundUseNavigate,
    routes: routerInstance.routes,
    config: routerInstance.config,
    match: fastMatch,
  };
}
