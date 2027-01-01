/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import {
  addEvent,
  claimElement,
  className,
  effect,
  escape,
  getNextElement,
  insert,
  isServer,
  setAttribute,
  ssr,
  ssrAttribute,
  ssrHydrationKey,
  ssrLinkClaim,
  template,
  type JSX,
} from "@solidjs/web";
import { getOwner } from "solid-js";
import {
  buildCrossAppUrl,
  buildUrl,
  type AppManifestMap,
  type CrossAppConfigs,
  type ExternalAppConfig,
  type ExtractRoutePaths,
} from "@skyjt/typed-routes";
import type {
  CrossAppLinkProps,
  LinkProps,
  TypedLinkComponent,
} from "~/types/solid-route";
import { isUnsafeUrlProtocol, sanitizeLinkHref } from "~/utils/url-safety";
import { attachActiveLink, type ActiveLinkOptions } from "./active-links";

interface InternalLinkProps extends Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  app?: string;
  to: string;
  params?: Record<string, unknown>;
  search?: Record<string, unknown>;
  hash?: string;
  apps?: Record<string, ExternalAppConfig>;
}

const SSR_LINK_TMPL = ["<a", "", "", ">", "</a>"];
let linkTemplate: (() => Element) | undefined;

function getLinkTemplate(): () => Element {
  if (!linkTemplate) {
    linkTemplate = template("<a>");
  }
  return linkTemplate;
}

function resolveLinkHref(
  rawProps: InternalLinkProps,
  boundApps: Record<string, ExternalAppConfig | undefined> | undefined,
): string {
  if (isUnsafeUrlProtocol(rawProps.to)) {
    return "about:blank";
  }
  const hasOptions =
    rawProps.params !== undefined ||
    rawProps.search !== undefined ||
    rawProps.hash !== undefined;
  let resolved: string;
  const appName = rawProps.app;
  if (typeof appName === "string" && appName.length > 0) {
    const activeApps = rawProps.apps ?? boundApps;
    const appConfig = activeApps?.[appName];
    if (!appConfig) {
      throw new Error(
        `Unknown external application "${appName}". Register its baseUrl in createRouter({ apps }) or pass apps to <Link>.`,
      );
    }
    resolved = hasOptions
      ? buildCrossAppUrl(appConfig.baseUrl, rawProps.to, {
          params: rawProps.params,
          search: rawProps.search,
          hash: rawProps.hash,
        })
      : buildCrossAppUrl(appConfig.baseUrl, rawProps.to);
  } else {
    resolved = hasOptions
      ? buildUrl(rawProps.to, {
          params: rawProps.params,
          search: rawProps.search,
          hash: rawProps.hash,
        })
      : buildUrl(rawProps.to);
  }
  return sanitizeLinkHref(resolved);
}

function resolveLinkRel(
  target: InternalLinkProps["target"],
  rel: InternalLinkProps["rel"],
): InternalLinkProps["rel"] {
  if (target !== "_blank") {
    return rel;
  }
  if (typeof rel !== "string" || rel.trim().length === 0) {
    return "noopener noreferrer";
  }
  const relTokens = rel.toLowerCase().split(/\s+/);
  const hasNoopener = relTokens.includes("noopener");
  const hasNoreferrer = relTokens.includes("noreferrer");
  if (hasNoopener && hasNoreferrer) {
    return rel;
  }
  return `${rel}${hasNoopener ? "" : " noopener"}${hasNoreferrer ? "" : " noreferrer"}`;
}

/**
 * Creates a `<Link>` component bound to optional external application configurations.
 */
export function createBoundLink<
  TManifest extends readonly unknown[],
  TApps extends AppManifestMap = Record<string, never>,
