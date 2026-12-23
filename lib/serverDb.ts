type ServerDbModule = typeof import("./db");
type ResolveThreadingMessage = Parameters<ServerDbModule["resolveThreadingForAccountMessages"]>[1][number];

const SERVER_DB_SPECIFIER = "./db.ts?server-runtime";

function loadServerDb(): Promise<ServerDbModule> {
  return import(SERVER_DB_SPECIFIER);
}

export async function getAccountById(...args: Parameters<ServerDbModule["getAccountById"]>) {
  const db = await loadServerDb();
  return db.getAccountById(...args);
}

export async function getAccounts(...args: Parameters<ServerDbModule["getAccounts"]>) {
  const db = await loadServerDb();
  return db.getAccounts(...args);
}

export async function getAccountsForUser(
  ...args: Parameters<ServerDbModule["getAccountsForUser"]>
) {
  const db = await loadServerDb();
  return db.getAccountsForUser(...args);
}

export async function listAccessibleAccountIdsForUser(
  ...args: Parameters<ServerDbModule["listAccessibleAccountIdsForUser"]>
) {
  const db = await loadServerDb();
  return db.listAccessibleAccountIdsForUser(...args);
}

export async function getFolders(...args: Parameters<ServerDbModule["getFolders"]>) {
  const db = await loadServerDb();
  return db.getFolders(...args);
}

export async function deleteMessageById(...args: Parameters<ServerDbModule["deleteMessageById"]>) {
  const db = await loadServerDb();
  return db.deleteMessageById(...args);
}

export async function getMcpTokenByHash(...args: Parameters<ServerDbModule["getMcpTokenByHash"]>) {
  const db = await loadServerDb();
  return db.getMcpTokenByHash(...args);
}

export async function recordDraftTombstone(
  ...args: Parameters<ServerDbModule["recordDraftTombstone"]>
) {
  const db = await loadServerDb();
  return db.recordDraftTombstone(...args);
}

export async function getMessageById(...args: Parameters<ServerDbModule["getMessageById"]>) {
  const db = await loadServerDb();
  return db.getMessageById(...args);
}

export async function insertMcpToken(...args: Parameters<ServerDbModule["insertMcpToken"]>) {
  const db = await loadServerDb();
  return db.insertMcpToken(...args);
}

export async function listActiveMcpTokensForUser(
  ...args: Parameters<ServerDbModule["listActiveMcpTokensForUser"]>
) {
  const db = await loadServerDb();
  return db.listActiveMcpTokensForUser(...args);
}

export async function resolveThreadingForAccountMessages<T extends ResolveThreadingMessage>(
  accountId: string,
  messages: readonly T[]
) {
  const db = await loadServerDb();
  return db.resolveThreadingForAccountMessages(accountId, messages);
}

export async function listMessages(...args: Parameters<ServerDbModule["listMessages"]>) {
  const db = await loadServerDb();
  return db.listMessages(...args);
}

export async function listRelatedMessages(
  ...args: Parameters<ServerDbModule["listRelatedMessages"]>
) {
  const db = await loadServerDb();
  return db.listRelatedMessages(...args);
}

export async function listThreadMessages(
  ...args: Parameters<ServerDbModule["listThreadMessages"]>
) {
  const db = await loadServerDb();
  return db.listThreadMessages(...args);
}

export async function deleteMcpTokenForUser(
  ...args: Parameters<ServerDbModule["deleteMcpTokenForUser"]>
) {
  const db = await loadServerDb();
  return db.deleteMcpTokenForUser(...args);
}

export async function touchMcpTokenLastUsed(
  ...args: Parameters<ServerDbModule["touchMcpTokenLastUsed"]>
) {
  const db = await loadServerDb();
  return db.touchMcpTokenLastUsed(...args);
}

export async function updateMessageFlags(
  ...args: Parameters<ServerDbModule["updateMessageFlags"]>
) {
  const db = await loadServerDb();
  return db.updateMessageFlags(...args);
}

export async function bulkUpdateMessageFlags(
  ...args: Parameters<ServerDbModule["bulkUpdateMessageFlags"]>
) {
  const db = await loadServerDb();
  return db.bulkUpdateMessageFlags(...args);
}

