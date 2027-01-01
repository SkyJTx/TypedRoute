/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { hasServerLinkState } from "@solidjs/web";
import { useLocation, type Location } from "@solidjs/router";
import {
  createRenderEffect,
  createRoot,
  getOwner,
  isHydrating,
  onCleanup,
  untrack,
} from "solid-js";

export interface ActiveLinkOptions {
  base?: string;
  explicitLinks?: boolean;
  links?: unknown;
}

export interface ActiveLinkHandle {
  update(href: string, target: unknown, rel: unknown): void;
}

interface LinkRecord {
  readonly el: HTMLAnchorElement;
  path: string | null;
  query: string;
  active: boolean;
  current: boolean;
  owned: boolean;
  end: boolean;
  hydratedSkip: boolean;
}

interface ParsedTarget {
  readonly path: string;
  readonly query: string;
}

const MOCK_BASE = "http://sr";
const activeLinkIndexes = /* @__PURE__ */ new WeakMap<object, ActiveLinkIndex>();

function isUnderBase(pathname: string, base: string): boolean {
  let bEnd = base.length;
  while (bEnd > 0 && base.charCodeAt(bEnd - 1) === 47) {
    bEnd--;
  }
  if (bEnd === 0 || pathname.length === 0) {
    return true;
  }
  const b = (bEnd === base.length ? base : base.slice(0, bEnd)).toLowerCase();
  const p = pathname.toLowerCase();
  return p === b || p.startsWith(b + "/");
}

function normalizeComparablePath(rawPath: string): string {
  const len = rawPath.length;
  if (len === 0) {
    return "";
  }
  if (rawPath.charCodeAt(0) === 47) {
    let hasUpper = false;
    let simple = true;
    let prev = 47;
    for (let i = 1; i < len; i++) {
      const c = rawPath.charCodeAt(i);
      if (
        c <= 32 ||
        c >= 127 ||
        c === 92 ||
        c === 37 ||
        (c === 47 && prev === 47) ||
        (c === 46 && prev === 47)
      ) {
        simple = false;
        break;
      }
      if (c >= 65 && c <= 90) {
        hasUpper = true;
      }
      prev = c;
    }
    if (simple) {
      const trimmed = rawPath.charCodeAt(len - 1) === 47 ? rawPath.slice(0, len - 1) : rawPath;
      return hasUpper ? trimmed.toLowerCase() : trimmed;
    }
  }
  try {
    const pathname = new URL(
      rawPath.charCodeAt(0) === 47 ? MOCK_BASE + rawPath : MOCK_BASE + "/" + rawPath,
    ).pathname.toLowerCase();
    return pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  } catch {
    return "";
  }
}

function normalizeComparableQuery(rawSearch: string): string {
  const start = rawSearch.charCodeAt(0) === 63 ? 1 : 0;
  const len = rawSearch.length;
  if (start >= len) {
    return "";
  }
  let eqIdx = -1;
  let simple = true;
  for (let i = start; i < len; i++) {
    const c = rawSearch.charCodeAt(i);
    if (c === 38 /* & */ || c === 37 /* % */ || c === 43 /* + */) {
      simple = false;
      break;
    }
    if (c === 61 /* = */) {
      if (eqIdx === -1) {
        eqIdx = i;
      } else {
        simple = false;
        break;
      }
      continue;
    }
    const isSafe =
      (c >= 97 && c <= 122) ||
      (c >= 65 && c <= 90) ||
      (c >= 48 && c <= 57) ||
      c === 45 ||
      c === 95 ||
      c === 46 ||
      c === 42;
    if (!isSafe) {
      simple = false;
      break;
    }
  }
  if (simple && eqIdx > start) {
    return start === 0 ? rawSearch : rawSearch.slice(start);
  }
  const params = new URLSearchParams(start === 0 ? rawSearch : rawSearch.slice(start));
  params.sort();
  return params.toString();
}

function normalizeAttrToken(value: unknown): string {
  if (value == null || value === false) {
    return "";
  }
  return value === true ? "" : String(value);
}

