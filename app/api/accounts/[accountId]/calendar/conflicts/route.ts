import { NextResponse } from "next/server";
import {
  getAccountIdFromParams,
  requireOwnedAccountContext,
  type AccountRouteParams
} from "@/app/api/_helpers/accountContext";
import { listUnresolvedCalendarEventConflicts } from "@/lib/db";
import { buildCalendarEventSnapshot } from "@/lib/calendarEventSnapshot";
import { diffCalendarEventSnapshots } from "@/lib/calendarEventDiff";
import { resolveAccountCalendarTimeZone } from "@/lib/accountSettings";

/**
 * List unresolved CalDAV write-back conflicts. Each entry carries two diffs
 * against the common base snapshot — what the user changed locally and what
 * changed on the server — so the resolution UI can render both sides with the
 * same field-level visualization used for incoming invite updates.
 */
export async function GET(request: Request, { params }: AccountRouteParams) {
  const accountId = await getAccountIdFromParams(params);
  const accountContext = await requireOwnedAccountContext(request, accountId, {
    missingAccountMessage: "Missing accountId"
  });
  if (accountContext instanceof NextResponse) return accountContext;

  try {
    const conflicts = await listUnresolvedCalendarEventConflicts(accountContext.accountId);
    const parseOptions = {
      defaultTimeZone: resolveAccountCalendarTimeZone(accountContext.account.settings)
    };
    const items = conflicts.map((c) => {
      try {
        const base = c.baseIcs
          ? buildCalendarEventSnapshot(c.baseIcs, c.eventUid, parseOptions)
          : null;
        const local = buildCalendarEventSnapshot(c.localIcs, c.eventUid, parseOptions);
        const remote = buildCalendarEventSnapshot(c.remoteIcs, c.eventUid, parseOptions);
        return {
          eventId: c.eventId,
          eventUid: c.eventUid,
          summary: c.summary ?? null,
          timeZone: c.timeZone ?? null,
          allDay: c.allDay,
          localChangedAtMs: c.localChangedAtMs ?? null,
          remoteChangedAtMs: c.remoteChangedAtMs ?? null,
          // Require a common base — without it the diff would be an "initial"
          // snapshot that the UI renders as "no changes", masking a real
          // conflict. Null instead surfaces "Couldn't compute…".
          localDiff: base && local ? diffCalendarEventSnapshots(base, local) : null,
          remoteDiff: base && remote ? diffCalendarEventSnapshots(base, remote) : null
        };
      } catch {
        return {
          eventId: c.eventId,
          eventUid: c.eventUid,
          summary: c.summary ?? null,
          timeZone: c.timeZone ?? null,
          allDay: c.allDay,
          localChangedAtMs: c.localChangedAtMs ?? null,
          remoteChangedAtMs: c.remoteChangedAtMs ?? null,
          localDiff: null,
          remoteDiff: null
        };
      }
    });
    return NextResponse.json({ ok: true, conflicts: items });
  } catch (err) {
    console.error("[calendar/conflicts] GET error:", err);
    return NextResponse.json({ ok: false, message: "Failed to load conflicts" }, { status: 500 });
  }
}
