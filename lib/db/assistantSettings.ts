import type { AssistantProvider } from "../assistant/providers";
import { withDbWriteRetry } from "../dbWriteRetry";
import { decodeSecret, encodeSecret } from "../secret";
import { getDb } from "./connection";
import { parseStringArray } from "./messages/_shared";

export type UserAssistantSettings = {
  provider: AssistantProvider;
  model: string;
  baseUrl: string;
  apiKey: string;
  excludedAccountIds: string[];
};

export async function getUserAssistantSettings(
  userId: string
): Promise<UserAssistantSettings | null> {
  const db = await getDb();
  const row = db
    .prepare(`SELECT * FROM user_assistant_settings WHERE userId = ?`)
    .get(userId) as any;
  if (!row) return null;
  return {
    provider: row.provider as AssistantProvider,
    model: String(row.model),
    baseUrl: String(row.baseUrl ?? ""),
    apiKey: decodeSecret(row.apiKey),
    excludedAccountIds: parseStringArray(row.excludedAccountIds) ?? []
  };
}

export async function saveUserAssistantSettings(userId: string, settings: UserAssistantSettings) {
  return withDbWriteRetry("saveUserAssistantSettings", async () => {
    const db = await getDb();
    db.prepare(
      `INSERT OR REPLACE INTO user_assistant_settings
         (userId, provider, model, baseUrl, apiKey, excludedAccountIds, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      settings.provider,
      settings.model,
      settings.baseUrl || null,
      encodeSecret(settings.apiKey) || null,
      JSON.stringify(settings.excludedAccountIds),
      Date.now()
    );
  });
}

export async function deleteUserAssistantSettings(userId: string) {
  return withDbWriteRetry("deleteUserAssistantSettings", async () => {
    const db = await getDb();
    db.prepare(`DELETE FROM user_assistant_settings WHERE userId = ?`).run(userId);
  });
}