>(
  boundApps?: CrossAppConfigs<TApps>,
  boundLinkOptions?: ActiveLinkOptions,
): TypedLinkComponent<TManifest, TApps> {
  const activeBoundApps = boundApps as Record<string, ExternalAppConfig | undefined> | undefined;
  const useNativeClaim = boundLinkOptions?.links !== undefined;

  function BoundLink(rawProps: InternalLinkProps): JSX.Element {
    if (isServer) {
      const hrefVal = resolveLinkHref(rawProps, activeBoundApps);
      const targetVal = rawProps.target;
      const relVal = resolveLinkRel(targetVal, rawProps.rel);
      let attrs = ssrAttribute("href", escape(hrefVal, true));
      if (rawProps.class !== undefined) {
        attrs += ssrAttribute("class", escape(rawProps.class, true));
      }
      if (targetVal !== undefined) {
        attrs += ssrAttribute("target", escape(targetVal, true));
      }
      if (relVal !== undefined) {
        attrs += ssrAttribute("rel", escape(relVal, true));
      }
      const claim = ssrLinkClaim({
        href: hrefVal,
        target: targetVal ?? "",
        rel: relVal ?? null,
        download: null,
        link: null,
      });
      return ssr(
        SSR_LINK_TMPL,
        ssrHydrationKey(),
        attrs,
        claim,
        escape(rawProps.children),
      ) as unknown as JSX.Element;
    }

    const el = getNextElement(getLinkTemplate()) as HTMLAnchorElement;
    const owner = useNativeClaim ? getOwner() : undefined;
    const activeHandle = useNativeClaim ? undefined : attachActiveLink(el, boundLinkOptions);
    const hasTargetOrRel = "target" in rawProps || "rel" in rawProps;
    let currentHref = "";
    let currentTarget: InternalLinkProps["target"] = undefined;
    let currentRel: InternalLinkProps["rel"] = undefined;

    if ("class" in rawProps) {
      effect(
        () => rawProps.class,
        (val, prev) => {
          className(el, val, prev);
        },
      );
    }

    if (hasTargetOrRel) {
      effect(
        () => [rawProps.target, resolveLinkRel(rawProps.target, rawProps.rel)] as const,
        ([targetVal, relVal]) => {
          currentTarget = targetVal;
          currentRel = relVal;
          if (targetVal == null || targetVal === false) {
            el.removeAttribute("target");
          } else {
            setAttribute(el, "target", targetVal);
          }
          if (relVal == null || relVal === false) {
            el.removeAttribute("rel");
          } else {
            setAttribute(el, "rel", relVal);
          }
          if (activeHandle !== undefined && currentHref.length > 0) {
            activeHandle.update(currentHref, currentTarget, currentRel);
          }
        },
      );
    }

    effect(
      () => resolveLinkHref(rawProps, activeBoundApps),
      (hrefVal) => {
        currentHref = hrefVal;
        setAttribute(el, "href", hrefVal);
        if (useNativeClaim) {
          claimElement(el, owner);
        } else if (activeHandle !== undefined) {
          activeHandle.update(hrefVal, currentTarget, currentRel);
        }
      },
    );

    if ("onClick" in rawProps && rawProps.onClick !== undefined) {
      addEvent(
        el,
        "click",
        rawProps.onClick as EventListener | EventListenerObject,
        false,
      );
    }

    if ("children" in rawProps) {
      insert(el, () => rawProps.children, null);
    }

    return el as unknown as JSX.Element;
  }

  return BoundLink as unknown as TypedLinkComponent<TManifest, TApps>;
}

const DEFAULT_LINK = /* @__PURE__ */ createBoundLink<readonly unknown[]>() as unknown as (
  p: InternalLinkProps,
) => JSX.Element;

/**
 * Link component deriving target routes and parameters from the local or cross-app route manifest.
 */
export function Link<
  TManifest extends readonly unknown[],
  Path extends ExtractRoutePaths<TManifest> = ExtractRoutePaths<TManifest>,
>(props: LinkProps<TManifest, Path>): JSX.Element;
export function Link<
  TApps extends AppManifestMap,
  TApp extends keyof TApps & string,
  Path extends ExtractRoutePaths<TApps[TApp]> = ExtractRoutePaths<TApps[TApp]>,
>(props: CrossAppLinkProps<TApps, TApp, Path>): JSX.Element;
export function Link(props: InternalLinkProps): JSX.Element {
  return DEFAULT_LINK(props);
}
