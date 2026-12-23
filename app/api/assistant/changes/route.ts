import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/app/api/_helpers/response";
import { getAssistantAccounts } from "@/lib/assistant/accounts";
import { applyMailChanges } from "@/lib/assistant/applyChanges";
import { MAIL_CHANGE_ACTIONS } from "@/lib/assistant/changes";
import { requireSessionOr401 } from "@/lib/auth";
import { getUserAssistantSettings } from "@/lib/serverDb";

export const runtime = "nodejs";

const bodySchema = z.object({
  changes: z
    .array(
      z.object({
        accountId: z.string().min(1),
        mailId: z.string().min(1),
        action: z.enum(MAIL_CHANGE_ACTIONS),
        target: z.string().optional()
      })
    )
    .min(1)
    .max(500)
});

/** Makes changes the user approved in the assistant, in any of their accounts. */
export async function POST(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;

  const settings = await getUserAssistantSettings(session.userId);
  if (!settings) return errorResponse("Set up the assistant in the settings first.", 409);

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return errorResponse("Invalid request body.", 400);

  return NextResponse.json({
    ok: true,
    ...(await applyMailChanges({
      accounts: await getAssistantAccounts(session.userId, settings),
      changes: body.data.changes,
      clientId: request.headers.get("x-noctua-client") ?? undefined
    }))
  });
}
