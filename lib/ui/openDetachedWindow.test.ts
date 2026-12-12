import { afterEach, describe, expect, it } from "bun:test";
import { closeDetachedWindow } from "./openDetachedWindow";
import { closeShellPage, openShellPage } from "./testDesktopShellPage";

afterEach(closeShellPage);

describe("closing a detached window", () => {
  it("asks the desktop shell, whose webview cannot close it", () => {
    const commands: string[] = [];
    let closedByPage = 0;
    const page = openShellPage(async (command) => {
      commands.push(command);
      return null;
    });
    Object.assign(page, { close: () => (closedByPage += 1) });

    closeDetachedWindow();

    expect(commands).toEqual(["close_detached_window"]);
    expect(closedByPage).toBe(0);
  });

  it("closes the window itself in a browser", () => {
    let closedByPage = 0;
    const page = openShellPage();
    Reflect.deleteProperty(page, "__TAURI_INTERNALS__");
    Object.assign(page, { close: () => (closedByPage += 1) });

    closeDetachedWindow();

    expect(closedByPage).toBe(1);
  });
});
