import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Classifies an IPv4 or IPv6 address literal as "public" (routable on the
 * public internet) or not. Non-public ranges include loopback, link-local,
 * RFC 1918 private, unspecified, and multicast addresses.
 *
 * Returns `false` for any string that is not a valid IP literal.
 */
export function isPublicIp(addr: string): boolean {
  const version = isIP(addr);
  if (version === 4) return isPublicIpv4(addr);
  if (version === 6) return isPublicIpv6(addr);
  return false;
}

function isPublicIpv4(addr: string): boolean {
  const parts = addr.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = octets;

  // 0.0.0.0/8 — "this network" (includes unspecified 0.0.0.0)
  if (a === 0) return false;
  // 10.0.0.0/8 — RFC 1918 private
  if (a === 10) return false;
  // 127.0.0.0/8 — loopback
  if (a === 127) return false;
  // 169.254.0.0/16 — link-local
  if (a === 169 && b === 254) return false;
  // 172.16.0.0/12 — RFC 1918 private
  if (a === 172 && b >= 16 && b <= 31) return false;
  // 192.168.0.0/16 — RFC 1918 private
  if (a === 192 && b === 168) return false;
  // 224.0.0.0/4 — multicast
  if (a >= 224 && a <= 239) return false;

  return true;
}

function isPublicIpv6(addr: string): boolean {
  const lower = addr.toLowerCase();

  // IPv4-mapped (::ffff:1.2.3.4) — reuse IPv4 classification so that
  // ::ffff:127.0.0.1 is rejected as loopback.
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPublicIpv4(mapped[1]);
  // IPv4-compatible (::1.2.3.4) — deprecated but possible.
  const compat = lower.match(/^::(\d+\.\d+\.\d+\.\d+)$/);
  if (compat) return isPublicIpv4(compat[1]);

  const groups = expandIpv6(lower);
  if (!groups) return false;

  // IPv4-mapped in hex form: URL parsing turns [::ffff:127.0.0.1] into [::ffff:7f00:1].
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return isPublicIpv4(
      [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join(".")
    );
  }

  // unspecified ::
  if (groups.every((g) => g === 0)) return false;
  // loopback ::1
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return false;
  // multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return false;
  // link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) return false;
  // unique local fc00::/7 (includes fd00::/8)
  if ((groups[0] & 0xfe00) === 0xfc00) return false;

  return true;
}

/**
 * Expands an IPv6 literal (possibly compressed with `::`) into its eight
 * 16-bit groups as numbers. Returns `null` if the input is malformed.
 */
function expandIpv6(addr: string): number[] | null {
  if (addr.indexOf("::") !== addr.lastIndexOf("::")) return null;
  const doubleColonIdx = addr.indexOf("::");
  let parts: string[];
  if (doubleColonIdx >= 0) {
    const headStr = addr.slice(0, doubleColonIdx);
    const tailStr = addr.slice(doubleColonIdx + 2);
    const head = headStr.length ? headStr.split(":") : [];
    const tail = tailStr.length ? tailStr.split(":") : [];
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    parts = [...head, ...new Array(missing).fill("0"), ...tail];
  } else {
    parts = addr.split(":");
  }
  if (parts.length !== 8) return null;
  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

export type AssertPublicUrlRejectionReason =
  | "invalid-url"
  | "unsupported-protocol"
  | "empty-host"
  | "private-ip"
  | "no-dns-records"
  | "dns-lookup-failed";

export type PublicUrl = { url: URL; resolved: string[] };

export type AssertPublicUrlResult =
  | ({ ok: true } & PublicUrl)
  | { ok: false; reason: AssertPublicUrlRejectionReason };

/**
 * Parses `rawUrl`, enforces an allowed-protocol list (default `["https:"]`),
 * rejects literal IP hosts in private/loopback/link-local/multicast/
 * unspecified ranges, and resolves the hostname via DNS, rejecting if
 * *any* resolved address falls in those same ranges. Use this before
 * issuing server-side `fetch()` / client connections to URLs that come
 * from untrusted input (e.g. email headers, user-configured server URLs)
 * to mitigate SSRF.
 *
 * Pass `protocols: ["http:", "https:"]` only for contexts where plain
 * HTTP is legitimately supported for publicly reachable servers (for
 * example, a self-hosted CalDAV server exposed through a public reverse
 * proxy). The private-IP / DNS guards still apply, so the host must
 * still resolve only to public IPs — `http://127.0.0.1/` and
 * private / LAN hosts (RFC 1918, link-local, etc.) are still rejected.
 */
export type LookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: LookupFn = (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

const DEFAULT_PROTOCOLS = ["https:"] as const;

export async function assertPublicUrl(
  rawUrl: string,
  options?: { lookup?: LookupFn; protocols?: readonly string[] }
): Promise<AssertPublicUrlResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid-url" };
  }
  const allowedProtocols = options?.protocols ?? DEFAULT_PROTOCOLS;
  if (!allowedProtocols.includes(parsed.protocol)) {
    return { ok: false, reason: "unsupported-protocol" };
  }

  // URL.hostname keeps brackets around IPv6 literals (e.g. `[::1]`). Strip
  // them, and drop any zone identifier (`%eth0`) before classification.
  let host = parsed.hostname;
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  host = host.replace(/%.*$/, "");
  if (!host) return { ok: false, reason: "empty-host" };

  if (isIP(host)) {
    if (!isPublicIp(host)) return { ok: false, reason: "private-ip" };
    return { ok: true, url: parsed, resolved: [host] };
  }

  const lookup = options?.lookup ?? defaultLookup;
  let addrs: Array<{ address: string; family: number }>;
  try {
    addrs = await lookup(host);
  } catch {
    return { ok: false, reason: "dns-lookup-failed" };
  }
  if (addrs.length === 0) return { ok: false, reason: "no-dns-records" };
  for (const { address } of addrs) {
    if (!isPublicIp(address)) return { ok: false, reason: "private-ip" };
  }
  return { ok: true, url: parsed, resolved: addrs.map((a) => a.address) };
}

