import { invokeDesktopCommand } from "@/lib/desktop";

/**
 * What a click on a notification opens. The service worker posts the same
 * fields to the page for the notifications a browser shows.
 */
export type NotificationTarget = {
  url: string;
  messageId: string | null;
  accountId: string | null;
};

/** The shell raises this DOM event on the mail page when a notification is clicked. */
const NOTIFICATION_OPEN_EVENT = "noctua:notification-open";

/**
 * Shows a system notification through the desktop shell. Resolves to whether
 * the shell took it.
 */
export async function showDesktopNotification(
  title: string,
  body: string,
  target: NotificationTarget
): Promise<boolean> {
  try {
    await invokeDesktopCommand("show_notification", { title, body, target });
    return true;
  } catch (error) {
    console.warn("[noctua] show_notification failed:", error);
    return false;
  }
}

/**
 * Calls `handler` with the target of every notification of this page that the
 * user clicks. The shell has brought the window forward by then. Returns the
 * function that stops listening.
 */
export function onDesktopNotificationOpen(
  handler: (target: NotificationTarget) => void
): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<NotificationTarget>).detail);
  window.addEventListener(NOTIFICATION_OPEN_EVENT, listener);
  return () => window.removeEventListener(NOTIFICATION_OPEN_EVENT, listener);
}
