/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

export type RouteScale = 10 | 50 | 150 | 250 | 300;

export interface RouteSpec {
  /** Normalized colon-param pattern (e.g. "/users/:id") */
  readonly pattern: string;
  /** TanStack dollar-param pattern (e.g. "/users/$id") */
  readonly tanstackPattern: string;
  /** Unique identifier safe for TS symbols & file names */
  readonly id: string;
  /** Required numeric params */
  readonly numberParams: readonly string[];
  /** Required string params */
  readonly stringParams: readonly string[];
  /** Whether route declares a search schema */
  readonly hasSearch: boolean;
  /** Whether route is the catch-all 404 */
  readonly isCatchAll?: boolean;
  /** Group index for tail/middle matching lookups */
  readonly group: number;
}

export const CORE_ROUTE_SPECS: readonly RouteSpec[] = [
  {
    pattern: "/",
    tanstackPattern: "/",
    id: "home",
    numberParams: [],
    stringParams: [],
    hasSearch: false,
    group: 0,
  },
  {
    pattern: "/about",
    tanstackPattern: "/about",
    id: "about",
    numberParams: [],
    stringParams: [],
    hasSearch: false,
    group: 0,
  },
  {
    pattern: "/users",
    tanstackPattern: "/users",
    id: "usersIndex",
    numberParams: [],
    stringParams: [],
    hasSearch: true,
    group: 0,
  },
  {
    pattern: "/users/new",
    tanstackPattern: "/users/new",
    id: "usersNew",
    numberParams: [],
    stringParams: [],
    hasSearch: false,
    group: 0,
  },
  {
    pattern: "/users/:id",
    tanstackPattern: "/users/$id",
    id: "usersDetail",
    numberParams: ["id"],
    stringParams: [],
    hasSearch: true,
    group: 0,
  },
  {
    pattern: "/items",
    tanstackPattern: "/items",
    id: "items",
    numberParams: [],
    stringParams: [],
    hasSearch: true,
    group: 0,
  },
  {
    pattern: "/orgs/:orgId/projects/:projectId/issues/:issueId",
    tanstackPattern: "/orgs/$orgId/projects/$projectId/issues/$issueId",
    id: "orgProjectIssue",
    numberParams: ["issueId"],
    stringParams: ["orgId", "projectId"],
    hasSearch: true,
    group: 0,
  },
  {
    pattern: "/settings",
    tanstackPattern: "/settings",
    id: "settings",
    numberParams: [],
    stringParams: [],
    hasSearch: false,
    group: 0,
  },
  {
    pattern: "/settings/security",
    tanstackPattern: "/settings/security",
    id: "settingsSecurity",
    numberParams: [],
    stringParams: [],
    hasSearch: false,
    group: 0,
  },
];

/**
 * Generates deterministic route specifications of exact length `count`,
 * always including the canonical core routes and a trailing 404 catch-all.
 */
export function generateRouteSpecs(count: number): RouteSpec[] {
  if (count < CORE_ROUTE_SPECS.length + 1) {
    throw new Error(`count must be >= ${CORE_ROUTE_SPECS.length + 1}, got ${count}`);
  }

  const specs: RouteSpec[] = [...CORE_ROUTE_SPECS];
  const extraNeeded = count - CORE_ROUTE_SPECS.length - 1;

  for (let i = 0; i < extraNeeded; i++) {
    const kind = i % 5;
    const n = i + 1;
    if (kind === 0) {
      specs.push({
        pattern: `/domain-${n}/list`,
        tanstackPattern: `/domain-${n}/list`,
        id: `domain${n}List`,
        numberParams: [],
        stringParams: [],
        hasSearch: true,
        group: n,
      });
    } else if (kind === 1) {
      specs.push({
        pattern: `/domain-${n}/items/:id`,
        tanstackPattern: `/domain-${n}/items/$id`,
        id: `domain${n}Item`,
        numberParams: ["id"],
        stringParams: [],
        hasSearch: true,
        group: n,
      });
    } else if (kind === 2) {
      specs.push({
        pattern: `/domain-${n}/items/new`,
        tanstackPattern: `/domain-${n}/items/new`,
        id: `domain${n}ItemNew`,
        numberParams: [],
        stringParams: [],
        hasSearch: false,
        group: n,
      });
    } else if (kind === 3) {
      specs.push({
        pattern: `/ws/:orgId/mod-${n}/records/:recordId`,
        tanstackPattern: `/ws/$orgId/mod-${n}/records/$recordId`,
        id: `wsMod${n}Record`,
        numberParams: ["recordId"],
        stringParams: ["orgId"],
        hasSearch: true,
        group: n,
      });
    } else {
      specs.push({
        pattern: `/reports/r${n}/overview`,
        tanstackPattern: `/reports/r${n}/overview`,
        id: `report${n}Overview`,
        numberParams: [],
        stringParams: [],
        hasSearch: false,
        group: n,
      });
    }
  }

  specs.push({
    pattern: "/*rest",
    tanstackPattern: "/$",
    id: "notFound",
    numberParams: [],
    stringParams: ["rest"],
    hasSearch: false,
    isCatchAll: true,
    group: 9999,
  });

  return specs;
}

/**
 * Picks representative sample URLs for tail static, middle dynamic, and static sibling checks.
 */
export function getScaleTestUrls(specs: readonly RouteSpec[]): {
  staticHead: string;
  staticTail: string;
  staticSibling: string;
  deepDynamic: string;
  notFound: string;
} {
  const staticCandidates = specs.filter(
    (s) => !s.isCatchAll && s.numberParams.length === 0 && s.stringParams.length === 0 && s.group > 0,
  );
  const lastStatic = staticCandidates[staticCandidates.length - 1] ?? specs[1];
  const siblingCandidates = specs.filter((s) => s.pattern.endsWith("/items/new"));
  const sibling = siblingCandidates[siblingCandidates.length - 1]?.pattern ?? "/users/new";

  return {
    staticHead: "/",
    staticTail: lastStatic.pattern,
    staticSibling: sibling,
    deepDynamic: "/orgs/acme/projects/web/issues/1024",
    notFound: "/nonexistent/deep/path/404",
  };
}