const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"]);

/**
 * Requests a URL that `assertPublicUrl` accepted from the very addresses it
 * checked. A plain `fetch` resolves the name again, and a hostile DNS server
 * can answer that second query with a private address.
 *
 * Never follows a redirect, because its target is unchecked: it fails, or
 * returns the redirect itself with `redirect: "manual"`.
 */
export async function fetchPublicUrl(
  { url, resolved }: PublicUrl,
  init: RequestInit = {},
  doFetch: typeof fetch = fetch
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Host", url.host);
  const pinnedInit: BunFetchRequestInit = {
    ...init,
    headers,
    redirect: init.redirect === "manual" ? "manual" : "error",
    // The certificate must still belong to the name, not to the address.
    ...(isIP(url.hostname.replace(/^\[|\]$/g, "")) ? {} : { tls: { serverName: url.hostname } })
  };
  // IPv4 first: hosts without IPv6, such as most containers, still get IPv6 addresses from DNS.
  const addresses = [...resolved].sort((a, b) => isIP(a) - isIP(b));
  let failure: unknown;
  for (const address of addresses) {
    const pinned = new URL(url);
    pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
    try {
      const response = await doFetch(pinned.href, pinnedInit);
      // Callers resolve relative links against this, so it must name the host, not the address.
      Object.defineProperty(response, "url", { value: url.href });
      return response;
    } catch (error) {
      // Only a connection that never came about may be repeated: the request could cost money.
      if (!UNREACHABLE_CODES.has((error as { code?: string }).code ?? "")) throw error;
      failure = error;
    }
  }
  throw failure;
}

export class PublicUrlRejectedError extends Error {
  readonly reason: AssertPublicUrlRejectionReason;
  constructor(reason: AssertPublicUrlRejectionReason, subject = "URL") {
    super(`${subject} rejected (${reason})`);
    this.name = "PublicUrlRejectedError";
    this.reason = reason;
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/** The request for the next hop, changed the way the fetch standard prescribes. */
function redirectedInit(init: RequestInit, status: number, from: URL, to: URL): RequestInit {
  const headers = new Headers(init.headers);
  if (from.origin !== to.origin) {
    for (const name of ["authorization", "cookie", "proxy-authorization"]) headers.delete(name);
  }
  const method = (init.method ?? "GET").toUpperCase();
  const becomesGet =
    status === 303 ? method !== "GET" && method !== "HEAD" : status < 303 && method === "POST";
  if (!becomesGet) return { ...init, headers };
  for (const name of [...headers.keys()]) {
    if (name.startsWith("content-")) headers.delete(name);
  }
  return { ...init, headers, method: "GET", body: undefined };
}

/**
 * Drop-in for `fetch` with an untrusted URL: checks the URL and every redirect
 * target with `assertPublicUrl` and connects only to the checked addresses.
 * Throws `PublicUrlRejectedError` when a check fails.
 */
export async function fetchUntrustedUrl(
  rawUrl: string | URL,
  init: RequestInit = {},
  options: { lookup?: LookupFn; protocols?: readonly string[]; fetch?: typeof fetch } = {}
): Promise<Response> {
  const redirect = init.redirect ?? "follow";
  let target = String(rawUrl);
  let request: RequestInit = { ...init, redirect: redirect === "follow" ? "manual" : redirect };
  for (let redirects = 0; ; redirects += 1) {
    const checked = await assertPublicUrl(target, options);
    if (!checked.ok) throw new PublicUrlRejectedError(checked.reason);
    const response = await fetchPublicUrl(checked, request, options.fetch);
    const location = response.headers.get("location");
    if (redirect !== "follow" || !REDIRECT_STATUSES.has(response.status) || !location) {
      return response;
    }
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) throw new Error("Too many redirects");
    const next = new URL(location, checked.url);
    request = redirectedInit(request, response.status, checked.url, next);
    target = next.href;
  }
}
