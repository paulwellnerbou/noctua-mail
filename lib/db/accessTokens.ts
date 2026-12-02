import type { AccessTokenMetadata, AccountLabeledAccessTokenMetadata } from "../data";
import { withDbWriteRetry } from "../dbWriteRetry";
import { getDb } from "./connection";
import { mapAccessTokenRow, type StoredAccessTokenRow } from "./rowParsers";

export type StoredAccessTokenRecord = AccessTokenMetadata & {
  tokenHash: string;
};

export type StoredMcpTokenRecord = StoredAccessTokenRecord;

// One table per kind of token, so a token is only ever looked up for its own purpose.
type AccessTokenTable = "mcp_tokens" | "calendar_feed_tokens";

type InsertAccessTokenParams = {
  id: string;
  accountId: string;
  createdByUserId: string;
  label: string;
  tokenHash: string;
  tokenSuffix: string;
  createdAt: number;
  expiresAt: number | null;
};

async function listAccessTokens(table: AccessTokenTable, accountId: string) {
  const db = await getDb();
  const rows = db
    .prepare(
      `SELECT id, accountId, createdByUserId, label, tokenSuffix, createdAt, expiresAt, lastUsedAt
       FROM ${table}
       WHERE accountId = ?
       ORDER BY createdAt DESC, id ASC`
    )
    .all(accountId) as StoredAccessTokenRow[];
  return rows.map(mapAccessTokenRow);
}

// A user manages the tokens they created, wherever they live, plus every token on an
// account they can access, whoever created it.
function userTokenScope(userId: string, accessibleAccountIds: string[]) {
  return {
    clause: `(t.createdByUserId = ? OR t.accountId IN (${accessibleAccountIds.map(() => "?").join(", ")}))`,
    params: [userId, ...accessibleAccountIds]
  };
}

async function listActiveAccessTokensForUser(
  table: AccessTokenTable,
  userId: string,
  accessibleAccountIds: string[],
  now: number
): Promise<AccountLabeledAccessTokenMetadata[]> {
  const db = await getDb();
  const scope = userTokenScope(userId, accessibleAccountIds);
  const rows = db
    .prepare(
      `SELECT t.id, t.accountId, t.createdByUserId, t.label, t.tokenSuffix, t.createdAt, t.expiresAt,
              t.lastUsedAt, a.email AS accountEmail
       FROM ${table} t
       JOIN accounts a ON a.id = t.accountId
       WHERE ${scope.clause} AND (t.expiresAt IS NULL OR t.expiresAt >= ?)
       ORDER BY t.createdAt DESC, t.id ASC`
    )
    .all(...scope.params, now) as Array<StoredAccessTokenRow & { accountEmail?: string | null }>;
  return rows.map((row) => ({
    ...mapAccessTokenRow(row),
    accountEmail: String(row.accountEmail ?? "")
  }));
}

async function getAccessTokenByHash(
  table: AccessTokenTable,
  tokenHash: string
): Promise<StoredAccessTokenRecord | null> {
  const db = await getDb();
  const row = db
    .prepare(
      `SELECT id, accountId, createdByUserId, label, tokenHash, tokenSuffix, createdAt, expiresAt, lastUsedAt
       FROM ${table}
       WHERE tokenHash = ?
       LIMIT 1`
    )
    .get(tokenHash) as StoredAccessTokenRow | undefined;
  if (!row) return null;
  return {
    ...mapAccessTokenRow(row),
    tokenHash: String(row.tokenHash ?? "")
  };
}

