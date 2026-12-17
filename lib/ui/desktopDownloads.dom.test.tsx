// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createFetchStub } from "@/lib/testFetchStub";
import {
  canOpenInDefaultApp,
  type DesktopDownload,
  fetchDownloadsForDesktopShell,
  onDesktopDownloadFinished,
  openInDefaultApp
} from "./desktopDownloads";
import type { ShellInvoke } from "./testDesktopShellPage";

const page = window as unknown as Record<string, unknown> & { happyDOM: { setURL(url: string): void } };
const originalFetch = globalThis.fetch;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let revoked: string[] = [];
const originalClick = HTMLAnchorElement.prototype.click;

const ATTACHMENT = "https://mail.example.com/api/attachments/att-1?download=1";

let stop = () => {};
let fetched: string[] = [];
let saved: Array<{ name: string; text: string }> = [];
let ended: DesktopDownload[] = [];

/** Makes the page one of the mail server, and inside the desktop shell if asked to. */
function openPage(inShell: boolean, invoke: ShellInvoke = async () => null) {
  page.happyDOM.setURL("https://mail.example.com/");
  if (inShell) page.__TAURI_INTERNALS__ = { invoke };
  const stopFetching = fetchDownloadsForDesktopShell();
  const stopListening = onDesktopDownloadFinished((download) => ended.push(download));
  stop = () => {
    stopFetching();
    stopListening();
  };
}

/** Lets the server answer every request with `answer`. */
function serve(answer: () => Response | Promise<Response>) {
  globalThis.fetch = createFetchStub(async (input) => {
    fetched.push(String(input));
    return answer();
  });
}

/** Puts `html` into the page and clicks its link. True when the page took the click. */
function clickLink(html: string): boolean {
  document.body.innerHTML = html;
  const link = document.querySelector("a");
  if (!link) throw new Error("the page has no link");
  // A click the page lets through ends here, before happy-dom follows the link.
  let leftAlone = false;
  const onUnhandledClick = (event: Event) => {
    leftAlone = !event.defaultPrevented;
    event.preventDefault();
  };
  window.addEventListener("click", onUnhandledClick);
  link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  window.removeEventListener("click", onUnhandledClick);
  return !leftAlone;
}