export async function recomputeThreadsForAccount(
  ...args: Parameters<ServerDbModule["recomputeThreadsForAccount"]>
) {
  const db = await loadServerDb();
  return db.recomputeThreadsForAccount(...args);
}

export async function upsertMessages(...args: Parameters<ServerDbModule["upsertMessages"]>) {
  const db = await loadServerDb();
  return db.upsertMessages(...args);
}

export async function getAttachmentIds(
  ...args: Parameters<ServerDbModule["getAttachmentIds"]>
) {
  const db = await loadServerDb();
  return db.getAttachmentIds(...args);
}

export async function listCalendarFeedTokens(
  ...args: Parameters<ServerDbModule["listCalendarFeedTokens"]>
) {
  const db = await loadServerDb();
  return db.listCalendarFeedTokens(...args);
}

export async function getCalendarFeedTokenByHash(
  ...args: Parameters<ServerDbModule["getCalendarFeedTokenByHash"]>
) {
  const db = await loadServerDb();
  return db.getCalendarFeedTokenByHash(...args);
}

export async function insertCalendarFeedToken(
  ...args: Parameters<ServerDbModule["insertCalendarFeedToken"]>
) {
  const db = await loadServerDb();
  return db.insertCalendarFeedToken(...args);
}

export async function deleteCalendarFeedToken(
  ...args: Parameters<ServerDbModule["deleteCalendarFeedToken"]>
) {
  const db = await loadServerDb();
  return db.deleteCalendarFeedToken(...args);
}

export async function touchCalendarFeedTokenLastUsed(
  ...args: Parameters<ServerDbModule["touchCalendarFeedTokenLastUsed"]>
) {
  const db = await loadServerDb();
  return db.touchCalendarFeedTokenLastUsed(...args);
}

export async function listCalendarEvents(
  ...args: Parameters<ServerDbModule["listCalendarEvents"]>
) {
  const db = await loadServerDb();
  return db.listCalendarEvents(...args);
}

export async function getCalendarEventById(
  ...args: Parameters<ServerDbModule["getCalendarEventById"]>
) {
  const db = await loadServerDb();
  return db.getCalendarEventById(...args);
}

export async function getCalendarEventByUid(
  ...args: Parameters<ServerDbModule["getCalendarEventByUid"]>
) {
  const db = await loadServerDb();
  return db.getCalendarEventByUid(...args);
}

export async function upsertCalendarEvent(
  ...args: Parameters<ServerDbModule["upsertCalendarEvent"]>
) {
  const db = await loadServerDb();
  return db.upsertCalendarEvent(...args);
}

export async function listCalendarReminders(
  ...args: Parameters<ServerDbModule["listCalendarReminders"]>
) {
  const db = await loadServerDb();
  return db.listCalendarReminders(...args);
}

export async function upsertCalendarReminder(
  ...args: Parameters<ServerDbModule["upsertCalendarReminder"]>
) {
  const db = await loadServerDb();
  return db.upsertCalendarReminder(...args);
}

export async function deleteCalendarReminderById(
  ...args: Parameters<ServerDbModule["deleteCalendarReminderById"]>
) {
  const db = await loadServerDb();
  return db.deleteCalendarReminderById(...args);
}

export async function rescheduleCalendarRemindersByEventUid(
  ...args: Parameters<ServerDbModule["rescheduleCalendarRemindersByEventUid"]>
) {
  const db = await loadServerDb();
  return db.rescheduleCalendarRemindersByEventUid(...args);
}

export async function getUserAssistantSettings(
  ...args: Parameters<ServerDbModule["getUserAssistantSettings"]>
) {
  const db = await loadServerDb();
  return db.getUserAssistantSettings(...args);
}

export async function saveUserAssistantSettings(
  ...args: Parameters<ServerDbModule["saveUserAssistantSettings"]>
) {
  const db = await loadServerDb();
  return db.saveUserAssistantSettings(...args);
}

export async function deleteUserAssistantSettings(
  ...args: Parameters<ServerDbModule["deleteUserAssistantSettings"]>
) {
  const db = await loadServerDb();
  return db.deleteUserAssistantSettings(...args);
}
