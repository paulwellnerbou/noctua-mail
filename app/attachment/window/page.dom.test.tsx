// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { buildAttachmentWindowPath } from "@/lib/ui/attachmentWindow";
import AttachmentWindowPage from "./page";

const page = window as unknown as Record<string, unknown> & { happyDOM: { setURL(url: string): void } };
const ATTACHMENT = "/api/accounts/a/messages/m/attachments/att-1";

function openWindow(path: string, invoke: (command: string) => Promise<unknown>) {
  page.happyDOM.setURL(`https://mail.example.com${path}`);
  page.__TAURI_INTERNALS__ = { invoke };
  return render(<AttachmentWindowPage />);
}

afterEach(() => {
  cleanup();
  delete page.__TAURI_INTERNALS__;
  page.happyDOM.setURL("about:blank");
});

describe("attachment window", () => {
  it("offers to save the file and to open what the shell can open", async () => {
    const view = openWindow(buildAttachmentWindowPath(ATTACHMENT, "report.pdf"), async (command) =>
      command === "can_open_file" ? true : null
    );

    await waitFor(() => view.getByRole("button", { name: "Open in default app" }));
    const download = view.getByRole("link", { name: "Download" });
    expect(download.getAttribute("href")).toBe(`${ATTACHMENT}?download=1`);
    expect(download.getAttribute("download")).toBe("report.pdf");
    expect(view.container.querySelector("iframe")?.getAttribute("src")).toBe(`${ATTACHMENT}?preview=1`);
  });

  it("offers only the download in a shell that cannot open files", async () => {
    const asked: string[] = [];
    const view = openWindow(buildAttachmentWindowPath(ATTACHMENT, "report.pdf"), async (command) => {
      asked.push(command);
      throw new Error(`${command} not found`);
    });

    await waitFor(() => expect(asked).toContain("can_open_file"));
    expect(view.getByRole("link", { name: "Download" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Open in default app" })).toBeNull();
  });

  it("shows nothing but a message for an address without an attachment", () => {
    const view = openWindow("/attachment/window#url=https%3A%2F%2Fother.example.com%2F", async () => null);

    expect(view.getByText("This link leads to no attachment.")).toBeTruthy();
    expect(view.container.querySelector("iframe")).toBeNull();
  });
});
