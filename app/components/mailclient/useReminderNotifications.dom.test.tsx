// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";
import {
  type UseReminderNotificationsParams,
  useReminderNotifications
} from "./useReminderNotifications";

type ShellWindow = { __TAURI_INTERNALS__?: { invoke: (...call: unknown[]) => Promise<unknown> } };
type NotificationWindow = { Notification?: unknown };

const shellWindow = window as unknown as ShellWindow;
const notificationWindow = window as unknown as NotificationWindow;
const originalNotification = notificationWindow.Notification;
const originalConsoleInfo = console.info;

afterEach(() => {
  cleanup();
  delete shellWindow.__TAURI_INTERNALS__;
  if (originalNotification === undefined) delete notificationWindow.Notification;
  else notificationWindow.Notification = originalNotification;
  console.info = originalConsoleInfo;
});

// Created once: the hook refreshes whenever one of these changes identity.
const hookParams: UseReminderNotificationsParams = {
  activeAccountId: "",
  accounts: [],
  clientId: null,
  buildVersionLabel: "",
  apiFetch: async () => new Response("{}", { headers: { "Content-Type": "application/json" } })
};

function renderNotifications() {
  // The hook logs each notification it shows.
  console.info = () => {};
  return renderHook(() => useReminderNotifications(hookParams));
}

/** Records the web notifications a page creates, permission already given. */
function allowWebNotifications() {
  const shown: { title: string; options: NotificationOptions }[] = [];
  class WebNotification {
    static permission = "granted";
    onclick: (() => void) | null = null;
    constructor(title: string, options: NotificationOptions) {
      shown.push({ title, options });
    }
  }
  notificationWindow.Notification = WebNotification;
  return shown;
}

describe("showNotification", () => {
  it("shows through the shell in the desktop app, with what a click opens", async () => {
    const shellCalls: unknown[][] = [];
    shellWindow.__TAURI_INTERNALS__ = {
      invoke: async (...call) => {
        shellCalls.push(call);
        return null;
      }
    };
    // The shell's webview has the web API too; it must stay unused.
    const webNotifications = allowWebNotifications();
    const { result } = renderNotifications();

    const sent = await result.current.showNotification("New mail", "Quarterly report", "mail-1", {
      messageId: "<m1@example.com>",
      accountId: "acc-1"
    });

    expect(sent).toBe(true);
    expect(shellCalls).toEqual([
      [
        "show_notification",
        {
          title: "New mail",
          body: "Quarterly report",
          target: {
            url: "/?accountId=acc-1&messageId=%3Cm1%40example.com%3E",
            messageId: "<m1@example.com>",
            accountId: "acc-1"
          }
        }
      ]
    ]);
    expect(webNotifications).toEqual([]);
  });

  it("shows a web notification with the same target in a browser", async () => {
    const webNotifications = allowWebNotifications();
    const { result } = renderNotifications();

    const sent = await result.current.showNotification("3 new mails", "Inbox", "mail-batch", {
      url: "/"
    });

    expect(sent).toBe(true);
    expect(webNotifications.map(({ title, options }) => ({ title, data: options.data }))).toEqual([
      { title: "3 new mails", data: { url: "/", messageId: null, accountId: null } }
    ]);
  });
});
