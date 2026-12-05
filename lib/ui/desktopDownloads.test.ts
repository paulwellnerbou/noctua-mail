import { afterEach, describe, expect, it } from "bun:test";
import {
  type DesktopDownload,
  onDesktopDownloadFinished,
  revealDesktopDownload,
  revealDownloadLabel
} from "./desktopDownloads";
import { closeShellPage, openShellPage, raiseShellEvent } from "./testDesktopShellPage";

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function browseWith(userAgent: string) {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent } });
}

afterEach(() => {
  closeShellPage();
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
});

const saved: DesktopDownload = { id: 7, fileName: "report.pdf", success: true };

describe("desktop downloads", () => {
  it("passes on every download that ends until it stops listening", () => {
    const page = openShellPage();
    const ended: DesktopDownload[] = [];
    const stop = onDesktopDownloadFinished((download) => ended.push(download));
    const failed: DesktopDownload = { id: 8, fileName: "notes.txt", success: false };

    raiseShellEvent(page, "noctua:download-finished", saved);
    raiseShellEvent(page, "noctua:download-finished", failed);
    expect(ended).toEqual([saved, failed]);

    stop();
    raiseShellEvent(page, "noctua:download-finished", saved);
    expect(ended).toEqual([saved, failed]);
  });

  it("asks the shell to show a download by its id", async () => {
    const calls: unknown[][] = [];
    openShellPage(async (...call) => {
      calls.push(call);
      return null;
    });

    await revealDesktopDownload(saved.id);
    expect(calls).toEqual([["reveal_download", { id: 7 }]]);
  });

  it("lets the caller know when the shell cannot show a download", async () => {
    openShellPage(async () => {
      throw new Error("The file is no longer where it was saved.");
    });

    await expect(revealDesktopDownload(saved.id)).rejects.toThrow("no longer where it was saved");
  });

  it("names the file manager of the computer", () => {
    browseWith("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)");
    expect(revealDownloadLabel()).toBe("Show in Finder");

    browseWith("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0");
    expect(revealDownloadLabel()).toBe("Show in folder");

    browseWith("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15");
    expect(revealDownloadLabel()).toBe("Show in folder");
  });
});