function resolveManagedTarget(
  el: HTMLAnchorElement,
  href: string,
  target: unknown,
  rel: unknown,
  basePath: string,
  explicitLinks: boolean,
): ParsedTarget | null {
  if (explicitLinks && !el.hasAttribute("link")) {
    return null;
  }
  const targetStr = normalizeAttrToken(target);
  if (targetStr.length > 0 || href.length === 0 || el.hasAttribute("download")) {
    return null;
  }
  const relStr = normalizeAttrToken(rel);
  if (
    relStr.length > 0 &&
    relStr.indexOf("external") !== -1 &&
    relStr.split(/\s+/).includes("external")
  ) {
    return null;
  }

  if (href.charCodeAt(0) === 47 && (href.length === 1 || href.charCodeAt(1) !== 47)) {
    const hIdx = href.indexOf("#");
    const hashless = hIdx === -1 ? href : href.slice(0, hIdx);
    const qIdx = hashless.indexOf("?");
    const rawPathname = qIdx === -1 ? hashless : hashless.slice(0, qIdx);
    const rawSearch = qIdx === -1 ? "" : hashless.slice(qIdx + 1);
    const path = normalizeComparablePath(rawPathname);
    if (!isUnderBase(path || "/", basePath)) {
      return null;
    }
    return {
      path,
      query: normalizeComparableQuery(rawSearch),
    };
  }

  let url: URL;
  try {
    url = new URL(href, document.baseURI);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin || !isUnderBase(url.pathname, basePath)) {
    return null;
  }
  const pathname = url.pathname.toLowerCase();
  return {
    path: pathname.endsWith("/") ? pathname.slice(0, -1) : pathname,
    query: normalizeComparableQuery(url.search),
  };
}

function applyRecordState(
  rec: LinkRecord,
  nextActive: boolean,
  nextCurrent: boolean,
): void {
  const el = rec.el;
  if (nextActive !== rec.active) {
    if (nextActive) {
      el.setAttribute("data-active", "");
    } else {
      el.removeAttribute("data-active");
    }
    rec.active = nextActive;
  }
  if (nextCurrent || rec.owned || rec.current) {
    const value = el.getAttribute("aria-current");
    if (rec.owned && value !== null && value !== "page") {
      rec.owned = false;
    } else if (nextCurrent) {
      if (value === null) {
        el.setAttribute("aria-current", "page");
        rec.owned = true;
      }
    } else if (rec.owned) {
      if (value !== null) {
        el.removeAttribute("aria-current");
      }
      rec.owned = false;
    }
    rec.current = nextCurrent;
  }
}

class ActiveLinkIndex {
  private readonly location: Location;
  private readonly basePath: string;
  private readonly explicitLinks: boolean;
  private readonly rootPath: string;
  private readonly linksByPath = new Map<string, Set<LinkRecord>>();
  private activeSet = new Set<LinkRecord>();
  private scratchActiveSet = new Set<LinkRecord>();
  private locPath = "";
  private locQuery = "";
  private initialized = false;
  public count = 0;
  public dispose: () => void = () => {};

  public constructor(location: Location, basePath: string, explicitLinks: boolean) {
    this.location = location;
    this.basePath = basePath;
    this.explicitLinks = explicitLinks;
    this.rootPath = normalizeComparablePath(basePath || "/");
  }

  public sync(rawPathname: string, rawSearch: string): void {
    const locPath = normalizeComparablePath(rawPathname || "/");
    const locQuery = normalizeComparableQuery(rawSearch || "");
    this.locPath = locPath;
    this.locQuery = locQuery;
    this.initialized = true;

    const nextActive = this.scratchActiveSet;
    nextActive.clear();

    const exactBucket = this.linksByPath.get(locPath);
    if (exactBucket !== undefined) {
      for (const rec of exactBucket) {
        rec.hydratedSkip = false;
        nextActive.add(rec);
        applyRecordState(rec, true, rec.query === locQuery);
      }
    }

    if (locPath.length > 0) {
      let slash = locPath.lastIndexOf("/");
      while (slash > 0) {
        const prefix = locPath.slice(0, slash);
        if (prefix !== this.rootPath) {
          const prefixBucket = this.linksByPath.get(prefix);
          if (prefixBucket !== undefined) {
            for (const rec of prefixBucket) {
              if (!rec.end) {
                rec.hydratedSkip = false;
                nextActive.add(rec);
                applyRecordState(rec, true, false);
              }
            }
          }
        }
        slash = locPath.lastIndexOf("/", slash - 1);
      }
    }

    for (const rec of this.activeSet) {
      if (!nextActive.has(rec)) {
        rec.hydratedSkip = false;
        applyRecordState(rec, false, false);
      }
    }

    this.scratchActiveSet = this.activeSet;
    this.activeSet = nextActive;
  }

