/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type {
  MatchFilter,
  MatchFilters,
  OutputMatch,
  RouteDefinition,
  RouteInfo,
} from "@solidjs/router";
import { safeDecodeComponent } from "@skyjt/typed-routes";
import type { FastRouteMatcherOptions } from "~/types/solid-route";

interface RawLevel {
  originalPath: string;
  pattern: string;
  info?: RouteInfo;
  matchFilters?: MatchFilters;
}

interface CompiledLevelParam {
  readonly index: number;
  readonly key: string;
}

interface CompiledLevel {
  readonly originalPath: string;
  readonly pattern: string;
  readonly info?: RouteInfo;
  readonly segCount: number;
  readonly dynamicIndices: readonly CompiledLevelParam[];
  readonly isStaticSegment: readonly boolean[];
  readonly staticSegLower: readonly string[];
  readonly hasSplat: boolean;
  readonly splatKey: string;
  readonly splatFilter: MatchFilter | undefined;
}

interface CompiledBranch {
  readonly score: number;
  readonly levels: readonly CompiledLevel[];
  readonly staticMatchStrings?: readonly string[];
}

interface ParamTrieChild {
  readonly filter: MatchFilter | undefined;
  readonly node: TrieNode;
}

interface SplatEntry {
  readonly filter: MatchFilter | undefined;
  readonly branch: CompiledBranch;
}

interface TrieNode {
  staticChildren: Record<string, TrieNode> | null;
  paramChildren: ParamTrieChild[] | null;
  splats: SplatEntry[] | null;
  leaf: CompiledBranch | null;
  maxScore: number;
}

const TRIM_PATH_REGEX = /^\/+|(\/)\/+$/g;
const ENCODE_RESTORE_REGEX = /%(2B|40|3A|24|26|2C|3B|3D)/g;
const OPTIONAL_PARAM_REGEX = /(\/?:[^/]+)\?/;
const ADJACENT_OPTIONAL_REGEX = /^(\/:[^/]+)\?/;
const MOCK_BASE = "http://sr";

function createTrieNode(): TrieNode {
  return {
    staticChildren: null,
    paramChildren: null,
    splats: null,
    leaf: null,
    maxScore: Number.NEGATIVE_INFINITY,
  };
}

