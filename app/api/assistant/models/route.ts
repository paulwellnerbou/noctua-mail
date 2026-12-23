import { NextResponse } from "next/server";
import { errorResponse, okResponse } from "@/app/api/_helpers/response";
import { AssistantError, listAssistantModels } from "@/lib/assistant/providerClient";
import { resolveAssistantConnection } from "@/lib/assistant/settings";
import { requireSessionOr401 } from "@/lib/auth";
import { getUserAssistantSettings } from "@/lib/serverDb";

/** Tests a key by listing its models. POST, because an unsaved key is in the body. */
export async function POST(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;
  const input = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!input) return errorResponse("Invalid request body.", 400);
  try {
    const connection = resolveAssistantConnection(
      input,
      await getUserAssistantSettings(session.userId)
    );
    return okResponse({ models: await listAssistantModels(connection) });
  } catch (error) {
    if (error instanceof AssistantError) return errorResponse(error.message, error.status);
    throw error;
  }
}
