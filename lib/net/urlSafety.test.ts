import { describe, expect, it } from "bun:test";
import {
  assertPublicUrl,
  fetchPublicUrl,
  fetchUntrustedUrl,
  isPublicIp,
  type LookupFn
} from "./urlSafety";

describe("isPublicIp — IPv4", () => {
  it("rejects unspecified 0.0.0.0 and the 0.0.0.0/8 range", () => {
    expect(isPublicIp("0.0.0.0")).toBe(false);
    expect(isPublicIp("0.1.2.3")).toBe(false);
  });

  it("rejects loopback 127.0.0.0/8", () => {
    expect(isPublicIp("127.0.0.1")).toBe(false);
    expect(isPublicIp("127.255.255.254")).toBe(false);
  });

  it("rejects RFC 1918 private ranges", () => {
    expect(isPublicIp("10.0.0.1")).toBe(false);
    expect(isPublicIp("10.255.255.255")).toBe(false);
    expect(isPublicIp("172.16.0.1")).toBe(false);
    expect(isPublicIp("172.31.255.255")).toBe(false);
    expect(isPublicIp("192.168.0.1")).toBe(false);
    expect(isPublicIp("192.168.255.255")).toBe(false);
  });

  it("accepts addresses just outside 172.16.0.0/12", () => {
    expect(isPublicIp("172.15.255.255")).toBe(true);
    expect(isPublicIp("172.32.0.0")).toBe(true);
  });

  it("rejects link-local 169.254.0.0/16", () => {
    expect(isPublicIp("169.254.0.1")).toBe(false);
    expect(isPublicIp("169.254.169.254")).toBe(false); // cloud metadata
    expect(isPublicIp("169.254.255.255")).toBe(false);
  });

  it("accepts 169.253.x and 169.255.x which are outside link-local", () => {
    expect(isPublicIp("169.253.0.1")).toBe(true);
    expect(isPublicIp("169.255.0.1")).toBe(true);
  });

  it("rejects multicast 224.0.0.0/4", () => {
    expect(isPublicIp("224.0.0.1")).toBe(false);
    expect(isPublicIp("239.255.255.255")).toBe(false);
  });

  it("accepts legitimate public IPv4 addresses", () => {
    expect(isPublicIp("8.8.8.8")).toBe(true);
    expect(isPublicIp("1.1.1.1")).toBe(true);
    expect(isPublicIp("93.184.216.34")).toBe(true); // example.com
  });

  it("rejects malformed IPv4 strings", () => {
    expect(isPublicIp("999.0.0.0")).toBe(false);
    expect(isPublicIp("1.2.3")).toBe(false);
    expect(isPublicIp("not-an-ip")).toBe(false);
    expect(isPublicIp("")).toBe(false);
  });
});

describe("isPublicIp — IPv6", () => {
  it("rejects unspecified :: and loopback ::1", () => {
    expect(isPublicIp("::")).toBe(false);
    expect(isPublicIp("::1")).toBe(false);
    expect(isPublicIp("0:0:0:0:0:0:0:1")).toBe(false);
  });

  it("rejects link-local fe80::/10", () => {
    expect(isPublicIp("fe80::1")).toBe(false);
    expect(isPublicIp("febf::1")).toBe(false);
  });

  it("rejects unique local fc00::/7 (fc/fd)", () => {
    expect(isPublicIp("fc00::1")).toBe(false);
    expect(isPublicIp("fd12:3456:789a::1")).toBe(false);
  });

  it("rejects multicast ff00::/8", () => {
    expect(isPublicIp("ff02::1")).toBe(false);
    expect(isPublicIp("ffff::")).toBe(false);
  });

  it("rejects IPv4-mapped IPv6 pointing at private IPv4", () => {
    expect(isPublicIp("::ffff:127.0.0.1")).toBe(false);
    expect(isPublicIp("::ffff:169.254.169.254")).toBe(false);
    expect(isPublicIp("::ffff:10.0.0.1")).toBe(false);
  });

  it("rejects the hex form that URL parsing makes of a mapped private IPv4", () => {
    expect(isPublicIp("::ffff:7f00:1")).toBe(false);
    expect(isPublicIp("::ffff:a9fe:a9fe")).toBe(false);
    expect(isPublicIp("::ffff:a00:1")).toBe(false);
  });

  it("accepts IPv4-mapped IPv6 pointing at public IPv4", () => {
    expect(isPublicIp("::ffff:8.8.8.8")).toBe(true);
    expect(isPublicIp("::ffff:808:808")).toBe(true);
  });

  it("accepts global unicast IPv6 addresses", () => {
    expect(isPublicIp("2001:4860:4860::8888")).toBe(true); // Google DNS
    expect(isPublicIp("2606:4700:4700::1111")).toBe(true); // Cloudflare DNS
  });

  it("rejects malformed IPv6 strings", () => {
    expect(isPublicIp("2001::1::1")).toBe(false);
    expect(isPublicIp("xyz::1")).toBe(false);
  });
});