  private removeFromBucket(rec: LinkRecord): void {
    const oldPath = rec.path;
    if (oldPath === null) {
      return;
    }
    const bucket = this.linksByPath.get(oldPath);
    if (bucket !== undefined) {
      bucket.delete(rec);
      if (bucket.size === 0) {
        this.linksByPath.delete(oldPath);
      }
    }
    rec.path = null;
  }

  public addRecord(): void {
    this.count++;
  }

  public removeRecord(rec: LinkRecord): void {
    this.removeFromBucket(rec);
    this.activeSet.delete(rec);
    this.count--;
    if (this.count <= 0) {
      activeLinkIndexes.delete(this.location);
      this.dispose();
    }
  }

  public updateRecord(
    rec: LinkRecord,
    href: string,
    target: unknown,
    rel: unknown,
  ): void {
    const parsed = resolveManagedTarget(
      rec.el,
      href,
      target,
      rel,
      this.basePath,
      this.explicitLinks,
    );
    const nextPath = parsed !== null ? parsed.path : null;
    const nextQuery = parsed !== null ? parsed.query : "";

    if (nextPath !== rec.path) {
      this.removeFromBucket(rec);
      rec.path = nextPath;
      if (nextPath !== null) {
        let bucket = this.linksByPath.get(nextPath);
        if (bucket === undefined) {
          bucket = new Set<LinkRecord>();
          this.linksByPath.set(nextPath, bucket);
        }
        bucket.add(rec);
      }
    }
    rec.query = nextQuery;

    if (rec.hydratedSkip) {
      rec.hydratedSkip = false;
      if (rec.active) {
        this.activeSet.add(rec);
      }
      return;
    }

    if (!this.initialized) {
      this.locPath = normalizeComparablePath(untrack(() => this.location.pathname) || "/");
      this.locQuery = normalizeComparableQuery(untrack(() => this.location.search) || "");
      this.initialized = true;
    }

    const exact = nextPath !== null && nextPath === this.locPath;
    const active =
      exact ||
      (!rec.end &&
        nextPath !== null &&
        nextPath.length > 0 &&
        nextPath !== this.rootPath &&
        this.locPath.startsWith(nextPath + "/"));
    const current = exact && nextQuery === this.locQuery;

    if (active) {
      this.activeSet.add(rec);
    } else {
      this.activeSet.delete(rec);
    }
    applyRecordState(rec, active, current);
  }
}

function getOrCreateIndex(
  location: Location,
  options?: ActiveLinkOptions,
): ActiveLinkIndex {
  let index = activeLinkIndexes.get(location);
  if (index !== undefined) {
    return index;
  }
  const basePath = options?.base ?? "";
  const explicitLinks = options?.explicitLinks ?? false;
  index = new ActiveLinkIndex(location, basePath, explicitLinks);
  activeLinkIndexes.set(location, index);
  const created = index;
  createRoot((dispose) => {
    created.dispose = dispose;
    createRenderEffect(
      () => [location.pathname, location.search] as const,
      ([pathname, search]) => created.sync(pathname, search),
      { transparent: true } as Parameters<typeof createRenderEffect>[2],
    );
  });
  return created;
}

/**
 * Attaches an anchor element to its router's keyed pathname-prefix active-link index.
 * Returns `undefined` when rendered outside a router context or without a reactive owner.
 */
export function attachActiveLink(
  el: HTMLAnchorElement,
  options?: ActiveLinkOptions,
): ActiveLinkHandle | undefined {
  if (getOwner() === null) {
    return undefined;
  }
  let location: Location;
  try {
    location = useLocation();
  } catch {
    return undefined;
  }
  const index = getOrCreateIndex(location, options);
  const serverState = hasServerLinkState();
  const hydrating = serverState && isHydrating();
  const hasActiveAttr = el.hasAttribute("data-active");
  const owned =
    (hydrating || (serverState && el.isConnected)) &&
    el.getAttribute("aria-current") === "page" &&
    hasActiveAttr;

  const rec: LinkRecord = {
    el,
    path: null,
    query: "",
    active: hasActiveAttr,
    current: owned,
    owned,
    end: false,
    hydratedSkip: hydrating && (owned || el.getAttribute("aria-current") === null),
  };

  index.addRecord();
  onCleanup(() => {
    index.removeRecord(rec);
  });

  return {
    update(href: string, target: unknown, rel: unknown): void {
      index.updateRecord(rec, href, target, rel);
    },
  };
}
