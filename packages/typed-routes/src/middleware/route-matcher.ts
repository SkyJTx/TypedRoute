/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

export type HttpMethod =
  | "HEAD"
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "QUERY"
  | "OPTIONS";

export const httpHandlerKeys = [
  "$HEAD",
  "$GET",
  "$POST",
  "$PUT",
  "$PATCH",
  "$DELETE",
  "$QUERY",
  "$OPTIONS",
] as const;

export type HttpMethodKey = (typeof httpHandlerKeys)[number];

/**
 * Normalizes a filesystem-routing path template into the radix3 pattern format.
 */
export function toRadixPath(rawPath: string): string {
  return rawPath
    .replace(/\([^)/]+\)/g, "")
    .replace(/\/+/g, "/")
    .replace(/\*([^/]*)/g, (_, m: string) => `**:${m}`)
    .split("/")
    .map((s) => (s.startsWith(":") || s.startsWith("*") ? s : encodeURIComponent(s)))
    .join("/");
}