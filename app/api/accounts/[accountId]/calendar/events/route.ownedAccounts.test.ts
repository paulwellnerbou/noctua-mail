import { randomUUID } from "crypto";
import { describe, expect, test } from "bun:test";
import type { Account, CalendarEvent } from "@/lib/data";
import { sealSession } from "@/lib/auth";
import { dbModulePromise } from "@/lib/testDbHarness";

const { upsertAccount } = await dbModulePromise;

const events = await import("./route");
const reminders = await import("../../reminders/route");

function buildAccount(ownerUserId: string): Account {
  const server = { port: 993, secure: true, user: "owner@example.test", password: "secret" };
  return {
    id: `acc-owned-calendar-${randomUUID()}`,
    name: "Owned Calendar Test",
    email: "owner@example.test",
    avatar: "",
    ownerUserId,
    imap: { ...server, host: "imap.example.test" },
    smtp: { ...server, host: "smtp.example.test" }
  };
}

async function setup() {
  const userId = `user-${randomUUID()}`;
  const active = buildAccount(userId);
  const other = buildAccount(userId);
  const foreign = buildAccount(`user-${randomUUID()}`);
  for (const account of [active, other, foreign]) await upsertAccount(account);
  const session = sealSession({
    userId,
    accountId: active.id,
    role: "user",
    exp: Math.floor(Date.now() / 1000) + 60 * 60
  });
  return { other, foreign, cookie: `noctua_session=${encodeURIComponent(session)}` };
}

const START = Date.UTC(2026, 0, 10, 9);

function call(
  handler: typeof events.GET,
  accountId: string,
  cookie: string,
  body?: Partial<CalendarEvent>
) {
  return handler(
    new Request(`http://localhost/?startMs=${START - 1}&endMs=${START + 1}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", cookie },
      body: body ? JSON.stringify(body) : undefined
    }),
    { params: Promise.resolve({ accountId }) }
  );
}

describe("calendar of an account that is not the active one", () => {
  test("can be read and written by its owner", async () => {
    const { other, cookie } = await setup();
    const created = await call(events.POST, other.id, cookie, {
      summary: "Synthetic event",
      startAtMs: START
    });
    expect(created.status).toBe(200);

    const listed = await call(events.GET, other.id, cookie);
    const { items } = (await listed.json()) as { items: CalendarEvent[] };
    expect(items.map((item) => [item.accountId, item.summary])).toEqual([
      [other.id, "Synthetic event"]
    ]);
    expect((await call(reminders.GET, other.id, cookie)).status).toBe(200);
  });

  test("is refused to other users", async () => {
    const { foreign, cookie } = await setup();
    const body = { summary: "Synthetic event", startAtMs: START };
    expect((await call(events.GET, foreign.id, cookie)).status).toBe(403);
    expect((await call(events.POST, foreign.id, cookie, body)).status).toBe(403);
    expect((await call(reminders.GET, foreign.id, cookie)).status).toBe(403);
  });
});
