import { NextResponse } from "next/server";
import { errorResponse } from "@/app/api/_helpers/response";
import { streamAssistantAnswer } from "@/lib/assistant/chat";
import { AssistantError, createAssistantModel } from "@/lib/assistant/providerClient";
import { isAssistantConfigured } from "@/lib/assistant/settings";
import { requireSessionOr401 } from "@/lib/auth";
import { isValidCalendarTimeZone } from "@/lib/calendarTimezones";
import { getAccountsForUser, getUserAssistantSettings } from "@/lib/serverDb";

export const runtime = "nodejs";

type ChatRequest = { messages?: unknown; accountId?: unknown; timeZone?: unknown };

export async function POST(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;

  const settings = await getUserAssistantSettings(session.userId);
  if (!settings || !isAssistantConfigured(settings)) {
    return errorResponse("Set up the assistant in the settings first.", 409);
  }

  const body = (await request.json().catch(() => null)) as ChatRequest | null;
  if (!body) return errorResponse("Invalid request body.", 400);

  const allowed = (await getAccountsForUser(session.userId))
    .filter((account) => !settings.excludedAccountIds.includes(account.id))
    .map(({ id, name, email }) => ({ id, name, email }));
  const accounts = body.accountId
    ? allowed.filter((account) => account.id === body.accountId)
    : allowed;
  if (accounts.length === 0) {
    return errorResponse("The assistant has no access to this account.", 403);
  }

  const timeZone =
    typeof body.timeZone === "string" && isValidCalendarTimeZone(body.timeZone)
      ? body.timeZone
      : "UTC";
  try {
    return await streamAssistantAnswer({
      model: createAssistantModel(settings, settings.model),
      provider: settings.provider,
      accounts,
      messages: body.messages,
      timeZone,
      abortSignal: request.signal
    });
  } catch (error) {
    if (error instanceof AssistantError) return errorResponse(error.message, error.status);
    throw error;
  }
}
