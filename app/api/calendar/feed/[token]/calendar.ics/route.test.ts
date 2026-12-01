import { randomUUID } from "crypto";
import { describe, expect, test } from "bun:test";
import type { Account, CalendarEvent } from "@/lib/data";
import { hashOpaqueToken, sealSession, type SessionData } from "@/lib/auth";
import { buildCalendarFeedPath } from "@/lib/accountApiPaths";
import { dbModulePromise } from "@/lib/testDbHarness";

const {
  deleteAccountControlPlane,
  getCalendarFeedTokenByHash,
  insertCalendarFeedToken,
  softDeleteCalendarEvent,
  upsertAccount,
  upsertCalendarEvent
} = await dbModulePromise;

const { GET } = await import("./route");
const tokensRoute = await import("@/app/api/accounts/[accountId]/calendar/feed-tokens/route");
const tokenRoute = await import(
  "@/app/api/accounts/[accountId]/calendar/feed-tokens/[tokenId]/route"
);

const HOUR_MS = 60 * 60 * 1000;

function buildAccount(accountId: string): Account {
  return {
    id: accountId,
    name: "Feed Test",
    email: "owner@example.test",
    avatar: "",
    imap: {
      host: "imap.example.test",
      port: 993,
      secure: true,
      user: "owner@example.test",
      password: "secret"
    },
    smtp: {
      host: "smtp.example.test",
      port: 465,
      secure: true,
      user: "owner@example.test",
      password: "secret"
    }
  };
}

function buildEvent(accountId: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  const start = Date.UTC(2026, 6, 10, 7, 0, 0);
  return {
    id: `cal-${randomUUID()}`,
    accountId,
    eventUid: `${randomUUID()}@example.test`,
    summary: "Planning",
    startAtMs: start,
    endAtMs: start + HOUR_MS,
    allDay: false,
    sourceType: "local",
    createdAtMs: start,
    updatedAtMs: start,
    ...overrides
  };
}

function cookieFor(accountId: string) {
  const session: SessionData = {
    userId: "user-calendar-feed-tests",
    accountId,
    role: "user",
    exp: Math.floor(Date.now() / 1000) + 60 * 60
  };
  return `noctua_session=${encodeURIComponent(sealSession(session))}`;
}

function accountParams(accountId: string, tokenId?: string) {
  return { params: Promise.resolve({ accountId, ...(tokenId ? { tokenId } : {}) }) };
}

async function seedAccount() {
  const accountId = `acc-calendar-feed-${randomUUID()}`;
  await upsertAccount(buildAccount(accountId));
  return accountId;
}

async function createFeedLink(accountId: string, label = "My phone") {
  const response = await tokensRoute.POST(
    new Request(`http://localhost/api/accounts/${accountId}/calendar/feed-tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieFor(accountId) },
      body: JSON.stringify({ label })
    }),
    accountParams(accountId)
  );
  const body = (await response.json()) as {
    ok: boolean;
    secret?: string;
    token?: { id: string; label: string; tokenSuffix: string; expiresAt: number | null };
    message?: string;
  };
  return { response, body };
}

function fetchFeed(token: string, headers: Record<string, string> = {}) {
  return GET(new Request(`http://localhost${buildCalendarFeedPath(token)}`, { headers }), {
    params: Promise.resolve({ token })
  });
}

describe("calendar feed links", () => {
  test("creating a link needs a session for the account", async () => {
    const accountId = await seedAccount();
    const response = await tokensRoute.POST(
      new Request(`http://localhost/api/accounts/${accountId}/calendar/feed-tokens`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "No session" })
      }),
      accountParams(accountId)
    );
    expect(response.status).toBe(401);
  });

  test("creating a link needs a label", async () => {
    const accountId = await seedAccount();
    const { response, body } = await createFeedLink(accountId, "   ");
    expect(response.status).toBe(400);
    expect(body.message).toBe("Missing label");
  });

  test("stores only a hash and returns the secret once", async () => {
    const accountId = await seedAccount();
    const { response, body } = await createFeedLink(accountId);
    expect(response.status).toBe(201);
    expect(body.secret).toStartWith("cal_");
    expect(body.token).toMatchObject({ label: "My phone", expiresAt: null });
    expect(body.secret!.endsWith(body.token!.tokenSuffix)).toBe(true);

    const stored = await getCalendarFeedTokenByHash(hashOpaqueToken(body.secret!));
    expect(stored?.id).toBe(body.token!.id);

    const listResponse = await tokensRoute.GET(
      new Request(`http://localhost/api/accounts/${accountId}/calendar/feed-tokens`, {
        headers: { cookie: cookieFor(accountId) }
      }),
      accountParams(accountId)
    );
    const listText = await listResponse.text();
    expect(JSON.parse(listText).tokens.map((token: { id: string }) => token.id)).toEqual([
      body.token!.id
    ]);
    expect(listText).not.toContain(body.secret!);
    expect(listText).not.toContain("tokenHash");
  });

  test("a deleted link stops serving the feed", async () => {
    const accountId = await seedAccount();
    const { body } = await createFeedLink(accountId);
    expect((await fetchFeed(body.secret!)).status).toBe(200);

    const deleteResponse = await tokenRoute.DELETE(
      new Request(
        `http://localhost/api/accounts/${accountId}/calendar/feed-tokens/${body.token!.id}`,
        { method: "DELETE", headers: { cookie: cookieFor(accountId) } }
      ),
      accountParams(accountId, body.token!.id)
    );
    expect(deleteResponse.status).toBe(200);
    expect((await fetchFeed(body.secret!)).status).toBe(404);
  });

  test("a link cannot be deleted through another account", async () => {
    const accountId = await seedAccount();
    const otherAccountId = await seedAccount();
    const { body } = await createFeedLink(accountId);

    const deleteResponse = await tokenRoute.DELETE(
      new Request(
        `http://localhost/api/accounts/${otherAccountId}/calendar/feed-tokens/${body.token!.id}`,
        { method: "DELETE", headers: { cookie: cookieFor(otherAccountId) } }
      ),
      accountParams(otherAccountId, body.token!.id)
    );
    expect(deleteResponse.status).toBe(404);
    expect((await fetchFeed(body.secret!)).status).toBe(200);
  });

  test("deleting the account removes its links", async () => {
    const accountId = await seedAccount();
    const { body } = await createFeedLink(accountId);
    await deleteAccountControlPlane(accountId);
    expect(await getCalendarFeedTokenByHash(hashOpaqueToken(body.secret!))).toBeNull();
    expect((await fetchFeed(body.secret!)).status).toBe(404);
  });
});

