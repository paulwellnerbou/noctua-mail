// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { CalendarReminder } from "@/lib/data";
import {
  type UseReminderNotificationsParams,
  useReminderNotifications
} from "./useReminderNotifications";
import {
  hasReminderBeenDeliveredOnClient,
  pruneDeliveredReminderMap
} from "./utils/calendarReminders";

type ShellWindow = { __TAURI_INTERNALS__?: { invoke: (...call: unknown[]) => Promise<unknown> } };
type NotificationWindow = { Notification?: unknown };

const shellWindow = window as unknown as ShellWindow;
const notificationWindow = window as unknown as NotificationWindow;
const originalNotification = notificationWindow.Notification;
const originalConsoleInfo = console.info;
const originalConsoleWarn = console.warn;
const originalFetch = globalThis.fetch;

const ACCOUNT_ID = "acc-1";
const CLIENT_ID = "client-1";

afterEach(() => {
  cleanup();
  delete shellWindow.__TAURI_INTERNALS__;
  if (originalNotification === undefined) delete notificationWindow.Notification;
  else notificationWindow.Notification = originalNotification;
  console.info = originalConsoleInfo;
  console.warn = originalConsoleWarn;
  globalThis.fetch = originalFetch;
  pruneDeliveredReminderMap(ACCOUNT_ID, CLIENT_ID, []);
});

// Created once: the hook refreshes whenever one of these changes identity.
const hookParams: UseReminderNotificationsParams = {
  activeAccountId: "",
  accounts: [],
  clientId: null,
  buildVersionLabel: "",
  apiFetch: async () => new Response("{}", { headers: { "Content-Type": "application/json" } })
};

const signedInParams: UseReminderNotificationsParams = {
  ...hookParams,
  activeAccountId: ACCOUNT_ID,
  clientId: CLIENT_ID
};

function renderNotifications(params = hookParams) {
  // The hook logs each notification it shows.
  console.info = () => {};
  return renderHook(() => useReminderNotifications(params));
}

/**
 * Renders the hook for a signed-in account whose server is out of reach, and
 * waits until its first refresh has given up, so the test alone decides which
 * reminders are processed.
 */
async function renderSignedIn() {
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  const rendered = renderNotifications(signedInParams);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return rendered;
}

/** A reminder whose trigger time has passed and whose event is still ahead. */
function dueReminder(): CalendarReminder {
  const now = Date.now();
  const eventStartAtMs = now + 10 * 60 * 1000;
  return {
    id: "reminder-1",
    accountId: ACCOUNT_ID,
    userId: "user-1",
    eventTitle: "Planning",
    eventStartAtMs,
    nextEventStartAtMs: eventStartAtMs,
    leadMinutes: 15,
    leadLabel: "15 minutes before",
    triggerAtMs: now - 5 * 60 * 1000,
    createdAtMs: now,
    updatedAtMs: now
  };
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

describe("processDueCalendarReminders", () => {
  it("shows a due reminder once when two runs find it at the same moment", async () => {
    const shellCalls: unknown[][] = [];
    const answerShell: (() => void)[] = [];
    shellWindow.__TAURI_INTERNALS__ = {
      invoke: (...call) => {
        shellCalls.push(call);
        return new Promise((resolve) => answerShell.push(() => resolve(null)));
      }
    };
    const { result } = await renderSignedIn();
    const reminder = dueReminder();

    // Each run reaches the shell before it first waits.
    const runs = [
      result.current.processDueCalendarReminders([reminder]),
      result.current.processDueCalendarReminders([reminder])
    ];
    answerShell.forEach((answer) => answer());
    await Promise.all(runs);

    expect(shellCalls.map(([command]) => command)).toEqual(["show_notification"]);
    expect(hasReminderBeenDeliveredOnClient(ACCOUNT_ID, CLIENT_ID, reminder)).toBe(true);
  });

  it("tries a reminder again after the shell refused it", async () => {
    console.warn = () => {};
    let refuse = true;
    const shellCalls: unknown[][] = [];
    shellWindow.__TAURI_INTERNALS__ = {
      invoke: async (...call) => {
        shellCalls.push(call);
        if (refuse) throw new Error("show_notification not allowed");
        return null;
      }
    };
    const { result } = await renderSignedIn();
    const reminder = dueReminder();

    await result.current.processDueCalendarReminders([reminder]);
    expect(hasReminderBeenDeliveredOnClient(ACCOUNT_ID, CLIENT_ID, reminder)).toBe(false);

    refuse = false;
    await result.current.processDueCalendarReminders([reminder]);
    expect(shellCalls).toHaveLength(2);
    expect(hasReminderBeenDeliveredOnClient(ACCOUNT_ID, CLIENT_ID, reminder)).toBe(true);
  });
});
