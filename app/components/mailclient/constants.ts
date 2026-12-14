/**
 * Constants for MailClient
 */
import type { InAppNoticeType } from "./InAppNoticeStack";

export const NOTICE_TIMEOUTS: Record<InAppNoticeType, number> = {
  info: 7000,
  success: 6500,
  warning: 8000,
  error: 10000
};

export const NOTICE_TIMEOUTS_NO_ACTION: Record<InAppNoticeType, number> = {
  info: 4500,
  success: 3500,
  warning: 5000,
  error: 6500
};

export const THREAD_COLLAPSE_SETTLE_MS = 220;
export const SYNC_STATUS_POLL_INTERVAL_MS = 1200;
export const SYNC_STATUS_RUNNING_POLL_INTERVAL_MS = 450;
export const THREAD_CACHE_LIMIT = 50;
export const MESSAGE_CONTENT_SLOW_MS = 5 * 1000;
// Opening a mail whose content is already there takes less and shows nothing.
export const COMPOSE_OPENING_NOTICE_DELAY_MS = 500;
// Long enough for a large thread on a bad connection; Reload is offered earlier.
export const MESSAGE_CONTENT_TIMEOUT_MS = 60 * 1000;
// The server downloads the whole mail, attachments included, before it answers.
export const MESSAGE_RESYNC_TIMEOUT_MS = 5 * 60 * 1000;
export const CALENDAR_REMINDER_REFRESH_INTERVAL_MS = 60 * 1000;
export const BUILD_VERSION_POLL_INTERVAL_MS = 60 * 1000;
export const INBOX_POLL_DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
// Floor for polls nobody is watching (hidden tab, accounts not on screen):
// the server's IMAP connection has idled out by then, so each is a new login.
export const INBOX_POLL_UNATTENDED_MIN_INTERVAL_MS = 2 * 60 * 1000;
export const BACKGROUND_MAIL_CHECK_TICK_MS = 60 * 1000;
export const BACKGROUND_MAIL_SIGN_IN_RETRY_MS = 30 * 60 * 1000;