describe("GET /api/calendar/feed/[token]/calendar.ics", () => {
  test("answers 404 for a token it does not know", async () => {
    for (const token of ["", "cal_unknown", "mcp_looks-like-another-token", "plain"]) {
      const response = await fetchFeed(token);
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type") ?? "").not.toContain("text/calendar");
    }
  });

  test("answers 404 for an expired token", async () => {
    const accountId = await seedAccount();
    const rawToken = `cal_${randomUUID()}`;
    await insertCalendarFeedToken({
      id: randomUUID(),
      accountId,
      createdByUserId: "user-calendar-feed-tests",
      label: "Expired",
      tokenHash: hashOpaqueToken(rawToken),
      tokenSuffix: rawToken.slice(-8),
      createdAt: Date.now() - 2 * HOUR_MS,
      expiresAt: Date.now() - HOUR_MS
    });
    expect((await fetchFeed(rawToken)).status).toBe(404);
  });

  test("serves the account's live events as a calendar", async () => {
    const accountId = await seedAccount();
    const otherAccountId = await seedAccount();
    const kept = buildEvent(accountId, { summary: "Kept event", location: "Room 4" });
    const past = buildEvent(accountId, {
      summary: "Long ago",
      startAtMs: Date.UTC(2019, 0, 5, 9, 0, 0),
      endAtMs: Date.UTC(2019, 0, 5, 10, 0, 0)
    });
    const removed = buildEvent(accountId, { summary: "Removed event" });
    const foreign = buildEvent(otherAccountId, { summary: "Someone else's event" });
    for (const event of [kept, past, removed]) await upsertCalendarEvent(accountId, event);
    await upsertCalendarEvent(otherAccountId, foreign);
    await softDeleteCalendarEvent(accountId, removed.id);

    const { body } = await createFeedLink(accountId);
    const response = await fetchFeed(body.secret!);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-cache");

    const ics = await response.text();
    expect(ics).toStartWith("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("X-WR-CALNAME:Feed Test");
    expect(ics).toContain(`UID:${kept.eventUid}`);
    expect(ics).toContain("SUMMARY:Kept event");
    expect(ics).toContain("LOCATION:Room 4");
    expect(ics).toContain(`UID:${past.eventUid}`);
    expect(ics).not.toContain(removed.eventUid);
    expect(ics).not.toContain(foreign.eventUid);
  });

  test("answers 304 while the calendar is unchanged and a new ETag once it changes", async () => {
    const accountId = await seedAccount();
    const event = buildEvent(accountId);
    await upsertCalendarEvent(accountId, event);
    const { body } = await createFeedLink(accountId);

    const first = await fetchFeed(body.secret!);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const unchanged = await fetchFeed(body.secret!, { "if-none-match": etag! });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
    // As a compressing proxy and a client holding several copies send it.
    for (const validator of [`W/${etag}`, `"stale", W/${etag}`, "*"]) {
      expect((await fetchFeed(body.secret!, { "if-none-match": validator })).status).toBe(304);
    }
    expect((await fetchFeed(body.secret!, { "if-none-match": '"stale"' })).status).toBe(200);

    await upsertCalendarEvent(accountId, {
      ...event,
      summary: "Renamed",
      updatedAtMs: event.updatedAtMs + HOUR_MS
    });
    const changed = await fetchFeed(body.secret!, { "if-none-match": etag! });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
    expect(await changed.text()).toContain("SUMMARY:Renamed");
  });

  test("records when a link was last used", async () => {
    const accountId = await seedAccount();
    const { body } = await createFeedLink(accountId);
    await fetchFeed(body.secret!);

    let lastUsedAt: number | null = null;
    for (let attempt = 0; attempt < 20 && lastUsedAt == null; attempt += 1) {
      lastUsedAt = (await getCalendarFeedTokenByHash(hashOpaqueToken(body.secret!)))?.lastUsedAt ?? null;
      if (lastUsedAt == null) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(lastUsedAt).not.toBeNull();
  });
});
