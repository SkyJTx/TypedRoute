/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { APIEvent } from "filesystem-routing/api";
import type { RuntimeAdapter } from "~/adapters/types";
import { EMPTY_RECORD } from "~/schema/coercion";
import type { RouteValidationError } from "~/types/route-definition";
import { parseRequestCookies, parseRequestHeaders } from "./request-parsers";

export const UNSET_EVENT_FIELD: unique symbol = /* @__PURE__ */ Symbol("typed-routes.unsetEventField");
export const LAZY_SEARCH_STR: unique symbol = /* @__PURE__ */ Symbol("typed-routes.lazySearchStr");

/**
 * Extracts the raw query string (without leading `?` or trailing `#hash`) from a full URL string.
 */
export function extractSearchStrFromUrl(url: string): string {
  const qIdx = url.indexOf("?");
  if (qIdx === -1) {
    return "";
  }
  const hIdx = url.indexOf("#", qIdx + 1);
  return hIdx === -1 ? url.slice(qIdx + 1) : url.slice(qIdx + 1, hIdx);
}

/**
 * Monomorphic request event with fixed constructor slots and lazy memoized prototype getters
 * for `search`, `headers`, and `cookies`.
 */
export class APIRequestEvent {
  public request: Request;
  public params: Record<string, string | undefined>;
  public body: unknown;
  public context: Record<string, unknown>;
  public validationError: RouteValidationError | undefined;
  public _search: unknown;
  public _searchStr: string | typeof LAZY_SEARCH_STR;
  public _headers: unknown;
  public _cookies: unknown;
  public _adapter: RuntimeAdapter;

  public constructor(
    request: Request,
    params: Record<string, string | undefined>,
    search: unknown,
    searchStr: string | typeof LAZY_SEARCH_STR,
    headers: unknown,
    cookies: unknown,
    adapter: RuntimeAdapter,
  ) {
    this.request = request;
    this.params = params;
    this.body = undefined;
    this.context = EMPTY_RECORD;
    this.validationError = undefined;
    this._search = search;
    this._searchStr = searchStr;
    this._headers = headers;
    this._cookies = cookies;
    this._adapter = adapter;
  }

  public get search(): unknown {
    if (this._search === UNSET_EVENT_FIELD) {
      let searchStr = this._searchStr;
      if (searchStr === LAZY_SEARCH_STR) {
        searchStr = extractSearchStrFromUrl(this.request.url);
        this._searchStr = searchStr;
      }
      this._search = searchStr ? this._adapter.parseQuery(searchStr) : EMPTY_RECORD;
    }
    return this._search;
  }

  public set search(value: unknown) {
    this._search = value;
  }

  public get headers(): unknown {
    if (this._headers === UNSET_EVENT_FIELD) {
      this._headers = parseRequestHeaders(this.request.headers, this._adapter);
    }
    return this._headers;
  }

  public set headers(value: unknown) {
    this._headers = value;
  }

  public get cookies(): unknown {
    if (this._cookies === UNSET_EVENT_FIELD) {
      this._cookies = parseRequestCookies(this.request.headers.get("cookie"));
    }
    return this._cookies;
  }

  public set cookies(value: unknown) {
    this._cookies = value;
  }
}

/**
 * Installs lazy memoized `headers` and `cookies` accessors onto a foreign request event object
 * (such as a SolidStart `RequestEvent`) when no schema has eagerly populated them.
 */
export function attachLazyHeadersAndCookies(
  event: APIEvent,
  request: Request,
  adapter: RuntimeAdapter,
): void {
  if (event instanceof APIRequestEvent) {
    return;
  }
  if (event.headers === undefined || event.headers === EMPTY_RECORD) {
    let cachedHeaders: Record<string, string | undefined> | undefined;
    Object.defineProperty(event, "headers", {
      configurable: true,
      enumerable: true,
      get() {
        if (cachedHeaders === undefined) {
          cachedHeaders = parseRequestHeaders(request.headers, adapter);
        }
        return cachedHeaders;
      },
      set(val: Record<string, string | undefined>) {
        cachedHeaders = val;
      },
    });
  }
  if (event.cookies === undefined || event.cookies === EMPTY_RECORD) {
    let cachedCookies: Record<string, string | undefined> | undefined;
    Object.defineProperty(event, "cookies", {
      configurable: true,
      enumerable: true,
      get() {
        if (cachedCookies === undefined) {
          cachedCookies = parseRequestCookies(request.headers.get("cookie"));
        }
        return cachedCookies;
      },
      set(val: Record<string, string | undefined>) {
        cachedCookies = val;
      },
    });
  }
}
