import { describe, expect, test } from "bun:test";
import type { LookupFn } from "@/lib/net/urlSafety";
import { createFetchStub } from "@/lib/testFetchStub";
import {
  assertSafeCaldavUrl,
  CaldavUrlRejectedError,
  createCaldavClient,
  deleteRemoteEvent,
  fetchRemoteCalendars,
  pushEventToRemote,
  testCaldavConnection
} from "./client";

describe("assertSafeCaldavUrl", () => {
  const denyLookup: LookupFn = async () => {
    throw new Error("DNS should not be called");
  };
  const publicLookup: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];

  test("accepts https:// public host", async () => {
    const url = await assertSafeCaldavUrl("https://caldav.example.com/remote.php/dav", {
      lookup: publicLookup
    });
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe("caldav.example.com");
  });

  test("accepts http:// public host (self-hosted CalDAV case)", async () => {
    const url = await assertSafeCaldavUrl("http://caldav.example.com/", {
      lookup: publicLookup
    });
    expect(url.protocol).toBe("http:");
  });

  test("rejects literal loopback IPv4 (http://127.0.0.1)", async () => {
    expect(
      assertSafeCaldavUrl("http://127.0.0.1:8008/", { lookup: denyLookup })
    ).rejects.toBeInstanceOf(CaldavUrlRejectedError);
  });

  test("rejects cloud metadata literal 169.254.169.254", async () => {
    expect(
      assertSafeCaldavUrl("http://169.254.169.254/latest/meta-data/", {
        lookup: denyLookup
      })
    ).rejects.toBeInstanceOf(CaldavUrlRejectedError);
  });

  test("rejects RFC 1918 private range (10.0.0.5)", async () => {
    expect(
      assertSafeCaldavUrl("https://10.0.0.5/dav", { lookup: denyLookup })
    ).rejects.toBeInstanceOf(CaldavUrlRejectedError);
  });

  test("rejects IPv6 loopback [::1]", async () => {
    expect(
      assertSafeCaldavUrl("https://[::1]:8008/", { lookup: denyLookup })
    ).rejects.toBeInstanceOf(CaldavUrlRejectedError);
  });

  test("rejects non-http(s) schemes", async () => {
    for (const url of ["file:///etc/passwd", "ftp://caldav.example.com/", "javascript:1"]) {
      const err = await assertSafeCaldavUrl(url, { lookup: denyLookup }).catch(
        (e: Error) => e
      );
      expect(err).toBeInstanceOf(CaldavUrlRejectedError);
      expect((err as CaldavUrlRejectedError).reason).toBe("unsupported-protocol");
    }
  });

  test("rejects hostnames that resolve to a private address", async () => {
    const lookup: LookupFn = async () => [{ address: "10.0.0.5", family: 4 }];
    const err = await assertSafeCaldavUrl("https://internal.example.test/", {
      lookup
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(CaldavUrlRejectedError);
    expect((err as CaldavUrlRejectedError).reason).toBe("private-ip");
  });

  test("rejects hostnames where *any* resolved record is private (rebinding-style)", async () => {
    const lookup: LookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 }
    ];
    const err = await assertSafeCaldavUrl("https://mixed.example.test/", {
      lookup
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(CaldavUrlRejectedError);
    expect((err as CaldavUrlRejectedError).reason).toBe("private-ip");
  });

  test("rejects malformed URLs", async () => {
    const err = await assertSafeCaldavUrl("not a url", { lookup: denyLookup }).catch(
      (e: Error) => e
    );
    expect(err).toBeInstanceOf(CaldavUrlRejectedError);
    expect((err as CaldavUrlRejectedError).reason).toBe("invalid-url");
  });
});

type DavRequest = { url: string; method: string; authorization: string | null };
type DavServerOptions = {
  /** Answers instead of the default server for "METHOD host/path". */
  routes?: Record<string, () => Response>;
  homeHref?: string;
  calendarHref?: string;
};

/**
 * A small CalDAV server behind an injected fetch, so the real `tsdav` runs.
 * Requests are listed with the host name, `connections` has the addresses.
 */
function createDavServer(options: DavServerOptions = {}) {
  const requests: DavRequest[] = [];
  const connections: string[] = [];
  const multistatus = (href: string, props: string) =>
    new Response(
      `<?xml version="1.0"?>
      <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response>
        <d:href>${href}</d:href>
        <d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
      </d:response></d:multistatus>`,
      { status: 207, headers: { "Content-Type": "application/xml" } }
    );
  const homeHref = options.homeHref ?? "/home/";
  const calendarHref = options.calendarHref ?? "/home/work/";

  const answer = (method: string, target: string, body: string): Response => {
    const custom = options.routes?.[`${method} ${target}`];
    if (custom) return custom();
    const path = target.slice(target.indexOf("/"));
    if (path.startsWith("/.well-known/")) return new Response(null, { status: 404 });
    if (method !== "PROPFIND" && method !== "REPORT") return new Response(null, { status: 201 });
    if (body.includes("current-user-principal")) {
      return multistatus(
        path,
        "<d:current-user-principal><d:href>/me/</d:href></d:current-user-principal>"
      );
    }
    if (body.includes("calendar-home-set")) {
      return multistatus(
        path,
        `<c:calendar-home-set><d:href>${homeHref}</d:href></c:calendar-home-set>`
      );
    }
    return multistatus(
      calendarHref,
      "<d:displayname>Work</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>"
    );
  };

  const fetchStub = createFetchStub(async (input, init) => {
    const pinned = new URL(String(input));
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    const target = `${headers.get("host")}${pinned.pathname}`;
    connections.push(pinned.hostname);
    requests.push({ url: target, method, authorization: headers.get("authorization") });
    return answer(method, target, String(init?.body ?? ""));
  });
  return { fetch: fetchStub, requests, connections };
}

describe("createCaldavClient — SSRF guard", () => {
  const config = { url: "https://caldav.example.com/dav/", user: "u", password: "p" };
  const publicAddress = "93.184.216.34";
  const lookup: LookupFn = async (host) => [
    { address: host === "internal.example.test" ? "10.0.0.5" : publicAddress, family: 4 }
  ];
  const redirectTo = (location: string, status = 301) => () =>
    new Response(null, { status, headers: { location } });

  test("throws CaldavUrlRejectedError before any request for private URLs", async () => {
    const server = createDavServer();
    await expect(
      createCaldavClient({ ...config, url: "http://127.0.0.1/" }, { fetch: server.fetch })
    ).rejects.toBeInstanceOf(CaldavUrlRejectedError);
    expect(server.requests).toHaveLength(0);
  });

  test("sends every request to a checked address and reports URLs with the host name", async () => {
    const server = createDavServer();
    const client = await createCaldavClient(config, { fetch: server.fetch, lookup });
    const [calendar] = await fetchRemoteCalendars(client);
    expect(calendar?.url).toBe("https://caldav.example.com/home/work/");

    const pushed = await pushEventToRemote(client, calendar!, "event-1", "BEGIN:VCALENDAR");
    expect(pushed.url).toBe("https://caldav.example.com/home/work/event-1.ics");
    expect(server.requests.at(-1)).toEqual({
      url: "caldav.example.com/home/work/event-1.ics",
      method: "PUT",
      authorization: `Basic ${btoa("u:p")}`
    });
    expect(new Set(server.connections)).toEqual(new Set([publicAddress]));
  });

  test("stops when DNS changes to a private address after the first check", async () => {
    const server = createDavServer();
    let lookups = 0;
    const rebinding: LookupFn = async () => [
      { address: lookups++ === 0 ? publicAddress : "127.0.0.1", family: 4 }
    ];
    await expect(
      createCaldavClient(config, { fetch: server.fetch, lookup: rebinding })
    ).rejects.toThrow("private-ip");
    expect(lookups).toBeGreaterThan(1);
    expect(server.requests).toHaveLength(0);
  });

  test("uses the target of a service discovery redirect", async () => {
    const server = createDavServer({
      routes: { "PROPFIND caldav.example.com/.well-known/caldav": redirectTo("/remote/dav/") }
    });
    await createCaldavClient(config, { fetch: server.fetch, lookup });
    expect(server.requests[1]).toMatchObject({
      url: "caldav.example.com/remote/dav/",
      method: "PROPFIND"
    });
  });

  test("follows a normal redirect", async () => {
    const server = createDavServer({
      homeHref: "/home",
      routes: { "PROPFIND caldav.example.com/home": redirectTo("/home/") }
    });
    const client = await createCaldavClient(config, { fetch: server.fetch, lookup });
    expect(await fetchRemoteCalendars(client)).toHaveLength(1);
    expect(server.requests.map((request) => request.url)).toContain("caldav.example.com/home/");
  });

  test("does not follow a redirect to a private address", async () => {
    const server = createDavServer({
      routes: { "PROPFIND caldav.example.com/home/": redirectTo("http://internal.example.test/") }
    });
    const client = await createCaldavClient(config, { fetch: server.fetch, lookup });
    await expect(fetchRemoteCalendars(client)).rejects.toThrow("private-ip");
    expect(new Set(server.connections)).toEqual(new Set([publicAddress]));
  });

  test("does not request private hrefs that the server or the database names", async () => {
    const homeServer = createDavServer({ homeHref: "http://169.254.169.254/latest/" });
    const homeClient = await createCaldavClient(config, { fetch: homeServer.fetch, lookup });
    await expect(fetchRemoteCalendars(homeClient)).rejects.toThrow("private-ip");

    const calendarServer = createDavServer({ calendarHref: "https://internal.example.test/cal/" });
    const calendarClient = await createCaldavClient(config, {
      fetch: calendarServer.fetch,
      lookup
    });
    await expect(fetchRemoteCalendars(calendarClient)).rejects.toThrow("private-ip");
    await expect(
      deleteRemoteEvent(calendarClient, "https://internal.example.test/cal/1.ics")
    ).rejects.toThrow("private-ip");

    const connections = [...homeServer.connections, ...calendarServer.connections];
    expect(new Set(connections)).toEqual(new Set([publicAddress]));
  });
});

describe("testCaldavConnection — SSRF guard surfaces a clear message", () => {
  const denyLookup: LookupFn = async () => {
    throw new Error("DNS should not be called");
  };

  test("returns {ok:false, message} with the rejection reason for private URLs", async () => {
    const res = await testCaldavConnection(
      { url: "http://169.254.169.254/", user: "u", password: "p" },
      { lookup: denyLookup }
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("private-ip");
  });

  test("returns {ok:false, message} for unsupported-protocol", async () => {
    const res = await testCaldavConnection(
      { url: "file:///etc/passwd", user: "u", password: "p" },
      { lookup: denyLookup }
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("unsupported-protocol");
  });
});
