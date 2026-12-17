type AttachmentWindowTarget = {
  /** The attachment's own path on this server, as `Attachment.url` gives it. */
  url: string;
  fileName: string;
};

const BASE = "http://server.invalid";
const ATTACHMENT_PATH = /^\/api\/accounts\/[^/]+\/messages\/[^/]+\/attachments\/[^/]+$/;

/**
 * The page that shows an attachment in a window of the desktop app. The
 * fragment carries what to show because it stays in the app: a query would
 * put the file's name into the server's access log.
 */
export function buildAttachmentWindowPath(url: string, fileName = ""): string {
  return `/attachment/window#${new URLSearchParams({ url, fileName })}`;
}

/**
 * Reads the fragment `buildAttachmentWindowPath` wrote. Null unless it names an
 * attachment of this server, so that a link cannot frame anything else.
 */
export function readAttachmentWindowTarget(fragment: string): AttachmentWindowTarget | null {
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  const url = params.get("url") ?? "";
  if (!url.startsWith("/")) return null;
  // Parsed first: the browser resolves dot segments and reads `/\host` as
  // another server before it asks for the page.
  const { origin, pathname, search } = new URL(url, BASE);
  if (origin !== BASE || !ATTACHMENT_PATH.test(pathname)) return null;
  return { url: pathname + search, fileName: params.get("fileName") ?? "" };
}
