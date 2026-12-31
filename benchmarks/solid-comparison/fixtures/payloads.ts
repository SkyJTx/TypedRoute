/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

export const BENCH_HOST = "127.0.0.1";

export const urls = {
  home: "/",
  usersNew: "/users/new",
  userDetail: "/users/42?tab=settings",
  userDetailPath: "/users/42",
  userDetailInvalid: "/users/invalid?tab=settings",
  items: "/items?category=tools&limit=50",
  itemsInvalid: "/items?category=tools&limit=bad",
  deepIssue: "/orgs/acme/projects/web/issues/1024?status=open&page=3&sort=desc#comments",
  deepIssueNoHash: "/orgs/acme/projects/web/issues/1024?status=open&page=3&sort=desc",
  encodedIssue:
    "/orgs/acme%20corp/projects/web%2Bapp/issues/77?status=in%20progress&page=1&sort=asc#sec-1",
  notFound: "/nonexistent/deep/path/404",
} as const;

export const expectedParams = {
  userDetail: { id: 42 },
  deepIssue: { orgId: "acme", projectId: "web", issueId: 1024 },
  encodedIssue: { orgId: "acme corp", projectId: "web+app", issueId: 77 },
} as const;

export const expectedSearch = {
  userDetail: { tab: "settings" },
  items: { category: "tools", limit: 50 },
  deepIssue: { status: "open", page: 3, sort: "desc" },
  encodedIssue: { status: "in progress", page: 1, sort: "asc" },
} as const;

export const apiFixtures = {
  health: {
    path: "/api/health",
    expected: { status: "ok" },
  },
  userDetail: {
    path: "/api/users/42",
    expected: { id: 42, name: "User 42" },
  },
  items: {
    path: "/api/items?category=tools&limit=50",
    expected: { category: "tools", limit: 50, items: [1, 2, 3] },
  },
  postUser: {
    path: "/api/users",
    payload: { name: "Wriothesley", role: "Administrator" },
    expected: { id: "101", name: "Wriothesley", role: "Administrator" },
  },
} as const;

export const navLinkIds = Array.from({ length: 20 }, (_, i) => i + 1);

export const ssrMarkers = {
  home: "Solid Benchmark Home",
  usersNew: "Create New User",
  userDetail: "User Profile #42",
  userDetailTab: "settings",
  userDetailInvalid: "Invalid User ID",
  deepIssue: "Issue #1024",
  deepIssueOrg: "acme/web",
  items: "Category: tools",
  itemsLimit: "Limit: 50",
} as const;

export function parseStrictInt(raw: unknown): number {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw)) {
      throw new Error(`Expected integer, got ${String(raw)}`);
    }
    return raw;
  }
  if (typeof raw !== "string" || !/^-?\d+$/.test(raw)) {
    throw new Error(`Expected integer string, got ${String(raw)}`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`Integer out of range: ${raw}`);
  }
  return n;
}
