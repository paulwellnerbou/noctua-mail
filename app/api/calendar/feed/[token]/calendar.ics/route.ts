import { createHash } from "crypto";
import { resolveCalendarFeedAccount } from "@/lib/auth";
import { buildCalendarFeedIcs } from "@/lib/calendarFeed";
import { listCalendarEvents } from "@/lib/serverDb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = {
  params: Promise<{ token?: string }>;
};

// The response is personal and the URL is its only credential: caches may
// keep it for one client only and have to revalidate each time.
const FEED_HEADERS = {
  "Cache-Control": "private, no-cache",
  "X-Robots-Tag": "noindex"
};

// A proxy that compresses the response weakens the validator to W/"…", and
// a client may list several.
function matchesEtag(ifNoneMatch: string | null, etag: string) {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(",")
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === "*" || candidate.replace(/^W\//, "") === etag);
}

export async function GET(request: Request, { params }: Params) {
  const { token } = await params;
  const feed = await resolveCalendarFeedAccount(token);
  if (!feed) {
    // Same answer for a malformed, unknown, expired or revoked token.
    return new Response("Not found", { status: 404, headers: FEED_HEADERS });
  }

  const events = await listCalendarEvents(feed.account.id, 0, Number.MAX_SAFE_INTEGER);
  const body = buildCalendarFeedIcs({
    calendarName: feed.account.name?.trim() || feed.account.email,
    events
  });

  const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
  if (matchesEtag(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...FEED_HEADERS, ETag: etag } });
  }
  return new Response(body, {
    headers: {
      ...FEED_HEADERS,
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="calendar.ics"',
      ETag: etag
    }
  });
}
