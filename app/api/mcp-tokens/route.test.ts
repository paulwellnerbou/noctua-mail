import { randomUUID } from "crypto";
import { describe, expect, test } from "bun:test";
import type { Account } from "@/lib/data";
import { sealSession, type SessionData } from "@/lib/auth";
import { dbModulePromise } from "@/lib/testDbHarness";

const { addUserAccountLink, insertMcpToken, listMcpTokens, upsertAccount } = await dbModulePromise;

const { GET } = await import("./route");
const { DELETE } = await import("./[tokenId]/route");

type ListBody = {
  ok?: boolean;
  tokens?: Array<{ id: string; accountId: string; accountEmail: string; label: string }>;
};

function uniqueId(prefix: string) {
  return `${prefix}-${randomUUID()}`;
}

async function createAccount(ownerUserId: string) {
  const id = uniqueId("acc-user-mcp");
  const email = `${id}@example.test`;
  const account: Account = {
    id,
    name: "MCP Test Account",
    email,
    avatar: "",
    ownerUserId,
    imap: { host: "imap.example.test", port: 993, secure: true, user: email, password: "secret" },
    smtp: { host: "smtp.example.test", port: 465, secure: true, user: email, password: "secret" }
  };
  await upsertAccount(account);
  return account;
}

async function createToken(
  account: Account,
  createdByUserId: string,
  overrides: { label?: string; createdAt?: number; expiresAt?: number | null } = {}
) {
  const id = randomUUID();
  return insertMcpToken({
    id,
    accountId: account.id,
    createdByUserId,
    label: overrides.label ?? `token-${id}`,
    tokenHash: `hash-${id}`,
    tokenSuffix: id.slice(-8),
    createdAt: overrides.createdAt ?? Date.now(),
    expiresAt: overrides.expiresAt ?? null
  });
}

function sessionCookie(userId: string, accountId: string) {
  const session: SessionData = {
    userId,
    accountId,
    role: "user",
    exp: Math.floor(Date.now() / 1000) + 60 * 60
  };
  return `noctua_session=${encodeURIComponent(sealSession(session))}`;
}

function listTokens(cookie?: string) {
  return GET(
    new Request("http://localhost/api/mcp-tokens", {
      headers: cookie ? { cookie } : {}
    })
  );
}

function deleteToken(tokenId: string, cookie?: string) {
  return DELETE(
    new Request(`http://localhost/api/mcp-tokens/${tokenId}`, {
      method: "DELETE",
      headers: cookie ? { cookie } : {}
    }),
    { params: Promise.resolve({ tokenId }) }
  );
}

describe("user MCP token routes", () => {
  test("lists the user's valid tokens across all their accounts, labeled with each account", async () => {
    const userId = uniqueId("user");
    const otherUserId = uniqueId("other-user");
    const activeAccount = await createAccount(userId);
    const secondAccount = await createAccount(userId);
    const foreignAccount = await createAccount(otherUserId);
    const base = Date.now() - 10_000;

    const onActive = await createToken(activeAccount, userId, { createdAt: base });
    const onSecond = await createToken(secondAccount, userId, {
      createdAt: base + 1,
      expiresAt: Date.now() + 60 * 60 * 1000
    });
    await createToken(secondAccount, userId, { createdAt: base + 2, expiresAt: Date.now() - 1000 });
    await createToken(foreignAccount, otherUserId, { createdAt: base + 3 });

    const response = await listTokens(sessionCookie(userId, activeAccount.id));

    expect(response.status).toBe(200);
    const body = (await response.json()) as ListBody;
    expect(body.ok).toBe(true);
    expect(body.tokens?.map((token) => [token.id, token.accountEmail])).toEqual([
      [onSecond.id, secondAccount.email],
      [onActive.id, activeAccount.email]
    ]);
  });

  test("lists tokens other users created on accounts the user owns or is linked to", async () => {
    const userId = uniqueId("user");
    const otherUserId = uniqueId("other-user");
    const ownedAccount = await createAccount(userId);
    const linkedAccount = await createAccount(otherUserId);
    await addUserAccountLink(userId, linkedAccount.id);
    const base = Date.now() - 10_000;

    const onOwned = await createToken(ownedAccount, otherUserId, { createdAt: base });
    const onLinked = await createToken(linkedAccount, otherUserId, { createdAt: base + 1 });

    const body = (await (await listTokens(sessionCookie(userId, ownedAccount.id))).json()) as ListBody;

    expect(body.tokens?.map((token) => [token.id, token.accountEmail])).toEqual([
      [onLinked.id, linkedAccount.email],
      [onOwned.id, ownedAccount.email]
    ]);
  });

  test("keeps listing the user's own token after losing access to its account", async () => {
    const userId = uniqueId("user");
    const otherUserId = uniqueId("other-user");
    const activeAccount = await createAccount(userId);
    const formerAccount = await createAccount(otherUserId);
    const token = await createToken(formerAccount, userId);

    const body = (await (await listTokens(sessionCookie(userId, activeAccount.id))).json()) as ListBody;

    expect(body.tokens?.map((item) => [item.id, item.accountEmail])).toEqual([
      [token.id, formerAccount.email]
    ]);
    expect((await deleteToken(token.id, sessionCookie(userId, activeAccount.id))).status).toBe(200);
    expect(await listMcpTokens(formerAccount.id)).toEqual([]);
  });

  test("lists and deletes the user's own token while they can access no account at all", async () => {
    const userId = uniqueId("user");
    const otherUserId = uniqueId("other-user");
    const formerAccount = await createAccount(otherUserId);
    const token = await createToken(formerAccount, userId);
    const cookie = sessionCookie(userId, formerAccount.id);

    const body = (await (await listTokens(cookie)).json()) as ListBody;

    expect(body.tokens?.map((item) => item.id)).toEqual([token.id]);
    expect((await deleteToken(token.id, cookie)).status).toBe(200);
    expect(await listMcpTokens(formerAccount.id)).toEqual([]);
  });

  test("deletes the user's token on an account other than the active one", async () => {
    const userId = uniqueId("user");
    const activeAccount = await createAccount(userId);
    const secondAccount = await createAccount(userId);
    const token = await createToken(secondAccount, userId);

    const response = await deleteToken(token.id, sessionCookie(userId, activeAccount.id));

    expect(response.status).toBe(200);
    expect(await listMcpTokens(secondAccount.id)).toEqual([]);
  });

  test("lets an account owner delete a token another user created on it", async () => {
    const ownerId = uniqueId("user");
    const otherUserId = uniqueId("other-user");
    const account = await createAccount(ownerId);
    const token = await createToken(account, otherUserId);

    const response = await deleteToken(token.id, sessionCookie(ownerId, account.id));

    expect(response.status).toBe(200);
    expect(await listMcpTokens(account.id)).toEqual([]);
  });

  test("does not delete a token of another user on an account the user cannot access", async () => {
    const ownerId = uniqueId("user");
    const strangerId = uniqueId("stranger");
    const account = await createAccount(ownerId);
    const strangerAccount = await createAccount(strangerId);
    const token = await createToken(account, ownerId);

    const response = await deleteToken(token.id, sessionCookie(strangerId, strangerAccount.id));

    expect(response.status).toBe(404);
    expect((await listMcpTokens(account.id)).map((item) => item.id)).toEqual([token.id]);
  });

  test("requires a session", async () => {
    expect((await listTokens()).status).toBe(401);
    expect((await deleteToken(randomUUID())).status).toBe(401);
  });
});
