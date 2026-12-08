import { afterEach, describe, expect, it } from "bun:test";
import {
  type NotificationTarget,
  onDesktopNotificationOpen,
  showDesktopNotification
} from "./desktopNotifications";
import { closeShellPage, openShellPage, raiseShellEvent } from "./testDesktopShellPage";

afterEach(closeShellPage);

const target: NotificationTarget = {
  url: "/?accountId=acc-1&messageId=%3Cm1%40example.com%3E",
  messageId: "<m1@example.com>",
  accountId: "acc-1"
};

function clickNotification(page: EventTarget, clicked: unknown) {
  raiseShellEvent(page, "noctua:notification-open", clicked);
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
