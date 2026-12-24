import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import {
  deleteMessageByFolderUid,
  getFolders,
  getLatestMessageUid,
  getMailboxState,
  saveMailboxState
} from "@/lib/db";
import { logImapOp } from "@/lib/mail/imapLogger";
import {
  bindImapClientError,
  buildImapFlowOptions,
  connectImapClientWithRetry,
  safeLogoutImapClient
} from "@/lib/mail/imapClientOptions";
import { registerStream } from "@/lib/mail/imapStreamRegistry";
import { normalizeImapFlags } from "@/lib/messageFlags";
import { mailboxPathFromFolderId } from "@/lib/mailboxPaths";
import { findInboxFolder } from "@/lib/specialFolders";
import {
  getAccountIdFromParams,
  requireAccountContext,
  type AccountRouteParams
} from "@/app/api/_helpers/accountContext";

type EnvelopeAddress = { name?: string | null; mailbox?: string | null; host?: string | null };
type Envelope = { subject?: string | null; from?: EnvelopeAddress[] | null; date?: Date | null; messageId?: string | null };

const DEFAULT_MAX_IDLE = 3;
const DEFAULT_BACKGROUND_POLL_INTERVAL = 900_000; // 15 minutes
const KEEPALIVE_INTERVAL_MS = 25_000;
// Neither the request abort signal nor stream cancellation is guaranteed to
// fire for a dropped SSE client on this runtime, so every stream also ends
// itself and asks the client to reconnect. That bounds how long an orphaned
// stream can keep its IMAP sessions and poll timer alive.
const MAX_STREAM_LIFETIME_MS = 60 * 60 * 1000;

// Streams currently open in this process, logged on open/close so a leak shows
// up in the log instead of in latency.
let openStreamCount = 0;

function formatAddress(addresses?: EnvelopeAddress[] | null) {
  if (!addresses || addresses.length === 0) return "";
  const parts = addresses.map((addr) => {
    const email = addr?.mailbox && addr?.host ? `${addr.mailbox}@${addr.host}` : "";
    if (addr?.name && email) return `"${addr.name}" <${email}>`;
    return addr?.name || email || "";
  });
  return parts.filter(Boolean).join(", ");
}