async function insertAccessToken(
  table: AccessTokenTable,
  operation: string,
  params: InsertAccessTokenParams
) {
  return withDbWriteRetry(operation, async () => {
    const db = await getDb();
    db.prepare(
      `INSERT INTO ${table}
       (id, accountId, createdByUserId, label, tokenHash, tokenSuffix, createdAt, expiresAt, lastUsedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ).run(
      params.id,
      params.accountId,
      params.createdByUserId,
      params.label,
      params.tokenHash,
      params.tokenSuffix,
      params.createdAt,
      params.expiresAt
    );
    return {
      id: params.id,
      accountId: params.accountId,
      createdByUserId: params.createdByUserId,
      label: params.label,
      tokenSuffix: params.tokenSuffix,
      createdAt: params.createdAt,
      expiresAt: params.expiresAt,
      lastUsedAt: null
    } satisfies AccessTokenMetadata;
  });
}

async function deleteAccessToken(
  table: AccessTokenTable,
  operation: string,
  accountId: string,
  tokenId: string
) {
  return withDbWriteRetry(operation, async () => {
    const db = await getDb();
    const result = db
      .prepare(`DELETE FROM ${table} WHERE accountId = ? AND id = ?`)
      .run(accountId, tokenId) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  });
}

async function deleteAccessTokenForUser(
  table: AccessTokenTable,
  operation: string,
  userId: string,
  accessibleAccountIds: string[],
  tokenId: string
) {
  return withDbWriteRetry(operation, async () => {
    const db = await getDb();
    const scope = userTokenScope(userId, accessibleAccountIds);
    const result = db
      .prepare(`DELETE FROM ${table} AS t WHERE t.id = ? AND ${scope.clause}`)
      .run(tokenId, ...scope.params) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  });
}

async function touchAccessTokenLastUsed(
  table: AccessTokenTable,
  operation: string,
  tokenId: string,
  lastUsedAt: number
) {
  return withDbWriteRetry(operation, async () => {
    const db = await getDb();
    db.prepare(`UPDATE ${table} SET lastUsedAt = ? WHERE id = ?`).run(lastUsedAt, tokenId);
  });
}

export async function listMcpTokens(accountId: string) {
  return listAccessTokens("mcp_tokens", accountId);
}

export async function listActiveMcpTokensForUser(
  userId: string,
  accessibleAccountIds: string[],
  now = Date.now()
) {
  return listActiveAccessTokensForUser("mcp_tokens", userId, accessibleAccountIds, now);
}

export async function getMcpTokenByHash(tokenHash: string): Promise<StoredMcpTokenRecord | null> {
  return getAccessTokenByHash("mcp_tokens", tokenHash);
}

export async function insertMcpToken(params: InsertAccessTokenParams) {
  return insertAccessToken("mcp_tokens", "insertMcpToken", params);
}

export async function deleteMcpToken(accountId: string, tokenId: string) {
  return deleteAccessToken("mcp_tokens", "deleteMcpToken", accountId, tokenId);
}

export async function deleteMcpTokenForUser(
  userId: string,
  accessibleAccountIds: string[],
  tokenId: string
) {
  return deleteAccessTokenForUser(
    "mcp_tokens",
    "deleteMcpTokenForUser",
    userId,
    accessibleAccountIds,
    tokenId
  );
}

export async function touchMcpTokenLastUsed(tokenId: string, lastUsedAt = Date.now()) {
  return touchAccessTokenLastUsed("mcp_tokens", "touchMcpTokenLastUsed", tokenId, lastUsedAt);
}

export async function listCalendarFeedTokens(accountId: string) {
  return listAccessTokens("calendar_feed_tokens", accountId);
}

export async function getCalendarFeedTokenByHash(tokenHash: string) {
  return getAccessTokenByHash("calendar_feed_tokens", tokenHash);
}

export async function insertCalendarFeedToken(params: InsertAccessTokenParams) {
  return insertAccessToken("calendar_feed_tokens", "insertCalendarFeedToken", params);
}

export async function deleteCalendarFeedToken(accountId: string, tokenId: string) {
  return deleteAccessToken("calendar_feed_tokens", "deleteCalendarFeedToken", accountId, tokenId);
}

export async function touchCalendarFeedTokenLastUsed(tokenId: string, lastUsedAt = Date.now()) {
  return touchAccessTokenLastUsed(
    "calendar_feed_tokens",
    "touchCalendarFeedTokenLastUsed",
    tokenId,
    lastUsedAt
  );
}