describe("isPublicIp — reserved ranges and embedded IPv4", () => {
  it("rejects shared, benchmark, protocol and reserved IPv4 ranges but not their neighbours", () => {
    for (const address of [
      "100.64.0.1",
      "100.127.255.255",
      "192.0.0.1",
      "198.18.0.1",
      "198.19.255.255",
      "240.0.0.1",
      "255.255.255.255"
    ]) {
      expect(isPublicIp(address)).toBe(false);
    }
    for (const address of ["100.63.255.255", "100.128.0.1", "192.0.1.1", "198.17.0.1", "198.20.0.1"]) {
      expect(isPublicIp(address)).toBe(true);
    }
  });

  it("classifies an IPv6 address by the IPv4 address in it", () => {
    for (const address of [
      "::7f00:1",
      "::ffff:7f00:1",
      "64:ff9b::7f00:1",
      "64:ff9b::a00:5",
      "64:ff9b:1::808:808",
      "2002:7f00:1::",
      "2002:a00:5::1"
    ]) {
      expect(isPublicIp(address)).toBe(false);
    }
    for (const address of ["::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1"]) {
      expect(isPublicIp(address)).toBe(true);
    }
  });
});

describe("assertPublicUrl", () => {
  const denyLookup: LookupFn = async () => {
    throw new Error("DNS should not be called in this test");
  };

  it("rejects invalid URLs", async () => {
    const res = await assertPublicUrl("not a url", { lookup: denyLookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("invalid-url");
  });

  it("rejects non-https protocols", async () => {
    for (const url of [
      "http://example.com/",
      "ftp://example.com/",
      "file:///etc/passwd",
      "gopher://example.com/",
      "javascript:alert(1)"
    ]) {
      const res = await assertPublicUrl(url, { lookup: denyLookup });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe("unsupported-protocol");
    }
  });

  it("rejects literal loopback IPv4 without DNS", async () => {
    const res = await assertPublicUrl("https://127.0.0.1/path", { lookup: denyLookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("private-ip");
  });

  it("rejects literal cloud metadata IP without DNS", async () => {
    const res = await assertPublicUrl("https://169.254.169.254/latest/meta-data/", {
      lookup: denyLookup
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("private-ip");
  });

  it("rejects literal IPv6 loopback in bracket form", async () => {
    const res = await assertPublicUrl("https://[::1]/", { lookup: denyLookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("private-ip");
  });

  it("rejects IPv6 link-local fe80::1", async () => {
    const res = await assertPublicUrl("https://[fe80::1]/", { lookup: denyLookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("private-ip");
  });

  it("accepts literal public IPv4 without DNS", async () => {
    const res = await assertPublicUrl("https://8.8.8.8/", { lookup: denyLookup });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.resolved).toEqual(["8.8.8.8"]);
  });

  it("rejects hostnames that resolve to a private address", async () => {
    const lookup: LookupFn = async () => [{ address: "10.0.0.5", family: 4 }];
    const res = await assertPublicUrl("https://internal.example.test/", { lookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("private-ip");
  });

  it("rejects hostnames where any resolved record is private (DNS rebinding-style)", async () => {
    const lookup: LookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 }
    ];
    const res = await assertPublicUrl("https://mixed.example.test/", { lookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("private-ip");
  });

  it("accepts hostnames that resolve only to public addresses", async () => {
    const lookup: LookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }
    ];
    const res = await assertPublicUrl("https://example.com/path", { lookup });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.resolved).toContain("93.184.216.34");
      expect(res.url.hostname).toBe("example.com");
    }
  });

  it("reports dns-lookup-failed when resolution throws", async () => {
    const lookup: LookupFn = async () => {
      throw new Error("ENOTFOUND");
    };
    const res = await assertPublicUrl("https://nonexistent.example.invalid/", { lookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("dns-lookup-failed");
  });

  it("reports no-dns-records when resolution returns empty", async () => {
    const lookup: LookupFn = async () => [];
    const res = await assertPublicUrl("https://empty.example.test/", { lookup });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("no-dns-records");
  });
});

describe("assertPublicUrl — protocols option", () => {
  const denyLookup: LookupFn = async () => {
    throw new Error("DNS should not be called in this test");
  };

  it("accepts http:// when protocols allows it (e.g. self-hosted CalDAV)", async () => {
    const lookup: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    const res = await assertPublicUrl("http://caldav.example.com/", {
      lookup,
      protocols: ["http:", "https:"]
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.url.protocol).toBe("http:");
  });

  it("accepts https:// when protocols allows both schemes", async () => {
    const lookup: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    const res = await assertPublicUrl("https://caldav.example.com/", {
      lookup,
      protocols: ["http:", "https:"]
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.url.protocol).toBe("https:");
  });

  it("still rejects private-IP even when protocols allows http://", async () => {
    const res = await assertPublicUrl("http://127.0.0.1/", {
      lookup: denyLookup,
      protocols: ["http:", "https:"]
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("private-ip");
  });

  it("rejects http:// when only https: is in the allowed list", async () => {
    const res = await assertPublicUrl("http://example.com/", {
      lookup: denyLookup,
      protocols: ["https:"]
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("unsupported-protocol");
  });

  it("still rejects ftp/file/javascript even when http+https are allowed", async () => {
    for (const url of ["ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)"]) {
      const res = await assertPublicUrl(url, {
        lookup: denyLookup,
        protocols: ["http:", "https:"]
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe("unsupported-protocol");
    }
  });
});

type Call = { url: string; init: BunFetchRequestInit };
const recordCalls = (answer: (url: string) => Response) => {
  const calls: Call[] = [];
  const doFetch = async (url: string, init: BunFetchRequestInit) => {
    calls.push({ url, init });
    return answer(url);
  };
  return { calls, doFetch: doFetch as unknown as typeof fetch };
};

describe("fetchPublicUrl", () => {
  const refuse = () => {
    throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
  };

  it("connects to the checked address and keeps the host name for the server", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) =>
        Response.json({
          host: request.headers.get("host"),
          path: new URL(request.url).pathname,
          key: request.headers.get("authorization"),
          body: await request.text()
        })
    });
    // The name does not resolve, so only the address can lead to the server.
    const url = new URL(`http://ai.example.invalid:${server.port}/v1/chat`);
    const response = await fetchPublicUrl(
      { url, resolved: ["127.0.0.1"] },
      { method: "POST", headers: { Authorization: "Bearer synthetic" }, body: "question" }
    );
    expect(response.url).toBe(url.href);
    expect(await response.json()).toEqual({
      host: url.host,
      path: "/v1/chat",
      key: "Bearer synthetic",
      body: "question"
    });
    await server.stop(true);
  });

  it("checks the certificate against the host name and refuses redirects", async () => {
    const { calls, doFetch } = recordCalls(() => new Response());
    const url = new URL("https://ai.example.com/v1");
    await fetchPublicUrl({ url, resolved: ["2001:db8::1"] }, {}, doFetch);
    expect(calls[0]?.url).toBe("https://[2001:db8::1]/v1");
    expect(calls[0]?.init).toMatchObject({
      redirect: "error",
      tls: { serverName: "ai.example.com" }
    });
  });

  it("tries the next address only when there was no connection", async () => {
    const url = new URL("https://ai.example.com/");
    const resolved = ["2001:db8::1", "192.0.2.1"];
    const reachable = async () => true;
    const fallback = recordCalls((target) =>
      target.includes("192.0.2.1") ? refuse() : new Response("ok")
    );
    const response = await fetchPublicUrl({ url, resolved }, {}, fallback.doFetch, reachable);
    expect(await response.text()).toBe("ok");
    expect(fallback.calls.map((call) => call.url)).toEqual([
      "https://192.0.2.1/",
      "https://[2001:db8::1]/"
    ]);

    const broken = recordCalls(() => {
      throw new Error("connection lost");
    });
    await expect(fetchPublicUrl({ url, resolved }, {}, broken.doFetch, reachable)).rejects.toThrow("lost");
    expect(broken.calls).toHaveLength(1);

    const unreachable = recordCalls(refuse);
    await expect(
      fetchPublicUrl({ url, resolved }, {}, unreachable.doFetch, reachable)
    ).rejects.toThrow("refused");
    expect(unreachable.calls).toHaveLength(2);
  });

  it("sends nothing to an address that does not answer while another one is left", async () => {
    const { calls, doFetch } = recordCalls(() => new Response("ok"));
    const probed: string[] = [];
    const url = new URL("https://ai.example.com/");
    const resolved = ["192.0.2.1", "192.0.2.2", "2001:db8::1"];
    await fetchPublicUrl({ url, resolved }, {}, doFetch, async (address, port) => {
      probed.push(`${address} ${port}`);
      return false;
    });
    expect(probed).toEqual(["192.0.2.1 443", "192.0.2.2 443"]);
    expect(calls.map((call) => call.url)).toEqual(["https://[2001:db8::1]/"]);
  });

  it("skips an address that refuses the connection", async () => {
    const server = Bun.serve({ port: 0, hostname: "::1", fetch: () => new Response("ok") });
    const url = new URL(`http://ai.example.invalid:${server.port}/`);
    const { calls, doFetch } = recordCalls(() => new Response("ok"));
    await fetchPublicUrl({ url, resolved: ["127.0.0.1", "::1"] }, {}, doFetch);
    expect(calls.map((call) => call.url)).toEqual([`http://[::1]:${server.port}/`]);
    await server.stop(true);
  });
});

describe("fetchUntrustedUrl", () => {
  const addresses: Record<string, string> = {
    "start.example.test": "192.0.2.1",
    "next.example.test": "192.0.2.2",
    "internal.example.test": "10.0.0.5"
  };
  const lookup: LookupFn = async (host) => [{ address: addresses[host] ?? "", family: 4 }];
  const redirectTo = (location: string, status = 302) =>
    new Response(null, { status, headers: { location } });
  const headersOf = (call?: Call) => new Headers(call?.init.headers);

  it("connects to the address of the check, whatever DNS answers afterwards", async () => {
    const answers = ["192.0.2.1", "127.0.0.1"];
    const { calls, doFetch } = recordCalls(() => new Response("ok"));
    const options = {
      fetch: doFetch,
      lookup: async () => [{ address: answers.shift() ?? "", family: 4 }]
    };
    await fetchUntrustedUrl("https://rebind.example.test/", {}, options);
    expect(calls.map((call) => call.url)).toEqual(["https://192.0.2.1/"]);
    expect(answers).toEqual(["127.0.0.1"]);

    await expect(fetchUntrustedUrl("https://rebind.example.test/", {}, options)).rejects.toThrow(
      "private-ip"
    );
    expect(calls).toHaveLength(1);
  });

  it("checks DNS again when a redirect leads back to the same host", async () => {
    const answers = ["192.0.2.1", "127.0.0.1"];
    const { calls, doFetch } = recordCalls(() => redirectTo("/again"));
    await expect(
      fetchUntrustedUrl("https://rebind.example.test/", {}, {
        fetch: doFetch,
        lookup: async () => [{ address: answers.shift() ?? "", family: 4 }]
      })
    ).rejects.toThrow("private-ip");
    expect(calls).toHaveLength(1);
  });

  it("follows a redirect to another public host without passing the login on", async () => {
    const { calls, doFetch } = recordCalls((url) =>
      url.includes("192.0.2.1") ? redirectTo("https://next.example.test/dav/", 307) : new Response("ok")
    );
    const response = await fetchUntrustedUrl(
      "https://start.example.test/",
      { method: "PROPFIND", headers: { Authorization: "Basic synthetic", Depth: "0" }, body: "<x/>" },
      { fetch: doFetch, lookup }
    );
    expect(await response.text()).toBe("ok");
    expect(response.url).toBe("https://next.example.test/dav/");
    expect(calls[1]).toMatchObject({
      url: "https://192.0.2.2/dav/",
      init: { method: "PROPFIND", body: "<x/>", tls: { serverName: "next.example.test" } }
    });
    expect(headersOf(calls[1]).get("host")).toBe("next.example.test");
    expect(headersOf(calls[1]).get("depth")).toBe("0");
    expect(headersOf(calls[1]).has("authorization")).toBe(false);
  });

  it("keeps the login for a relative redirect on the same origin", async () => {
    const { calls, doFetch } = recordCalls((url) =>
      url.endsWith("/dav") ? redirectTo("/dav/", 301) : new Response("ok")
    );
    await fetchUntrustedUrl(
      "https://start.example.test/dav",
      { method: "PROPFIND", headers: { Authorization: "Basic synthetic" } },
      { fetch: doFetch, lookup }
    );
    expect(calls[1]).toMatchObject({ url: "https://192.0.2.1/dav/", init: { method: "PROPFIND" } });
    expect(headersOf(calls[1]).get("authorization")).toBe("Basic synthetic");
  });

  it("turns a redirected POST into a GET without body, except for 307 and 308", async () => {
    const methodAfter = async (status: number) => {
      const { calls, doFetch } = recordCalls((url) =>
        url.endsWith("/done") ? new Response() : redirectTo("/done", status)
      );
      await fetchUntrustedUrl(
        "https://start.example.test/",
        { method: "POST", headers: { "Content-Type": "text/plain" }, body: "x" },
        { fetch: doFetch, lookup }
      );
      const { method, body } = calls[1]!.init;
      return [method, body, headersOf(calls[1]).get("content-type")];
    };
    for (const status of [301, 302, 303]) {
      expect(await methodAfter(status)).toEqual(["GET", undefined, null]);
    }
    for (const status of [307, 308]) {
      expect(await methodAfter(status)).toEqual(["POST", "x", "text/plain"]);
    }
  });

  it("never requests a redirect target that is private or has another protocol", async () => {
    const targets = {
      "https://internal.example.test/": "private-ip",
      "https://169.254.169.254/latest/meta-data/": "private-ip",
      "https://[::ffff:127.0.0.1]/": "private-ip",
      "http://next.example.test/": "unsupported-protocol"
    };
    for (const [target, reason] of Object.entries(targets)) {
      const { calls, doFetch } = recordCalls(() => redirectTo(target));
      await expect(
        fetchUntrustedUrl("https://start.example.test/", {}, { fetch: doFetch, lookup })
      ).rejects.toMatchObject({ name: "PublicUrlRejectedError", reason });
      expect(calls).toHaveLength(1);
    }
  });

  it("allows other protocols only for redirect targets requested with GET", async () => {
    const callsAfter = async (status: number) => {
      const { calls, doFetch } = recordCalls((url) =>
        url.startsWith("https:") ? redirectTo("http://next.example.test/", status) : new Response()
      );
      await fetchUntrustedUrl(
        "https://start.example.test/",
        { method: "POST", body: "x" },
        { fetch: doFetch, lookup, redirectedGetProtocols: ["http:", "https:"] }
      ).catch((error) => expect(error.reason).toBe("unsupported-protocol"));
      return calls.map((call) => call.url);
    };
    expect(await callsAfter(302)).toEqual(["https://192.0.2.1/", "http://192.0.2.2/"]);
    expect(await callsAfter(307)).toEqual(["https://192.0.2.1/"]);
  });

  it("stops waiting for DNS when the signal aborts", async () => {
    const { calls, doFetch } = recordCalls(() => redirectTo("https://silent.example.test/"));
    const silent: LookupFn = (host) =>
      host === "silent.example.test" ? new Promise(() => {}) : lookup(host);
    await expect(
      fetchUntrustedUrl(
        "https://start.example.test/",
        { signal: AbortSignal.timeout(50) },
        { fetch: doFetch, lookup: silent }
      )
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(calls).toHaveLength(1);
  });

  it("gives up after five redirects", async () => {
    const { calls, doFetch } = recordCalls(() => redirectTo("/loop"));
    await expect(
      fetchUntrustedUrl("https://start.example.test/", {}, { fetch: doFetch, lookup })
    ).rejects.toThrow("Too many redirects");
    expect(calls).toHaveLength(6);
  });

  it("returns the redirect itself when asked to", async () => {
    const { calls, doFetch } = recordCalls(() => redirectTo("https://internal.example.test/"));
    const response = await fetchUntrustedUrl(
      "https://start.example.test/",
      { redirect: "manual" },
      { fetch: doFetch, lookup }
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://internal.example.test/");
    expect(calls).toHaveLength(1);
  });
});