export async function GET(request: Request, { params }: AccountRouteParams) {
  const { searchParams } = new URL(request.url);
  const accountIdParam = await getAccountIdFromParams(params);
  const activeFolderId = searchParams.get("activeFolderId");
  const accountContext = await requireAccountContext(request, accountIdParam, {
    missingAccountMessage: "Missing accountId"
  });
  if (accountContext instanceof NextResponse) return accountContext;
  const { accountId, account, clientId } = accountContext;
  const logContext = { accountId, clientId };

  const maxIdleSessions =
    Number(searchParams.get("maxIdleSessions")) ||
    account?.settings?.sync?.maxIdleSessions ||
    DEFAULT_MAX_IDLE;
  const pollIntervalMs =
    Number(searchParams.get("backgroundPollIntervalMs")) ||
    Number(searchParams.get("pollIntervalMs")) ||
    account?.settings?.sync?.backgroundPollIntervalMs ||
    account?.settings?.sync?.pollIntervalMs ||
    DEFAULT_BACKGROUND_POLL_INTERVAL;

  const folders = await getFolders(accountId);
  const inboxFolder = findInboxFolder(folders, accountId) ?? folders[0];

  const encoder = new TextEncoder();
  const streamId = randomUUID().slice(0, 8);
  let teardown: ((reason: string) => Promise<void>) | null = null;

  let ImapFlow: typeof import("imapflow").ImapFlow;
  try {
    ({ ImapFlow } = await import("imapflow"));
  } catch {
    return NextResponse.json(
      { ok: false, message: "IMAP library is missing. Run `bun install`." },
      { status: 500 }
    );
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const openedAt = Date.now();
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const addTimer = (timer: ReturnType<typeof setTimeout>) => {
        if (closed) {
          clearInterval(timer);
          return;
        }
        timers.add(timer);
      };
      openStreamCount += 1;
      console.info(
        `[imap-stream] open ${JSON.stringify({
          streamId,
          accountId,
          clientId,
          activeFolderId,
          openStreams: openStreamCount
        })}`
      );

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\n`));
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          // The consumer is gone; nothing else would stop the IMAP sessions
          // and timers serving it.
          void stopAll("enqueue-failed");
        }
      };

      type Session = {
        mailbox: string;
        folderId: string;
        client: import("imapflow").ImapFlow;
        lastUidNext: number;
        lastUsed: number;
        inbox: boolean;
      };

      const sessions = new Map<string, Session>(); // key: folderId
      const removedFolderIds = new Set<string>();
      const unregister = registerStream(accountId, {
        removeFolder: async (folderId: string) => {
          removedFolderIds.add(folderId);
          await closeSession(folderId);
        }
      });

      const stopAll = async (reason: string) => {
        if (closed) return;
        closed = true;
        openStreamCount -= 1;
        for (const timer of timers) clearInterval(timer);
        timers.clear();
        for (const item of sessions.values()) {
          await safeLogoutImapClient(
            item.client,
            { ...logContext, mailbox: item.mailbox },
            "imap.logout"
          );
        }
        sessions.clear();
        try {
          controller.close();
        } catch {
          // already closed
        }
        unregister();
        console.info(
          `[imap-stream] close ${JSON.stringify({
            streamId,
            accountId,
            clientId,
            reason,
            lifetimeMs: Date.now() - openedAt,
            openStreams: openStreamCount
          })}`
        );
      };
      teardown = stopAll;

      request.signal.addEventListener("abort", () => {
        void stopAll("abort");
      });

      const closeSession = async (folderId: string) => {
        const sess = sessions.get(folderId);
        if (!sess) return;
        sessions.delete(folderId);
        await safeLogoutImapClient(
          sess.client,
          { ...logContext, mailbox: sess.mailbox },
          "imap.logout"
        );
      };

      const enforceCapacity = async () => {
        if (sessions.size <= maxIdleSessions) return;
        // pick least recently used that is not inbox and not the current active folder
        let oldest: Session | null = null;
        for (const sess of sessions.values()) {
          if (sess.inbox) continue;
          if (activeFolderId && sess.folderId === activeFolderId) continue;
          if (!oldest || sess.lastUsed < oldest.lastUsed) {
            oldest = sess;
          }
        }
        if (oldest) {
          await closeSession(oldest.folderId);
        }
      };

      const openWatcher = async (folderId: string | undefined | null, markUsed = true) => {
        if (!folderId) return;
        if (removedFolderIds.has(folderId)) return;
        const folder = folders.find((f) => f.id === folderId);
        if (!folder) return;
        if (sessions.has(folder.id)) {
          const existing = sessions.get(folder.id)!;
          if (markUsed) existing.lastUsed = Date.now();
          return;
        }
        const mailbox = mailboxPathFromFolderId(folder.id, accountId);

        const client = await connectImapClientWithRetry({
          account,
          logContext: { ...logContext, mailbox },
          connectOp: "imap.connect",
          createClient: () => {
            const nextClient = new ImapFlow(
              buildImapFlowOptions(account, {
                maxIdleTime: 10 * 60 * 1000,
                qresync: true
              }, { ...logContext, mailbox })
            );
            bindImapClientError(nextClient, { ...logContext, mailbox });
            return nextClient;
          }
        });
        // The newly connected client is not yet tracked in `sessions`. If any
        // post-connect step below throws before we register it, `stopAll()`
        // would leave the connection dangling. Flip this flag immediately
        // after `sessions.set()` and clean up on failure otherwise.
        let sessionRegistered = false;
        try {
        const caps: any =
          (client as any).enabledCapabilities ||
          (client as any).serverCapabilities ||
          (client as any).capabilities ||
          null;
        const hasCap = (cap: string) => {
          if (!caps) return false;
          if (caps instanceof Set) return caps.has(cap) || caps.has(cap.toLowerCase());
          if (Array.isArray(caps)) return caps.includes(cap) || caps.includes(cap.toLowerCase());
          return false;
        };
        const supportsQresync = hasCap("QRESYNC");

        const storedState = await getMailboxState(accountId, folder.id);

        const mailboxOptions: any = { readOnly: true };
        if (supportsQresync) {
          mailboxOptions.qresync = true;
          if (storedState?.uidValidity && storedState?.highestModSeq) {
            mailboxOptions.uidValidity = storedState.uidValidity;
            mailboxOptions.changedSince = BigInt(storedState.highestModSeq);
          }
        }

        const mailboxInfo = await logImapOp(
          "imap.mailboxOpen",
          { ...logContext, mailbox, readOnly: true },
          async () => await client.mailboxOpen(mailbox, mailboxOptions)
        );
        const lastUidNext = mailboxInfo?.uidNext ?? 0;
        // Don't update highestUid based on server's uidNext - keep existing value
        // highestUid should only be updated after successfully storing messages.
        // A missing highestModSeq means that the folder is not fully loaded, and
        // watching it doesn't change that.
        await saveMailboxState({
          accountId,
          folderId: folder.id,
          mailboxPath: mailbox,
          uidValidity: mailboxInfo?.uidValidity ? mailboxInfo.uidValidity.toString() : null,
          highestModSeq: storedState?.highestModSeq
            ? (mailboxInfo as any)?.highestModseq?.toString() ?? storedState.highestModSeq
            : null,
          highestUid: storedState?.highestUid ?? null,
          supportsQresync
        });
        sessions.set(folder.id, {
          mailbox,
          folderId: folder.id,
          client,
          lastUidNext,
          lastUsed: Date.now(),
          inbox: inboxFolder ? folder.id === inboxFolder.id : false
        });
        sessionRegistered = true;
        await enforceCapacity();
        send("folder:update", [
          {
            id: folder.id,
            uidNext: lastUidNext,
            unseen: (mailboxInfo as any)?.unseen ?? 0,
            exists: (mailboxInfo as any)?.exists ?? 0
          }
        ]);

        const fetchNew = async () => {
          const watcher = sessions.get(folder.id);
          if (!watcher) return;
          const previousUidNext = watcher.lastUidNext;
          const status = await logImapOp(
            "imap.status",
            { ...logContext, mailbox },
            async () => await client.status(mailbox, { uidNext: true })
          );
          // status() yields false when the server rejects STATUS for the mailbox.
          const uidNext = (status ? status.uidNext : undefined) ?? previousUidNext;
          if (uidNext <= previousUidNext) return;
          const range = { uid: `${previousUidNext}:${uidNext - 1}` };
          const items = await logImapOp(
            "imap.fetch",
            { ...logContext, mailbox, range: range.uid },
            async () => {
              const list: Array<{
                uid: number;
                subject: string;
                from: string;
                date?: string | null;
                messageId?: string | null;
                folderId: string;
              }> = [];
              for await (const message of client.fetch(range, { uid: true, envelope: true })) {
                const env = message.envelope as Envelope | undefined;
                list.push({
                  uid: message.uid,
                  subject: env?.subject ?? "(no subject)",
                  from: formatAddress(env?.from),
                  date: env?.date ? env.date.toISOString() : null,
                  messageId: env?.messageId ?? null,
                  folderId: folder.id
                });
              }
              return list;
            }
          );
          if (items.length) {
            send("new", { uidNext, messages: items });
          }
          const activeWatcher = sessions.get(folder.id);
          if (activeWatcher) activeWatcher.lastUidNext = uidNext;
          // Only update highestUid if messages were detected
          // The actual sync job will update it based on stored messages
          // Don't blindly trust server's uidNext to prevent gaps
          const currentHighestUid = await getLatestMessageUid(accountId, mailbox);
          await saveMailboxState({
            accountId,
            folderId: folder.id,
            mailboxPath: mailbox,
            uidValidity: (mailboxInfo as any)?.uidValidity
              ? (mailboxInfo as any).uidValidity.toString()
              : null,
            highestModSeq: (status as any)?.highestModseq
              ? (status as any).highestModseq.toString()
              : null,
            highestUid: currentHighestUid ?? (storedState?.highestUid ?? null),
            supportsQresync
          });
        };

        // Event listeners are fire-and-forget; a rejection from fetchNew
        // would otherwise surface as an unhandledRejection.
        client.on("exists", () => {
          fetchNew().catch((error: unknown) => {
            send("error", {
              folderId: folder.id,
              message: error instanceof Error ? error.message : String(error)
            });
          });
        });
        client.on("expunge", (info) => {
          void (async () => {
            const payload: any = { folderId: folder.id };
            if (info?.uid) {
              payload.uid = info.uid;
              try {
                const deleted = await deleteMessageByFolderUid(accountId, folder.id, info.uid);
                payload.reconciled = deleted !== undefined;
              } catch {
                payload.reconciled = false;
              }
            }
            send("message:removed", payload);
          })();
        });
        client.on("flags", (info) => {
          const uid = info?.uid;
          if (!uid) return;
          send("flags:update", {
            folderId: folder.id,
            uid,
            flags: normalizeImapFlags(Array.from(info.flags ?? []))
          });
        });

        const idleLoop = async () => {
          while (!(client as any).closed) {
            try {
              await client.idle();
            } catch (error) {
              send("error", { folderId: folder.id, message: (error as Error).message });
              break;
            }
          }
        };

        void idleLoop();
        } catch (error) {
          if (!sessionRegistered) {
            await safeLogoutImapClient(
              client,
              { ...logContext, mailbox },
              "imap.logout"
            );
          }
          throw error;
        }
      };

      try {
        if (inboxFolder) {
          await openWatcher(inboxFolder.id);
        }
        const uniqueFolders = new Set<string>();
        if (activeFolderId) uniqueFolders.add(activeFolderId);
        for (const fid of uniqueFolders) {
          if (!inboxFolder || fid !== inboxFolder.id) {
            await openWatcher(fid);
          }
        }

        // Polling loop for remaining folders
          const pollFolders = async () => {
            if (closed) return;
            const watchIds = new Set(Array.from(sessions.keys()));
            const toPoll = folders.filter(
              (f) => !watchIds.has(f.id) && !removedFolderIds.has(f.id)
            );
            if (toPoll.length === 0) return;

          // Runs detached on a timer, so any escaping rejection would be
          // unhandled — the connect must stay inside the try.
          let pollClient: import("imapflow").ImapFlow | null = null;
          try {
            const connectedClient = await connectImapClientWithRetry({
              account,
              logContext: { ...logContext, mailbox: "poll" },
              connectOp: "imap.connect",
              createClient: () => {
                const nextClient = new ImapFlow(
                  buildImapFlowOptions(account, {}, { ...logContext, mailbox: "poll" })
                );
                bindImapClientError(nextClient, { ...logContext, mailbox: "poll" });
                return nextClient;
              }
            });
            pollClient = connectedClient;
            const updates: Array<{ id: string; uidNext?: number; unseen?: number; exists?: number }>
              = [];
            for (const folder of toPoll) {
              const mailbox = mailboxPathFromFolderId(folder.id, accountId);
              try {
                const status = await logImapOp(
                  "imap.status",
                  { ...logContext, mailbox },
                  async () =>
                    await connectedClient.status(mailbox, {
                      uidNext: true,
                      messages: true,
                      unseen: true
                    })
                );
                if (!status) continue;
                updates.push({
                  id: folder.id,
                  uidNext: status.uidNext,
                  unseen: status.unseen,
                  exists: status.messages
                });
              } catch {
                // ignore per-folder status errors
              }
            }
            if (updates.length) {
              send("folder:update", updates);
            }
          } catch (error) {
            send("error", { message: (error as Error).message ?? "Poll failed" });
          } finally {
            await safeLogoutImapClient(
              pollClient,
              { ...logContext, mailbox: "poll" },
              "imap.logout"
            );
          }
        };

        addTimer(setInterval(pollFolders, pollIntervalMs));

        // Send SSE comment pings to keep the connection alive in environments
        // (e.g. WKWebView/Tauri) that aggressively time out idle SSE streams.
        // Without this, frequent reconnects cause repeated IMAP TLS handshakes
        // which can fail on servers with CN-only certificates (no SAN fields).
        addTimer(
          setInterval(() => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(":ping\n\n"));
            } catch {
              void stopAll("enqueue-failed");
            }
          }, KEEPALIVE_INTERVAL_MS)
        );

        addTimer(
          setTimeout(() => {
            send("reconnect", { streamId });
            void stopAll("max-lifetime");
          }, MAX_STREAM_LIFETIME_MS)
        );
      } catch (error) {
        send("error", { message: (error as Error).message ?? "Stream failed" });
        await stopAll("start-failed");
      }
    },
    cancel() {
      return teardown?.("cancel");
    }
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive"
    }
  });
}
