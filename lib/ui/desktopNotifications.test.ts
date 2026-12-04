import { afterEach, describe, expect, it } from "bun:test";
import {
  type NotificationTarget,
  onDesktopNotificationOpen,
  showDesktopNotification
} from "./desktopNotifications";

const globals = globalThis as Record<string, unknown>;
const originalWindow = globals.window;

afterEach(() => {
  if (originalWindow === undefined) delete globals.window;
  else globals.window = originalWindow;
});

const target: NotificationTarget = {
  url: "/?accountId=acc-1&messageId=%3Cm1%40example.com%3E",
  messageId: "<m1@example.com>",
  accountId: "acc-1"
};

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Stands in for a mail page inside the desktop shell. */
function openShellPage(invoke: Invoke = async () => null) {
  const page = Object.assign(new EventTarget(), { __TAURI_INTERNALS__: { invoke } });
  globals.window = page;
  return page;
}

/**
 * Runs what the shell runs in the page when a notification is clicked
 * (`notification_open_script` in `src-tauri/src/main.rs`).
 */
function clickNotification(page: EventTarget, clicked: unknown) {
  const script = `window.dispatchEvent(new CustomEvent("noctua:notification-open", { detail: ${JSON.stringify(clicked)} }));`;
  new Function("window", script)(page);
}

describe("desktop notifications", () => {
  it("hands a notification and its target to the shell", async () => {
    const calls: unknown[][] = [];
    openShellPage(async (...call) => {
      calls.push(call);
      return null;
    });

    expect(await showDesktopNotification("New mail", "Quarterly report", target)).toBe(true);
    expect(calls).toEqual([
      ["show_notification", { title: "New mail", body: "Quarterly report", target }]
    ]);
  });

  it("reports a notification the shell refused as not shown", async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      openShellPage(async () => {
        throw new Error("show_notification not allowed");
      });
      expect(await showDesktopNotification("New mail", "Quarterly report", target)).toBe(false);
    } finally {
      console.warn = warn;
    }
  });

  it("passes on the target of a clicked notification until it stops listening", () => {
    const page = openShellPage();
    const opened: NotificationTarget[] = [];
    const stop = onDesktopNotificationOpen((clicked) => opened.push(clicked));

    clickNotification(page, target);
    expect(opened).toEqual([target]);

    stop();
    clickNotification(page, target);
    expect(opened).toEqual([target]);
  });
});