function normalizePath(path: string, omitSlash = false): string {
  const s = path.replace(TRIM_PATH_REGEX, "$1");
  return s ? (omitSlash || /^[?#]/.test(s) ? s : "/" + s) : "";
}

function joinPaths(from: string, to: string): string {
  return normalizePath(from).replace(/\/*(\*.*)?$/g, "") + normalizePath(to);
}

function encodeSegment(s: string): string {
  return encodeURIComponent(s).replace(ENCODE_RESTORE_REGEX, (m) => decodeURIComponent(m));
}

function expandOptionals(pattern: string): string[] {
  let match = OPTIONAL_PARAM_REGEX.exec(pattern);
  if (!match) {
    return [pattern];
  }
  let prefix = pattern.slice(0, match.index);
  let suffix = pattern.slice(match.index + match[0].length);
  const prefixes = [prefix, (prefix += match[1])];
  while ((match = ADJACENT_OPTIONAL_REGEX.exec(suffix))) {
    prefixes.push((prefix += match[1]));
    suffix = suffix.slice(match[0].length);
  }
  const rest = expandOptionals(suffix);
  const out: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const exp = rest[i];
    for (let j = 0; j < prefixes.length; j++) {
      out.push(prefixes[j] + exp);
    }
  }
  return out;
}

function scoreRoutePattern(routePattern: string): number {
  const splatIdx = routePattern.indexOf("/*");
  const basePattern = splatIdx === -1 ? routePattern : routePattern.slice(0, splatIdx);
  const hasSplat = splatIdx !== -1;
  const segments = basePattern.split("/").filter(Boolean);
  let score = segments.length - (hasSplat ? 1 : 0);
  for (let i = 0; i < segments.length; i++) {
    score += segments[i].charCodeAt(0) === 58 ? 2 : 3;
  }
  return score;
}

function matchSegment(input: string, filter: MatchFilter | undefined): boolean {
  if (filter === undefined) {
    return true;
  }
  if (typeof filter === "function") {
    return filter(input);
  }
  if (Array.isArray(filter)) {
    return filter.includes(input);
  }
  if (filter instanceof RegExp) {
    return filter.test(input);
  }
  return (filter as unknown) === input;
}

function combineFilters(
  existing: MatchFilter | undefined,
  next: MatchFilter | undefined,
): MatchFilter | undefined {
  if (existing === undefined) {
    return next;
  }
  if (next === undefined || existing === next) {
    return existing;
  }
  return (s: string) => matchSegment(s, existing) && matchSegment(s, next);
}

function extractPathname(url: string): string {
  const len = url.length;
  if (len > 0 && url.charCodeAt(0) === 47) {
    if (len > 1 && url.charCodeAt(1) === 47) {
      return new URL(url, MOCK_BASE).pathname;
    }
    const qIdx = url.indexOf("?");
    const hIdx = url.indexOf("#");
    if (qIdx === -1 && hIdx === -1) {
      return url;
    }
    if (qIdx === -1) {
      return url.slice(0, hIdx);
    }
    if (hIdx === -1) {
      return url.slice(0, qIdx);
    }
    return url.slice(0, qIdx < hIdx ? qIdx : hIdx);
  }
  return new URL(url, MOCK_BASE).pathname;
}

function buildStaticMatches(branch: CompiledBranch): OutputMatch[] {
  const levels = branch.levels;
  const matchStrings = branch.staticMatchStrings!;
  const len = levels.length;
  if (len === 1) {
    const lvl = levels[0];
    return [
      {
        path: lvl.originalPath,
        pattern: lvl.pattern,
        match: matchStrings[0],
        params: {},
        info: lvl.info,
      },
    ];
  }
  const out: OutputMatch[] = [];
  for (let i = 0; i < len; i++) {
    const lvl = levels[i];
    out.push({
      path: lvl.originalPath,
      pattern: lvl.pattern,
      match: matchStrings[i],
      params: {},
      info: lvl.info,
    });
  }
  return out;
}

function buildLevelMatch(
  lvl: CompiledLevel,
  rawSegs: readonly string[],
  lowerSegs: readonly string[],
  decodedSegs: (string | undefined)[],
  segCount: number,
): OutputMatch {
  const params: Record<string, string | undefined> = {};
  const lvlSegCount = lvl.segCount;
  let matchPath = lvlSegCount > 0 ? "" : "/";
  for (let si = 0; si < lvlSegCount; si++) {
    matchPath += "/" + (lvl.isStaticSegment[si] ? lowerSegs[si] : rawSegs[si]);
  }
  const dyn = lvl.dynamicIndices;
  for (let di = 0; di < dyn.length; di++) {
    const idx = dyn[di].index;
    let val = decodedSegs[idx];
    if (val === undefined) {
      val = safeDecodeComponent(rawSegs[idx]);
      decodedSegs[idx] = val;
    }
    params[dyn[di].key] = val;
  }
  if (lvl.hasSplat && lvl.splatKey) {
    if (segCount > lvlSegCount) {
      let remainder = "";
      for (let si = lvlSegCount; si < segCount; si++) {
        let val = decodedSegs[si];
        if (val === undefined) {
          val = safeDecodeComponent(rawSegs[si]);
          decodedSegs[si] = val;
        }
        remainder = si === lvlSegCount ? val : remainder + "/" + val;
      }
      params[lvl.splatKey] = remainder;
    } else {
      params[lvl.splatKey] = "";
    }
  }
  return {
    path: lvl.originalPath,
    pattern: lvl.pattern,
    match: matchPath,
    params,
    info: lvl.info,
  };
}

function buildDynamicMatches(
  branch: CompiledBranch,
  rawSegs: readonly string[],
  lowerSegs: readonly string[],
  decodedSegs: (string | undefined)[],
  segCount: number,
): OutputMatch[] {
  const levels = branch.levels;
  const levelCount = levels.length;
  if (levelCount === 1) {
    return [buildLevelMatch(levels[0], rawSegs, lowerSegs, decodedSegs, segCount)];
  }
  const out: OutputMatch[] = [];
  for (let li = 0; li < levelCount; li++) {
    out.push(buildLevelMatch(levels[li], rawSegs, lowerSegs, decodedSegs, segCount));
  }
  return out;
}

function compileBranchLevels(stack: readonly RawLevel[], score: number): {
  branch: CompiledBranch;
  leafSegs: string[];
  leafIsStatic: boolean[];
  leafFilters: (MatchFilter | undefined)[];
  hasSplat: boolean;
  splatFilter: MatchFilter | undefined;
  isPureStatic: boolean;
  staticKey: string;
} {
  const levels: CompiledLevel[] = [];
  const leafFilters: (MatchFilter | undefined)[] = [];
  let isPureStatic = true;

  for (let li = 0; li < stack.length; li++) {
    const raw = stack[li];
    const splatIdx = raw.pattern.indexOf("/*");
    const hasSplat = splatIdx !== -1;
    const basePart = hasSplat ? raw.pattern.slice(0, splatIdx) : raw.pattern;
    const splatKey = hasSplat ? raw.pattern.slice(splatIdx + 2) : "";
    const rawSegs = basePart.split("/").filter(Boolean);
    const segCount = rawSegs.length;
    const dynamicIndices: CompiledLevelParam[] = [];
    const isStaticSegment: boolean[] = [];
    const staticSegLower: string[] = [];

    for (let si = 0; si < segCount; si++) {
      const seg = rawSegs[si];
      if (seg.charCodeAt(0) === 58) {
        const key = seg.slice(1);
        isStaticSegment.push(false);
        staticSegLower.push("");
        dynamicIndices.push({ index: si, key });
        isPureStatic = false;
        if (raw.matchFilters && key in raw.matchFilters) {
          leafFilters[si] = combineFilters(leafFilters[si], raw.matchFilters[key]);
        }
      } else {
        isStaticSegment.push(true);
        staticSegLower.push(seg.toLowerCase());
      }
    }

    const splatFilter =
      hasSplat && splatKey && raw.matchFilters ? raw.matchFilters[splatKey] : undefined;
    if (hasSplat) {
      isPureStatic = false;
    }

    levels.push({
      originalPath: raw.originalPath,
      pattern: raw.pattern,
      info: raw.info,
      segCount,
      dynamicIndices,
      isStaticSegment,
      staticSegLower,
      hasSplat,
      splatKey,
      splatFilter,
    });
  }

  const leaf = levels[levels.length - 1];
  const leafRaw = stack[stack.length - 1];
  const splatIdx = leafRaw.pattern.indexOf("/*");
  const leafBase = splatIdx === -1 ? leafRaw.pattern : leafRaw.pattern.slice(0, splatIdx);
  const leafSegs = leafBase.split("/").filter(Boolean);

  let staticMatchStrings: string[] | undefined;
  let staticKey = "";
  if (isPureStatic) {
    staticMatchStrings = [];
    for (let li = 0; li < levels.length; li++) {
      const lvl = levels[li];
      staticMatchStrings.push(
        lvl.segCount === 0 ? "/" : "/" + lvl.staticSegLower.join("/"),
      );
    }
    staticKey = staticMatchStrings[staticMatchStrings.length - 1];
  }

  return {
    branch: {
      score,
      levels,
      staticMatchStrings,
    },
    leafSegs,
    leafIsStatic: leaf.isStaticSegment.slice(),
    leafFilters,
    hasSplat: leaf.hasSplat,
    splatFilter: leaf.splatFilter,
    isPureStatic,
    staticKey,
  };
}

/**
 * Builds an O(1) static map + O(depth) segment radix trie matcher with exact scoring
 * and output parity with `@solidjs/router`. Falls back to `options.fallback` if lazy
 * route subtrees (`children: () => import(...)`) are present.
 */
export function createFastRouteMatcher(
  routes: RouteDefinition | readonly RouteDefinition[],
  options: FastRouteMatcherOptions,
): (url: string) => OutputMatch[] {
  let hasLazyChildren = false;
  const staticMap: Record<string, CompiledBranch> = Object.create(null);
  const root = createTrieNode();
  let branchCount = 0;
  const basePath = options.base || "";
  const transformUrl = options.transformUrl;

  function insertBranch(stack: readonly RawLevel[]): void {
    const leafPattern = stack[stack.length - 1].pattern;
    const score = scoreRoutePattern(leafPattern) * 10000 - branchCount++;
    const compiled = compileBranchLevels(stack, score);

    if (compiled.isPureStatic) {
      const existing = staticMap[compiled.staticKey];
      if (!existing || compiled.branch.score > existing.score) {
        staticMap[compiled.staticKey] = compiled.branch;
      }
      return;
    }

    let node = root;
    if (score > node.maxScore) {
      node.maxScore = score;
    }
    const segLen = compiled.leafSegs.length;
    for (let i = 0; i < segLen; i++) {
      if (compiled.leafIsStatic[i]) {
        const lower = compiled.leafSegs[i].toLowerCase();
        if (node.staticChildren === null) {
          node.staticChildren = Object.create(null) as Record<string, TrieNode>;
        }
        let next = node.staticChildren[lower];
        if (next === undefined) {
          next = createTrieNode();
          node.staticChildren[lower] = next;
        }
        node = next;
      } else {
        const filter = compiled.leafFilters[i];
        if (node.paramChildren === null) {
          node.paramChildren = [];
        }
        let child: ParamTrieChild | undefined;
        for (let j = 0; j < node.paramChildren.length; j++) {
          if (node.paramChildren[j].filter === filter) {
            child = node.paramChildren[j];
            break;
          }
        }
        if (child === undefined) {
          child = { filter, node: createTrieNode() };
          node.paramChildren.push(child);
        }
        node = child.node;
      }
      if (score > node.maxScore) {
        node.maxScore = score;
      }
    }

    if (compiled.hasSplat) {
      if (node.splats === null) {
        node.splats = [];
      }
      node.splats.push({ filter: compiled.splatFilter, branch: compiled.branch });
      node.splats.sort((a, b) => b.branch.score - a.branch.score);
    } else if (node.leaf === null || compiled.branch.score > node.leaf.score) {
      node.leaf = compiled.branch;
    }
  }

  function walkRoutes(
    routeDef: RouteDefinition | readonly RouteDefinition[],
    base: string,
    stack: RawLevel[],
  ): void {
    const defs = Array.isArray(routeDef) ? routeDef : [routeDef];
    for (let i = 0; i < defs.length; i++) {
      const def = defs[i];
      if (!def || typeof def !== "object") {
        continue;
      }
      const children = def.children;
      if (typeof children === "function") {
        hasLazyChildren = true;
        return;
      }
      const rawPathProp = def.path === undefined ? "" : def.path;
      const paths = Array.isArray(rawPathProp) ? rawPathProp : [rawPathProp];
      const hasChildren = Boolean(children && !(Array.isArray(children) && children.length === 0));

      for (let pi = 0; pi < paths.length; pi++) {
        const originalPath = paths[pi];
        const expanded = expandOptionals(originalPath);
        for (let ei = 0; ei < expanded.length; ei++) {
          const joined = joinPaths(base, expanded[ei]);
          const truncated = hasChildren ? joined.split("/*", 1)[0] : joined;
          const pattern = truncated
            .split("/")
            .map((s) => (s.startsWith(":") || s.startsWith("*") ? s : encodeSegment(s)))
            .join("/");
          stack.push({
            originalPath,
            pattern,
            info: def.info,
            matchFilters: def.matchFilters as MatchFilters | undefined,
          });
          if (hasChildren) {
            walkRoutes(children as RouteDefinition | readonly RouteDefinition[], pattern, stack);
            if (hasLazyChildren) {
              stack.pop();
              return;
            }
          } else {
            insertBranch(stack);
          }
          stack.pop();
        }
      }
    }
  }

  walkRoutes(routes, basePath, []);

  if (hasLazyChildren) {
    return options.fallback;
  }

  return function fastMatch(url: string): OutputMatch[] {
    let pathname = extractPathname(url);
    if (transformUrl) {
      pathname = transformUrl(pathname);
    }

    const rawLen = pathname.length;
    if (rawLen === 0) {
      const hit = staticMap["/"];
      if (hit !== undefined) {
        return buildStaticMatches(hit);
      }
      if (root.splats !== null) {
        const splats = root.splats;
        for (let i = 0; i < splats.length; i++) {
          if (matchSegment("", splats[i].filter)) {
            return buildDynamicMatches(splats[i].branch, [], [], [], 0);
          }
        }
      }
      return [];
    }

    // Normalize leading/trailing single slash and reject empty interior segments (e.g. /a//b)
    const start = pathname.charCodeAt(0) === 47 ? 1 : 0;
    const end =
      rawLen > start && pathname.charCodeAt(rawLen - 1) === 47 ? rawLen - 1 : rawLen;
    const innerLen = end - start;

    let cleanPath: string;
    if (innerLen === 0) {
      cleanPath = "/";
    } else {
      const dblSlash = pathname.indexOf("//", start);
      if (dblSlash !== -1 && dblSlash < end) {
        return [];
      }
      cleanPath = start === 0 ? "/" + pathname.slice(0, end) : pathname.slice(0, end);
    }

    // O(1) static route lookup (static routes mathematically outscore any dynamic/splat match)
    let staticHit = staticMap[cleanPath];
    if (staticHit === undefined) {
      const lower = cleanPath.toLowerCase();
      if (lower !== cleanPath) {
        staticHit = staticMap[lower];
      }
    }
    if (staticHit !== undefined) {
      return buildStaticMatches(staticHit);
    }

    // Fast bail-out if there are no dynamic or splat routes
    if (
      root.staticChildren === null &&
      root.paramChildren === null &&
      root.splats === null
    ) {
      return [];
    }

    const rawSegs: string[] = [];
    const lowerSegs: string[] = [];
    if (innerLen > 0) {
      let pos = start;
      while (pos < end) {
        let slashIdx = pathname.indexOf("/", pos);
        if (slashIdx === -1 || slashIdx > end) {
          slashIdx = end;
        }
        const seg = pathname.slice(pos, slashIdx);
        rawSegs.push(seg);
        lowerSegs.push(seg.toLowerCase());
        pos = slashIdx + 1;
      }
    }
    const segCount = rawSegs.length;
    const decodedSegs: (string | undefined)[] = [];

    let bestBranch: CompiledBranch | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;

    function visit(node: TrieNode, depth: number): void {
      if (node.maxScore <= bestScore) {
        return;
      }

      if (depth === segCount) {
        if (node.leaf !== null && node.leaf.score > bestScore) {
          bestScore = node.leaf.score;
          bestBranch = node.leaf;
        }
      } else {
        if (node.staticChildren !== null) {
          const staticNext = node.staticChildren[lowerSegs[depth]];
          if (staticNext !== undefined) {
            visit(staticNext, depth + 1);
          }
        }
        if (node.paramChildren !== null) {
          const pChildren = node.paramChildren;
          for (let i = 0; i < pChildren.length; i++) {
            const pc = pChildren[i];
            if (pc.node.maxScore <= bestScore) {
              continue;
            }
            if (pc.filter !== undefined) {
              let decoded = decodedSegs[depth];
              if (decoded === undefined) {
                decoded = safeDecodeComponent(rawSegs[depth]);
                decodedSegs[depth] = decoded;
              }
              if (!matchSegment(decoded, pc.filter)) {
                continue;
              }
            }
            visit(pc.node, depth + 1);
          }
        }
      }

      if (node.splats !== null) {
        const splats = node.splats;
        for (let i = 0; i < splats.length; i++) {
          const sp = splats[i];
          if (sp.branch.score <= bestScore) {
            break; // sorted descending by score
          }
          if (sp.filter !== undefined) {
            let remainder = "";
            if (depth < segCount) {
              for (let si = depth; si < segCount; si++) {
                let decoded = decodedSegs[si];
                if (decoded === undefined) {
                  decoded = safeDecodeComponent(rawSegs[si]);
                  decodedSegs[si] = decoded;
                }
                remainder = si === depth ? decoded : remainder + "/" + decoded;
              }
            }
            if (!matchSegment(remainder, sp.filter)) {
              continue;
            }
          }
          bestScore = sp.branch.score;
          bestBranch = sp.branch;
          break;
        }
      }
    }

    visit(root, 0);

    if (bestBranch === null) {
      return [];
    }
    return buildDynamicMatches(bestBranch, rawSegs, lowerSegs, decodedSegs, segCount);
  };
}
