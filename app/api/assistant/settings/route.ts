import { NextResponse } from "next/server";
import { errorResponse, okResponse } from "@/app/api/_helpers/response";
import { AssistantError } from "@/lib/assistant/providerClient";
import { resolveAssistantSettings, toAssistantSettingsView } from "@/lib/assistant/settings";
import { requireSessionOr401 } from "@/lib/auth";
import {
  deleteUserAssistantSettings,
  getUserAssistantSettings,
  listAccessibleAccountIdsForUser,
  saveUserAssistantSettings
} from "@/lib/serverDb";

export async function GET(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;
  const settings = await getUserAssistantSettings(session.userId);
  return okResponse({ settings: toAssistantSettingsView(settings) });
}

export async function PUT(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;
  const input = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!input) return errorResponse("Invalid request body.", 400);
  try {
    const settings = resolveAssistantSettings(
      input,
      await getUserAssistantSettings(session.userId),
      await listAccessibleAccountIdsForUser(session.userId)
    );
    await saveUserAssistantSettings(session.userId, settings);
    return okResponse({ settings: toAssistantSettingsView(settings) });
  } catch (error) {
    if (error instanceof AssistantError) return errorResponse(error.message, error.status);
    throw error;
  }
}

export async function DELETE(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;
  await deleteUserAssistantSettings(session.userId);
  return okResponse({ settings: toAssistantSettingsView(null) });
}