/** Waits until the fetch a click started has been dealt with. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  fetched = [];
  saved = [];
  ended = [];
  const files = new Map<string, Blob>();
  URL.createObjectURL = (file: Blob) => {
    const url = `blob:https://mail.example.com/${files.size + 1}`;
    files.set(url, file);
    return url;
  };
  revoked = [];
  URL.revokeObjectURL = (url: string) => void revoked.push(url);
  // What the webview does with a clicked link to a file of the page: save it.
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
    const { download: name } = this;
    void files.get(this.href)?.text().then((text) => saved.push({ name, text }));
  };
});

afterEach(() => {
  stop();
  stop = () => {};
  delete page.__TAURI_INTERNALS__;
  page.happyDOM.setURL("about:blank");
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  HTMLAnchorElement.prototype.click = originalClick;
  document.body.innerHTML = "";
});

describe("download links in the desktop shell", () => {
  it("fetches the file of a clicked download link and has it saved under the link's name", async () => {
    openPage(true);
    serve(() => new Response("the report"));

    const taken = clickLink(`<a href="${ATTACHMENT}" download="report.pdf"><svg></svg></a>`);
    await settle();

    expect(taken).toBe(true);
    expect(fetched).toEqual([ATTACHMENT]);
    expect(saved).toEqual([{ name: "report.pdf", text: "the report" }]);
    expect(ended).toEqual([]);
  });

  it("reports a download the server refuses as failed and saves nothing", async () => {
    openPage(true);
    serve(() => Response.json({ ok: false, message: "Attachment not found" }, { status: 404 }));

    clickLink(`<a href="${ATTACHMENT}" download="report.pdf">Download</a>`);
    await settle();

    expect(saved).toEqual([]);
    expect(ended).toEqual([{ success: false, fileName: "report.pdf" }]);
  });

  it("reports a download that breaks off as failed", async () => {
    openPage(true);
    serve(() => Promise.reject(new TypeError("Load failed")));

    clickLink(`<a href="${ATTACHMENT}" download="report.pdf">Download</a>`);
    await settle();

    expect(saved).toEqual([]);
    expect(ended).toEqual([{ success: false, fileName: "report.pdf" }]);
  });

  it("takes the name from the server when the link gives none", async () => {
    openPage(true);
    serve(
      () =>
        new Response("the report", {
          headers: {
            "Content-Disposition": `attachment; filename="Bericht.pdf"; filename*=UTF-8''${encodeURIComponent("Bericht für März.pdf")}`
          }
        })
    );
    clickLink(`<a href="${ATTACHMENT}" download>Download</a>`);
    await settle();

    serve(() => new Response("the notes", { headers: { "Content-Disposition": 'attachment; filename="notes.txt"' } }));
    clickLink(`<a href="${ATTACHMENT}" download>Download</a>`);
    await settle();

    expect(saved).toEqual([
      { name: "Bericht für März.pdf", text: "the report" },
      { name: "notes.txt", text: "the notes" }
    ]);
  });

  it("leaves other links alone", async () => {
    openPage(true);
    serve(() => new Response("never asked for"));

    const plain = clickLink(`<a href="https://mail.example.com/calendar">Calendar</a>`);
    const elsewhere = clickLink(`<a href="https://files.example.net/report.pdf" download>Elsewhere</a>`);
    const ownFile = clickLink(`<a href="blob:https://mail.example.com/1" download="export.json">Export</a>`);
    await settle();

    expect([plain, elsewhere, ownFile]).toEqual([false, false, false]);
    expect(fetched).toEqual([]);
  });

  it("starts no download for a click the link's own handler cancelled", async () => {
    openPage(true);
    serve(() => new Response("never asked for"));
    document.body.innerHTML = `<div><a href="${ATTACHMENT}" download="report.pdf">Preview</a></div>`;
    document.querySelector("div")?.addEventListener("click", (event) => event.preventDefault());

    document.querySelector("a")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await settle();

    expect(fetched).toEqual([]);
  });

  it("does nothing in a browser", async () => {
    openPage(false);
    serve(() => new Response("never asked for"));

    const taken = clickLink(`<a href="${ATTACHMENT}" download="report.pdf">Download</a>`);
    await settle();

    expect(taken).toBe(false);
    expect(fetched).toEqual([]);
  });

  it("stops fetching when asked to", async () => {
    openPage(true);
    serve(() => new Response("never asked for"));
    stop();
    stop = () => {};

    const taken = clickLink(`<a href="${ATTACHMENT}" download="report.pdf">Download</a>`);
    await settle();

    expect(taken).toBe(false);
    expect(fetched).toEqual([]);
  });
});

describe("opening a file in its default app", () => {
  const FILE = "https://mail.example.com/api/attachments/att-1";

  it("announces the file to the shell before the webview saves it", async () => {
    const steps: unknown[] = [];
    openPage(true, async (command, args) => {
      steps.push([command, args, saved.length]);
      return null;
    });
    serve(() => new Response("the report"));

    await openInDefaultApp(FILE, "report.pdf");
    await settle();

    expect(steps).toEqual([
      ["open_after_download", { url: "blob:https://mail.example.com/1", fileName: "report.pdf" }, 0]
    ]);
    expect(saved).toEqual([{ name: "report.pdf", text: "the report" }]);
    expect(ended).toEqual([]);
  });

  it("saves nothing when the server or the shell refuses", async () => {
    openPage(true, () => Promise.reject("Files of this kind are not opened from a mail."));
    serve(() => new Response("the report"));
    await openInDefaultApp(FILE, "report.pdf");

    serve(() => new Response("gone", { status: 404 }));
    await openInDefaultApp(FILE, "report.pdf");
    await settle();

    const failed = { success: false, fileName: "report.pdf", toOpen: true } as const;
    expect(ended).toEqual([failed, failed]);
    expect(saved).toEqual([]);
    expect(revoked).toEqual(["blob:https://mail.example.com/1"]);
  });

  it("is offered only where the shell says so", async () => {
    openPage(true, async (_command, args) => args?.fileName === "report.pdf");
    expect(await canOpenInDefaultApp("report.pdf")).toBe(true);
    expect(await canOpenInDefaultApp("page.html")).toBe(false);

    delete page.__TAURI_INTERNALS__;
    expect(await canOpenInDefaultApp("report.pdf")).toBe(false);
  });
});
