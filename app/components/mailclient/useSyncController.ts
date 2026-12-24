"use client";

import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSyncedRef } from "@/lib/ui/latestRef";
import {
  buildAccountApiPath,
  buildAccountFolderConsistencyPath,
  buildAccountImapPollPath,
  buildAccountImapStreamPath,
  buildAccountSyncNewCandidatesPath
} from "@/lib/accountApiPaths";
import type { Folder, Message } from "@/lib/data";
import {
  decideFolderConsistencySync,
  decideStreamReconcileSync,
  type FolderSyncDecision,
  type SyncMode
} from "@/lib/syncPolicy";
import { logSyncPolicyCall } from "@/lib/syncPolicyLogging";
import { findInboxFolder } from "@/lib/specialFolders";
import type { BackgroundMailAccount } from "./backgroundMailCheck";
import { isRecentLocalDraftSave } from "./recentLocalDraftSaves";
import {
  getResolvedRemoteMailboxFingerprint,
  type FolderConsistencyResponse
} from "./syncFingerprint";
import {
  DEFAULT_MAX_NOTIFIED_KEYS,
  planNewMailNotifications,
  type IncomingMailItem
} from "./syncNotificationFilter";
import {
  canRunFolderReconcile,
  shouldSkipDeleteReconcile
} from "./syncReconcileGuards";
import { startRecomputeJob } from "./recomputeJobRunner";
import { useBackgroundMailCheck } from "./useBackgroundMailCheck";
import {
  detectSyncEscalation,
  normalizeSyncJobProgress
} from "./syncJobProgress";
import type {
  FullSyncConfirmState,
  SyncJobProgress,
  SyncJobResult,
  SyncNotificationMessage,
  SyncTriggerOptions
} from "./types";
import {
  FullSyncDebugCancelledError,
  isFullSyncDebugCancelledError,
  isMailServerUnreachableError,
  isNetworkFetchError,
  MailServerUnreachableError,
  type InternalSyncTriggerOptions,
  type NewSyncFolderDecision,
  type SyncJobRequest
} from "./syncJobTypes";
import { applyFlagsToMessage } from "./utils/messageHelpers";
import { prioritizeFolderIds, prioritizeFolders } from "./utils/folderHelpers";
import { withCalendarInviteFlag } from "@/lib/messageFlags";
import {
  INBOX_POLL_DEFAULT_INTERVAL_MS,
  INBOX_POLL_UNATTENDED_MIN_INTERVAL_MS,
  SYNC_STATUS_POLL_INTERVAL_MS,
  SYNC_STATUS_RUNNING_POLL_INTERVAL_MS
} from "./constants";

type ApiFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const MAIL_SERVER_UNREACHABLE_NOTICE = {
  type: "warning" as const,
  title: "Mail server not reachable",
  description: "Skipped checking for new mail — it will be retried automatically.",
  durationMs: 10_000
};
// Retries fire from several places (manual sync, poll timer); during a longer
// outage they would otherwise re-push the same warning on every attempt.
const MAIL_SERVER_UNREACHABLE_NOTICE_THROTTLE_MS = 60_000;

type NewMailNotificationTarget = {
  accountId: string;
  accountEmail?: string;
  /** Set for an account other than the one on screen. */
  otherAccountLabel?: string;
  /**
   * Highest uid the caller has already seen. Replaces the stored per-account
   * mark, which the active account's stream advances with uids of any folder.
   */
  acknowledgedUid?: number;
};

function lastNotifiedUidStorageKey(accountId: string) {
  return `noctua:lastNotifiedUid:${accountId}`;
}

function readStoredLastNotifiedUid(accountId: string): number | null {
  const stored = localStorage.getItem(lastNotifiedUidStorageKey(accountId));
  if (!stored) return null;
  const value = Number(stored);
  return Number.isNaN(value) ? null : value;
}

export type UseSyncControllerParams = {
  activeAccountId: string;
  activeFolderId: string;
  activeVirtualFolderId: string;
  searchScope: "folder" | "all";
  authState: "loading" | "ok" | "unauth";
  inboxMailboxPath: string;
  accountFolders: Folder[];
  currentAccountEmail?: string;
  /** The user's other accounts, checked for new mail in the background. */
  otherAccounts: BackgroundMailAccount[];
  currentAccountSyncSettings?: {
    maxIdleSessions?: number;
    pollIntervalMs?: number;
  };
  apiFetch: ApiFetch;
  readErrorMessage: (res: Response) => Promise<string>;
  reportError: (
    message: string,
    meta?: { requestPath?: string; status?: number }
  ) => void;
  pushNotice: (input: {
    type: "info" | "success" | "warning" | "error";
    icon?: "mail";
    title: string;
    description?: string;
    messageId?: string;
    ids?: string[];
    accountId?: string;
    durationMs?: number;
  }) => void;
  showNotification: (
    title: string,
    body: string,
    tag: string,
    opts?: { messageId?: string | null; accountId?: string | null; url?: string }
  ) => Promise<boolean>;
  refreshMailboxData: () => Promise<boolean>;
  refreshFolders: () => Promise<Folder[] | null>;
  refreshPendingCalendarReminders: () => Promise<void>;
  setFolders: React.Dispatch<React.SetStateAction<Folder[]>>;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  setActiveFolderId: React.Dispatch<React.SetStateAction<string>>;
  isNotificationSuppressedFolder: (folderId: string) => boolean;
  updateMessagesWithCurrentResultPrune: (
    updater: (message: Message) => Message | null,
    options?: { source?: string }
  ) => void;
  confirmFullSyncStart: (state: FullSyncConfirmState) => Promise<boolean>;
  inboxFolder: Folder | null;
  currentKeyRef: React.MutableRefObject<string>;
};

export function useSyncController({
  activeAccountId,
  activeFolderId,
  activeVirtualFolderId,
  searchScope,
  authState,
  inboxMailboxPath,
  accountFolders,
  currentAccountEmail,
  otherAccounts,
  currentAccountSyncSettings,
  apiFetch,
  readErrorMessage,
  reportError,
  pushNotice,
  showNotification,
  refreshMailboxData,
  refreshFolders,
  refreshPendingCalendarReminders,
  setFolders,
  setMessages,
  setActiveFolderId,
  isNotificationSuppressedFolder,
  updateMessagesWithCurrentResultPrune,
  confirmFullSyncStart,
  inboxFolder,
  currentKeyRef
}: UseSyncControllerParams) {
  const [isSyncing, setIsSyncing] = useState(false);
  const [isRecomputingThreads, setIsRecomputingThreads] = useState(false);
  const [isRecomputingCategories, setIsRecomputingCategories] = useState(false);
  const [syncingFolders, setSyncingFolders] = useState<Set<string>>(new Set());
  const [syncCompletionVersion, setSyncCompletionVersion] = useState(0);
  const [syncProgressByJobId, setSyncProgressByJobId] = useState<
    Record<string, SyncJobProgress>
  >({});
  const [mailCheckMode, setMailCheckMode] = useState<"idle" | "polling">("polling");
  const [streamMode, setStreamMode] = useState<"stream" | "polling" | "idle">("polling");

  const streamSourceRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const pollInFlightRef = useRef(false);
  const recomputePollTimerRef = useRef<number | null>(null);
  const recomputePollInFlightRef = useRef(false);
  const recomputeJobIdRef = useRef<string | null>(null);
  const categoryRecomputePollTimerRef = useRef<number | null>(null);
  const categoryRecomputePollInFlightRef = useRef(false);
  const categoryRecomputeJobIdRef = useRef<string | null>(null);
  const autoRepairAttemptedFolderIdsRef = useRef<Set<string>>(new Set());
  const hasCompletedInitialConsistencyCheckRef = useRef(false);
  const lastUidNextByFolderRef = useRef<Record<string, number>>({});
  const lastNotifiedUidRef = useRef<Record<string, number>>({});
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const localDeleteReconcileByFolderRef = useRef<Record<string, number>>({});
  const localDeleteReconcileByUidRef = useRef<Record<string, number>>({});
  const lastDeleteReconcileAtRef = useRef<Record<string, number>>({});
  const lastConsistencyFingerprintByFolderRef = useRef<Record<string, string>>({});

  const activeAccountIdRef = useRef(activeAccountId);
  useSyncedRef(activeAccountIdRef, activeAccountId);
  // The server answers only for the account the session is in. After a switch, a
  // sync goes on there, but this client can neither follow it nor start more.
  const isAccountLeft = () => activeAccountIdRef.current !== activeAccountId;

  const accountSyncRunRef = useRef(0);
  /** Returns how to end the syncing state, which a later run keeps to itself. */
  const beginAccountSync = () => {
    accountSyncRunRef.current += 1;
    const run = accountSyncRunRef.current;
    setIsSyncing(true);
    return () => {
      if (accountSyncRunRef.current === run) setIsSyncing(false);
    };
  };

  // Stable ref to syncAccount (populated after definition)
  const syncAccountRef = useRef<
    (
      folderId?: string,
      mode?: "new" | "repair" | "full",
      options?: SyncTriggerOptions
    ) => Promise<void> | undefined
  >(undefined);

  const syncStateRef = useRef<{ isSyncing: boolean; syncingFolders: Set<string> }>({
    isSyncing: false,
    syncingFolders: new Set()
  });
  const inboxFolderRef = useRef<Folder | null>(inboxFolder);
  const recomputeThreadsRef = useRef<() => Promise<void>>(async () => {});
  const syncFolderWithBackgroundRef = useRef<
    (
      folderId: string,
      allowRefresh?: boolean,
      mode?: SyncMode,
      options?: InternalSyncTriggerOptions
    ) => Promise<SyncJobResult | null>
  >(async () => null);

  useEffect(() => {
    syncStateRef.current = { isSyncing, syncingFolders };
  }, [isSyncing, syncingFolders]);

  useEffect(() => {
    inboxFolderRef.current = inboxFolder ?? null;
  }, [inboxFolder]);

  useEffect(() => {
    if (!activeAccountId) return;
    const stored = readStoredLastNotifiedUid(activeAccountId);
    if (stored != null) {
      lastNotifiedUidRef.current[activeAccountId] = stored;
    }
    hasCompletedInitialConsistencyCheckRef.current = false;
    autoRepairAttemptedFolderIdsRef.current = new Set();
    lastConsistencyFingerprintByFolderRef.current = {};
  }, [activeAccountId]);

  const stopRecomputePoll = useCallback(() => {
    if (recomputePollTimerRef.current) {
      window.clearTimeout(recomputePollTimerRef.current);
      recomputePollTimerRef.current = null;
    }
    recomputePollInFlightRef.current = false;
    recomputeJobIdRef.current = null;
  }, []);

  const stopCategoryRecomputePoll = useCallback(() => {
    if (categoryRecomputePollTimerRef.current) {
      window.clearTimeout(categoryRecomputePollTimerRef.current);
      categoryRecomputePollTimerRef.current = null;
    }
    categoryRecomputePollInFlightRef.current = false;
    categoryRecomputeJobIdRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      stopRecomputePoll();
      stopCategoryRecomputePoll();
    };
  }, [stopRecomputePoll, stopCategoryRecomputePoll]);

  const waitForSyncJob = async (
    accountId: string,
    jobId: string,
    requestedMode?: SyncMode
  ): Promise<SyncJobResult> => {
    const startedAt = Date.now();
    const timeoutMs = 1000 * 60 * 60;
    let loggedEscalation = false;
    const clearProgress = () => {
      setSyncProgressByJobId((prev) => {
        if (!prev[jobId]) return prev;
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
    };
    try {
      while (Date.now() - startedAt < timeoutMs) {
        const statusRes = await apiFetch(
          buildAccountApiPath(accountId, `/sync/status?jobId=${encodeURIComponent(jobId)}`),
          { cache: "no-store" }
        );
        if (!statusRes.ok) {
          throw new Error(await readErrorMessage(statusRes));
        }
        const data = (await statusRes.json()) as {
          ok: boolean;
          job?: {
            status?: "queued" | "running" | "done" | "failed";
            error?: string;
            result?: SyncJobResult;
            // Server blobs may omit `updatedAt`; `normalizeSyncJobProgress`
            // back-fills it with the current clock before consumers see it.
            progress?: Omit<SyncJobProgress, "jobId" | "updatedAt"> & { updatedAt?: number };
          };
        };
        const progress = data.job?.progress;
        if (progress) {
          if (
            detectSyncEscalation({
              requestedMode,
              progressMode: progress.mode,
              alreadyLogged: loggedEscalation
            })
          ) {
            loggedEscalation = true;
            console.warn("[noctua][sync] sync escalated", {
              jobId,
              accountId,
              folderId: progress.folderId ?? null,
              requestedMode,
              escalatedTo: progress.mode
            });
          }
          const nextProgress = normalizeSyncJobProgress({ progress, jobId });
          setSyncProgressByJobId((prev) => ({ ...prev, [jobId]: nextProgress }));
        }
        const status = data.job?.status;
        if (status === "done") {
          return data.job?.result ?? { count: 0 };
        }
        if (status === "failed") {
          throw new Error(data.job?.error || "Sync job failed.");
        }
        await new Promise<void>((resolve) => {
          const delayMs =
            status === "running"
              ? SYNC_STATUS_RUNNING_POLL_INTERVAL_MS
              : SYNC_STATUS_POLL_INTERVAL_MS;
          window.setTimeout(resolve, delayMs);
        });
      }
      throw new Error("Sync timed out.");
    } finally {
      clearProgress();
    }
  };

  const requestFullSyncConfirmation = useCallback(async (payload: SyncJobRequest) => {
    const shouldConfirmFullSync =
      (payload.fullSync || payload.mode === "full") && !payload.skipFullSyncConfirm;
    if (!shouldConfirmFullSync) {
      return;
    }

    const reason =
      payload.fullSyncReason?.trim() ||
      (payload.folderId
        ? "Full folder sync requested without an explicit reason."
        : "Full mailbox sync requested without an explicit reason.");
    const folder = payload.folderId
      ? accountFolders.find((item) => item.id === payload.folderId) ?? null
      : null;
    const scopeLabel = folder
      ? `${folder.name} (${payload.folderId})`
      : payload.folderId
        ? payload.folderId
        : "entire mailbox";
    const logPayload = {
      triggerId: payload.triggerId ?? null,
      accountId: payload.accountId,
      folderId: payload.folderId ?? null,
      mode: payload.mode ?? null,
      fullSync: true,
      reason
    };
    console.warn("[noctua][sync] full sync requested", logPayload);
    const confirmed = await confirmFullSyncStart({
      accountId: payload.accountId,
      folderId: payload.folderId ?? null,
      mode: "full",
      scopeLabel,
      reason
    });
    if (!confirmed) {
      console.warn("[noctua][sync] full sync cancelled", logPayload);
      throw new FullSyncDebugCancelledError(reason);
    }
  }, [accountFolders, confirmFullSyncStart]);

  const runSyncJob = async (payload: SyncJobRequest): Promise<SyncJobResult> => {
    const syncMode = payload.mode ?? (payload.fullSync ? "full" : "recent");
    console.info("[noctua][sync] sync requested", {
      triggerId: payload.triggerId ?? null,
      accountId: payload.accountId,
      folderId: payload.folderId ?? null,
      mode: syncMode,
      fullSync: Boolean(payload.fullSync || syncMode === "full"),
      reason: payload.fullSyncReason?.trim() || null,
      recategorizeFolder: Boolean(payload.recategorizeFolder),
      backfillUidCount: payload.backfillUids?.length ?? 0
    });
    await requestFullSyncConfirmation(payload);

    const {
      accountId,
      fullSyncReason: _fullSyncReason,
      triggerId: _triggerId,
      skipFullSyncConfirm: _skipFullSyncConfirm,
      ...requestBody
    } =
      payload;
    const syncRes = await apiFetch(buildAccountApiPath(accountId, "/sync"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody)
    });
    if (!syncRes.ok) {
      throw new Error(await readErrorMessage(syncRes));
    }
    const data = (await syncRes.json()) as { ok: boolean; jobId?: string };
    if (!data.jobId) {
      throw new Error("Sync job did not return a job id.");
    }
    return waitForSyncJob(accountId, data.jobId, syncMode);
  };

  const lastMailServerUnreachableNoticeAtRef = useRef(0);
  const notifyMailServerUnreachable = useCallback(() => {
    const now = Date.now();
    if (
      now - lastMailServerUnreachableNoticeAtRef.current <
      MAIL_SERVER_UNREACHABLE_NOTICE_THROTTLE_MS
    ) {
      return;
    }
    lastMailServerUnreachableNoticeAtRef.current = now;
    pushNotice(MAIL_SERVER_UNREACHABLE_NOTICE);
  }, [pushNotice]);

  const handleSyncLaunchError = useCallback(
    (error: unknown, fallbackMessage: string) => {
      if (isFullSyncDebugCancelledError(error)) {
        pushNotice({
          type: "warning",
          title: "Full sync cancelled",
          description: error.message,
          durationMs: 10000
        });
        return;
      }
      if (isNetworkFetchError(error)) {
        console.warn("[noctua] Sync launch skipped: mail server unreachable", error);
        notifyMailServerUnreachable();
        return;
      }
      reportError(error instanceof Error ? error.message : fallbackMessage);
    },
    [notifyMailServerUnreachable, pushNotice, reportError]
  );

  const planNewSyncCandidates = async (
    folderIds: string[]
  ): Promise<NewSyncFolderDecision[]> => {
    const response = await apiFetch(buildAccountSyncNewCandidatesPath(activeAccountId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderIds })
    });
    if (!response.ok) {
      const message = await readErrorMessage(response);
      if (response.status === 503) {
        throw new MailServerUnreachableError(message);
      }
      throw new Error(message);
    }
    const data = (await response.json()) as {
      ok?: boolean;
      decisions?: NewSyncFolderDecision[];
      message?: string;
    };
    if (data.ok === false) {
      throw new Error(data.message || "Failed to plan new-message sync.");
    }
    return Array.isArray(data.decisions) ? data.decisions : [];
  };

  const checkFolderConsistency = useCallback(async (
    folderId: string
  ): Promise<FolderConsistencyResponse> => {
    const response = await apiFetch(buildAccountFolderConsistencyPath(activeAccountId, folderId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    if (!response.ok) {
      const message = await readErrorMessage(response);
      if (response.status === 503) {
        throw new MailServerUnreachableError(message);
      }
      throw new Error(message);
    }
    return (await response.json()) as FolderConsistencyResponse;
  }, [activeAccountId, apiFetch, readErrorMessage]);

  // Virtual-folder and account-wide search views list mail from every folder,
  // so new mail anywhere belongs in them — only a folder-scoped view is
  // limited to the folder that was synced.
  const currentViewIncludesFolder = (folderId: string) =>
    searchScope !== "folder" || Boolean(activeVirtualFolderId) || activeFolderId === folderId;
  const currentViewIncludesFolderRef = useRef(currentViewIncludesFolder);
  useSyncedRef(currentViewIncludesFolderRef, currentViewIncludesFolder);

  const syncFolderWithBackground = async (
    folderId: string,
    allowRefresh = true,
    mode: SyncMode = "recent",
    options?: InternalSyncTriggerOptions
  ): Promise<SyncJobResult | null> => {
    if (isAccountLeft()) return null;
    const selectionKey = currentKeyRef.current;
    setSyncingFolders((prev) => new Set(prev).add(folderId));
    try {
      const refreshAfterSync = async () => {
        if (!allowRefresh || currentKeyRef.current !== selectionKey) return;
        setSyncCompletionVersion((v) => v + 1);
        if (currentViewIncludesFolder(folderId)) {
          await refreshMailboxData();
        }
      };
      const syncResult = await runSyncJob({
        accountId: activeAccountId,
        folderId,
        mode,
        recategorizeFolder: Boolean(options?.recategorizeFolder),
        backfillUids: options?.backfillUids,
        fullSyncReason: options?.fullSyncReason,
        triggerId: options?.triggerId,
        skipFullSyncConfirm: options?.skipFullSyncConfirm
      });
      await refreshAfterSync();
      let { nextJobId } = syncResult;
      if (nextJobId) {
        // A refresh takes the list back to its first page, so the parts that
        // load older mail share one.
        try {
          while (nextJobId) {
            const partResult = await waitForSyncJob(activeAccountId, nextJobId, "repair");
            nextJobId = partResult.nextJobId;
          }
        } finally {
          await refreshAfterSync();
        }
      }
      return syncResult;
    } catch (error) {
      if (isAccountLeft()) return null;
      handleSyncLaunchError(error, "Sync failed due to a network error.");
      return null;
    } finally {
      setSyncingFolders((prev) => {
        const next = new Set(prev);
        next.delete(folderId);
        return next;
      });
    }
  };
  useSyncedRef(syncFolderWithBackgroundRef, syncFolderWithBackground);

  const executeFolderSyncDecision = useCallback(
    async (
      decision: FolderSyncDecision,
      options?: InternalSyncTriggerOptions
    ): Promise<SyncJobResult | null> => {
      if (decision.kind !== "folder") {
        return null;
      }
      return syncFolderWithBackgroundRef.current(
        decision.folderId,
        true,
        decision.mode,
        {
          ...options,
          fullSyncReason: options?.fullSyncReason?.trim() || decision.reason
        }
      );
    },
    []
  );

  const detectNewFolders = async (knownFolderIds: Set<string>) => {
    const nextFolders = await refreshFolders();
    const accountList = (nextFolders ?? accountFolders).filter(
      (folder) => folder.accountId === activeAccountId
    );
    const newlyDetected = accountList.filter((folder) => !knownFolderIds.has(folder.id));
    return { accountList, newlyDetected };
  };

  const syncNewlyDetectedFolders = async (
    knownFolderIds: Set<string>,
    options?: InternalSyncTriggerOptions
  ) => {
    const { accountList, newlyDetected } = await detectNewFolders(knownFolderIds);
    if (newlyDetected.length === 0) {
      return accountList;
    }
    for (const folder of newlyDetected) {
      // Intentionally use "recent" even when the parent sync is "full":
      // running a full sync on every newly discovered folder would be very
      // expensive. A recent-window sync covers the common case adequately.
      await syncFolderWithBackground(folder.id, false, "recent", options);
    }
    const refreshed = await refreshFolders();
    return (refreshed ?? accountList).filter((folder) => folder.accountId === activeAccountId);
  };

  const syncAccount = async (
    folderId?: string,
    mode: "new" | "repair" | "full" = "full",
    options?: SyncTriggerOptions
  ) => {
    const selectionKey = currentKeyRef.current;
    const knownFolderIds = new Set(accountFolders.map((folder) => folder.id));
    const syncOptions: InternalSyncTriggerOptions = {
      recategorizeFolder: Boolean(options?.recategorizeFolder),
      fullSyncReason: options?.fullSyncReason,
      triggerId: options?.triggerId
    };
    if (folderId) {
      // mode is typed as "new" | "full", so the "recent" fallback is unreachable
      // defensive code — all call sites pass "new" or "full"
      const folderMode: SyncMode =
        mode === "new" || mode === "repair" || mode === "full" ? mode : "recent";
      await syncFolderWithBackground(
        folderId,
        true,
        folderMode,
        syncOptions
      );
      if (folderMode === "full") {
        await syncNewlyDetectedFolders(knownFolderIds, syncOptions);
      }
      return;
    }

    if (mode === "full" && accountFolders.length > 0) {
      try {
        await requestFullSyncConfirmation({
          accountId: activeAccountId,
          fullSync: true,
          mode: "full",
          fullSyncReason:
            syncOptions.fullSyncReason?.trim() || "Account-wide full sync requested.",
          triggerId: syncOptions.triggerId,
          skipFullSyncConfirm: false
        });
      } catch (error) {
        if (!isAccountLeft()) {
          handleSyncLaunchError(error, "Sync failed due to a network error.");
        }
        return;
      }
      if (isAccountLeft()) return;
      syncOptions.skipFullSyncConfirm = true;
    }

    if (accountFolders.length === 0) {
      const endAccountSync = beginAccountSync();
      try {
        await runSyncJob({
          accountId: activeAccountId,
          fullSync: true,
          mode: "full",
          fullSyncReason:
            syncOptions.fullSyncReason?.trim() ||
            "Account-wide full sync started because no local folders are available.",
          triggerId: syncOptions.triggerId,
          skipFullSyncConfirm: syncOptions.skipFullSyncConfirm
        });
        if (isAccountLeft()) return;
        syncOptions.skipFullSyncConfirm = true;
        const accountList = await syncNewlyDetectedFolders(knownFolderIds, syncOptions);
        if (isAccountLeft()) return;
        const nextInbox = findInboxFolder(accountList, activeAccountId) ?? accountList[0];
        if (nextInbox) {
          setActiveFolderId((prev: string) => prev || nextInbox.id);
        }
        if (currentKeyRef.current === selectionKey) {
          await refreshMailboxData();
        }
      } catch (error) {
        if (!isAccountLeft()) {
          handleSyncLaunchError(error, "Sync failed due to a network error.");
        }
      } finally {
        endAccountSync();
      }
      return;
    }

    const endAccountSync = beginAccountSync();
    const syncAllFolders = async () => {
      const accountWideMode: "new" | "full" = mode === "new" ? "new" : "full";
      const resolvedInboxFolderId =
        inboxFolder?.id ?? findInboxFolder(accountFolders, activeAccountId)?.id;

      if (accountWideMode === "new") {
        const folderIds = accountFolders.map((folder) => folder.id);
        const folderIdSet = new Set(folderIds);
        // The folder on screen, then INBOX. These are what the user is waiting
        // for, so they get planned, synced and rendered before the account-wide
        // sweep — which walks every remaining folder — is even started.
        const priorityFolderIds = Array.from(
          new Set([activeFolderId, resolvedInboxFolderId])
        ).filter((id): id is string => typeof id === "string" && folderIdSet.has(id));
        const remainingFolderIds = folderIds.filter((id) => !priorityFolderIds.includes(id));

        const foldersMissingOlderMail: string[] = [];
        const runNewSyncRound = async (
          roundFolderIds: string[],
          refreshPerFolder: boolean
        ): Promise<"synced" | "stopped"> => {
          if (isAccountLeft()) return "stopped";
          if (roundFolderIds.length === 0) return "synced";
          let candidateIds = roundFolderIds;
          try {
            const decisions = await planNewSyncCandidates(roundFolderIds);
            foldersMissingOlderMail.push(
              ...decisions
                .filter((decision) => decision.missesOlderMail)
                .map((decision) => decision.folderId)
            );
            const skippedIds = new Set(
              decisions.filter((decision) => decision.skip).map((decision) => decision.folderId)
            );
            candidateIds = roundFolderIds.filter((id) => !skippedIds.has(id));
          } catch (error) {
            if (isAccountLeft()) return "stopped";
            if (isMailServerUnreachableError(error) || isNetworkFetchError(error)) {
              // Per-folder syncs would hit the same unreachable server; skip
              // the round instead of fanning out follow-up failures.
              console.warn("[noctua] New-message sync skipped: mail server unreachable", error);
              notifyMailServerUnreachable();
              return "stopped";
            }
            reportError(
              error instanceof Error
                ? error.message
                : "Could not determine new-message sync candidates."
            );
          }
          for (const folderId of candidateIds) {
            await syncFolderWithBackground(folderId, refreshPerFolder, "new");
          }
          return isAccountLeft() ? "stopped" : "synced";
        };

        if ((await runNewSyncRound(priorityFolderIds, true)) === "stopped") return;
        // Unread badges for INBOX and the priority folders land here, well
        // before the remaining folders have been contacted.
        await refreshFolders();

        if ((await runNewSyncRound(remainingFolderIds, false)) === "stopped") return;
        const { newlyDetected } = await detectNewFolders(knownFolderIds);
        foldersMissingOlderMail.push(...newlyDetected.map((folder) => folder.id));
        if (currentKeyRef.current === selectionKey && (searchScope !== "folder" || activeFolderId)) {
          await refreshMailboxData();
        }
        endAccountSync();
        // Loading older mail can take long. It runs after the new mail of all
        // folders and does not keep the account in the syncing state.
        for (const missingFolderId of foldersMissingOlderMail) {
          await syncFolderWithBackground(missingFolderId, true, "repair");
        }
        if (foldersMissingOlderMail.length > 0 && !isAccountLeft()) await refreshFolders();
        return;
      }

      const sortedFolders = prioritizeFolders(accountFolders, [
        activeFolderId || resolvedInboxFolderId
      ]);
      for (const folder of sortedFolders) {
        await syncFolderWithBackground(
          folder.id,
          false,
          accountWideMode === "full" ? "full" : "recent",
          syncOptions
        );
      }
      if (isAccountLeft()) return;
      await syncNewlyDetectedFolders(knownFolderIds, syncOptions);
      if (currentKeyRef.current === selectionKey) {
        await refreshMailboxData();
      }
    };
    void syncAllFolders().finally(endAccountSync);
  };
  useSyncedRef(syncAccountRef, syncAccount);

  // Clear the consistency-check guard when the user navigates to a different folder.
  // This is a separate effect so that unrelated callback identity changes don't
  // clear the guard and re-trigger consistency checks.
  useEffect(() => {
    return () => {
      const repairKey = `${activeAccountId}:${activeFolderId}`;
      autoRepairAttemptedFolderIdsRef.current.delete(repairKey);
    };
  }, [activeAccountId, activeFolderId]);

  useEffect(() => {
    if (authState !== "ok") return;
    if (searchScope !== "folder") return;
    if (!activeAccountId || !activeFolderId || activeVirtualFolderId) return;
    if (syncStateRef.current.isSyncing || syncStateRef.current.syncingFolders.has(activeFolderId)) {
      return;
    }

    const repairKey = `${activeAccountId}:${activeFolderId}`;
    if (autoRepairAttemptedFolderIdsRef.current.has(repairKey)) return;

    let cancelled = false;
    autoRepairAttemptedFolderIdsRef.current.add(repairKey);
    const isInitialConsistencyCheck = !hasCompletedInitialConsistencyCheckRef.current;
    hasCompletedInitialConsistencyCheckRef.current = true;

    void (async () => {
      try {
        const result = await checkFolderConsistency(activeFolderId);
        if (cancelled) return;
        const resolvedFingerprint = getResolvedRemoteMailboxFingerprint(result);
        const lastResolvedFingerprint =
          lastConsistencyFingerprintByFolderRef.current[repairKey] ?? null;
        if (resolvedFingerprint && lastResolvedFingerprint === resolvedFingerprint) {
          console.info("[noctua][sync-policy] skipping folder consistency sync for unchanged remote state", {
            accountId: activeAccountId,
            folderId: activeFolderId,
            remoteFingerprint: resolvedFingerprint
          });
          return;
        }
        const decision = decideFolderConsistencySync({
          folderId: activeFolderId,
          result,
          isInitialCheck: isInitialConsistencyCheck
        });
        const triggerId = logSyncPolicyCall({
          caller: "folder-consistency",
          policy: "decideFolderConsistencySync",
          accountId: activeAccountId,
          folderId: activeFolderId,
          input: {
            result,
            isInitialCheck: isInitialConsistencyCheck
          },
          decision
        });
        if (decision.kind !== "folder") {
          const resolvedFingerprint = getResolvedRemoteMailboxFingerprint(result);
          if (resolvedFingerprint) {
            lastConsistencyFingerprintByFolderRef.current[repairKey] = resolvedFingerprint;
          }
          return;
        }
        const syncResult = await executeFolderSyncDecision(decision, { triggerId });
        if (syncResult) {
          // Only cache a remote fingerprint after a follow-up consistency
          // check confirms the local folder state is healed.
          const postSyncResult = await checkFolderConsistency(activeFolderId);
          if (cancelled) return;
          const resolvedFingerprint = getResolvedRemoteMailboxFingerprint(postSyncResult);
          if (resolvedFingerprint) {
            lastConsistencyFingerprintByFolderRef.current[repairKey] = resolvedFingerprint;
          }
        }
      } catch (error) {
        if (!cancelled) {
          if (isMailServerUnreachableError(error) || isNetworkFetchError(error)) {
            console.warn(
              "[noctua] Folder consistency check skipped: mail server unreachable",
              error
            );
            notifyMailServerUnreachable();
          } else {
            reportError(
              error instanceof Error
                ? error.message
                : "Folder consistency check failed due to a network error."
            );
          }
        }
      }
      // Note: we intentionally do NOT delete the repairKey here. The guard
      // persists until the user navigates to a different folder (handled by
      // the separate cleanup effect above). This prevents the consistency
      // check from re-triggering on every React re-render.
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeAccountId,
    activeFolderId,
    activeVirtualFolderId,
    authState,
    searchScope,
    checkFolderConsistency,
    executeFolderSyncDecision,
    notifyMailServerUnreachable,
    reportError
  ]);

  const recomputeThreads = async () => {
    if (!activeAccountId) return;
    await startRecomputeJob({
      accountId: activeAccountId,
      startPath: "/threads/recompute",
      statusPath: "/threads/recompute/status",
      jobLabel: "Thread",
      apiFetch,
      readErrorMessage,
      reportError,
      setRunning: setIsRecomputingThreads,
      onSuccess: async () => {
        await refreshMailboxData();
      },
      stopPoll: stopRecomputePoll,
      handles: {
        pollTimerRef: recomputePollTimerRef,
        pollInFlightRef: recomputePollInFlightRef,
        jobIdRef: recomputeJobIdRef
      }
    });
  };
  useSyncedRef(recomputeThreadsRef, recomputeThreads);

  const recomputeCategories = async () => {
    if (!activeAccountId) return;
    await startRecomputeJob({
      accountId: activeAccountId,
      startPath: "/categories/recompute",
      statusPath: "/categories/recompute/status",
      jobLabel: "Category",
      apiFetch,
      readErrorMessage,
      reportError,
      setRunning: setIsRecomputingCategories,
      onSuccess: async () => {
        await refreshMailboxData();
      },
      stopPoll: stopCategoryRecomputePoll,
      handles: {
        pollTimerRef: categoryRecomputePollTimerRef,
        pollInFlightRef: categoryRecomputePollInFlightRef,
        jobIdRef: categoryRecomputeJobIdRef
      }
    });
  };

  const notifyNewMail = async (
    target: NewMailNotificationTarget,
    items: IncomingMailItem[] | null | undefined
  ) => {
    if (!items || items.length === 0) return;
    const { accountId } = target;
    const storedUid =
      lastNotifiedUidRef.current[accountId] ?? readStoredLastNotifiedUid(accountId);
    const plan = planNewMailNotifications({
      items,
      lastNotifiedUid: target.acknowledgedUid ?? storedUid,
      notifiedKeys: notifiedKeysRef.current,
      isNotificationSuppressedFolder,
      accountEmail: target.accountEmail,
      otherAccount: target.otherAccountLabel
        ? { id: accountId, label: target.otherAccountLabel }
        : undefined
    });

    // Commit the dedup-ring changes before dispatching so a slow
    // showNotification call can't race another batch into duplicating us.
    for (const key of plan.keysToAdd) {
      notifiedKeysRef.current.add(key);
    }
    for (const key of plan.keysToEvict) {
      notifiedKeysRef.current.delete(key);
    }
    // Only ever raised: a caller-supplied `acknowledgedUid` can lie below it.
    if (plan.nextLastNotifiedUid != null && plan.nextLastNotifiedUid > (storedUid ?? -1)) {
      lastNotifiedUidRef.current[accountId] = plan.nextLastNotifiedUid;
      localStorage.setItem(
        lastNotifiedUidStorageKey(accountId),
        String(plan.nextLastNotifiedUid)
      );
    }

    const dispatch = plan.dispatch;
    if (dispatch.kind === "single") {
      console.info("[noctua] new mail", dispatch.item);
      await showNotification(dispatch.title, dispatch.body, dispatch.tag, {
        messageId: dispatch.messageId,
        accountId
      });
      pushNotice({
        type: "info",
        icon: "mail",
        title: dispatch.title,
        description: dispatch.body,
        messageId: dispatch.messageId ?? undefined,
        accountId,
        durationMs: 12000
      });
    } else if (dispatch.kind === "batch") {
      console.info("[noctua] new mail batch", dispatch.items);
      await showNotification(
        dispatch.title,
        dispatch.body,
        dispatch.tag,
        target.otherAccountLabel
          ? { messageId: dispatch.ids[0] ?? null, accountId }
          : { url: "/" }
      );
      pushNotice({
        type: "info",
        icon: "mail",
        title: dispatch.title,
        description: dispatch.body,
        ids: dispatch.ids,
        accountId,
        durationMs: 12000
      });
    }
  };

  useBackgroundMailCheck({
    accounts: otherAccounts,
    enabled: authState === "ok",
    apiFetch,
    onNewMail: (account, found) =>
      notifyNewMail(
        {
          accountId: account.id,
          accountEmail: account.email,
          otherAccountLabel: account.label,
          acknowledgedUid: found.acknowledgedUid
        },
        found.items
      )
  });

  // Stream / poll effect
  useEffect(() => {
    if (authState !== "ok") return;
    if (!activeAccountId || !inboxMailboxPath) return;
    let disposed = false;
    let streamReconnectTimer: number | null = null;

    const stopPoll = () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };

    const notifyNewMessages = (items: IncomingMailItem[] | null | undefined) =>
      notifyNewMail({ accountId: activeAccountId, accountEmail: currentAccountEmail }, items);

    const syncAndNotifyNewMessages = async (
      items:
        | Array<{
            uid: number;
            subject?: string;
            from?: string;
            messageId?: string | null;
            folderId?: string;
          }>
        | null
        | undefined
    ) => {
      if (!items || items.length === 0) return;
      const normalized = items.filter(
        (
          item
        ): item is {
          uid: number;
          subject?: string;
          from?: string;
          messageId?: string | null;
          folderId?: string;
        } => Boolean(item) && typeof item.uid === "number"
      );
      if (normalized.length === 0) return;
      const fallbackFolderId = inboxFolderRef.current?.id;
      const externalItems = normalized.filter((item) => {
        const folderId = item.folderId ?? fallbackFolderId ?? null;
        return !isRecentLocalDraftSave({
          accountId: activeAccountId,
          folderId,
          messageId: item.messageId ?? null,
          uid: item.uid
        });
      });
      if (externalItems.length === 0) return;
      const uidsByFolder = new Map<string, number[]>();
      for (const item of externalItems) {
        const folderId = item.folderId ?? fallbackFolderId;
        if (!folderId) continue;
        const uids = uidsByFolder.get(folderId);
        if (uids) uids.push(item.uid);
        else uidsByFolder.set(folderId, [item.uid]);
      }
      const foldersToSync = prioritizeFolderIds(Array.from(uidsByFolder.keys()), [
        activeFolderId,
        fallbackFolderId
      ]);
      if (foldersToSync.length === 0) return;

      const syncedMessages: SyncNotificationMessage[] = [];
      for (const fId of foldersToSync) {
        // The stream/poll effect is intentionally long-lived; use the ref-backed
        // sync function so active-folder refreshes follow the latest list state.
        // The announced UIDs go along as an explicit fetch list: a plain "new"
        // sync derives its range from the stored watermark, which an already
        // running sync for the same folder may have advanced past these UIDs.
        const result = await syncFolderWithBackgroundRef.current(fId, true, "new", {
          backfillUids: uidsByFolder.get(fId)
        });
        if (!result?.newMessages?.length) continue;
        syncedMessages.push(...result.newMessages);
      }
      if (syncedMessages.length === 0) return;

      // A sync job can be coalesced server-side and come back carrying mail for
      // a folder we never asked about; that folder's list refresh never ran, so
      // notifying now would announce mail the list does not have yet.
      const requestedFolderIds = new Set(foldersToSync);
      const unrefreshedFolderIds = syncedMessages
        .map((message) => message.folderId)
        .filter((folderId) => Boolean(folderId) && !requestedFolderIds.has(folderId));
      if (unrefreshedFolderIds.some((folderId) => currentViewIncludesFolderRef.current(folderId))) {
        await refreshMailboxData();
      }

      await refreshPendingCalendarReminders();
      await notifyNewMessages(syncedMessages);
    };

    const pollOnce = async () => {
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      let pollPath: string | undefined;
      try {
        const inboxFolderId = inboxFolderRef.current?.id;
        const params = new URLSearchParams({
          mailbox: inboxMailboxPath
        });
        const since = inboxFolderId ? lastUidNextByFolderRef.current[inboxFolderId] : undefined;
        if (typeof since === "number" && Number.isFinite(since)) {
          params.set("sinceUidNext", String(since));
        }
        pollPath = buildAccountImapPollPath(activeAccountId, params);
        const res = await apiFetch(pollPath);
        if (!res.ok) {
          if (res.status === 503) {
            notifyMailServerUnreachable();
            return;
          }
          reportError(await readErrorMessage(res), {
            requestPath: pollPath,
            status: res.status
          });
          return;
        }
        const data = (await res.json()) as {
          ok?: boolean;
          uidNext?: number;
          messages?: Array<{ uid: number; subject?: string; from?: string; messageId?: string }>;
          message?: string;
        };
        if (data?.ok === false) {
          reportError(data.message || "Failed to check for new mail.", {
            requestPath: pollPath
          });
          return;
        }
        if (typeof data?.uidNext === "number" && inboxFolderId) {
          lastUidNextByFolderRef.current[inboxFolderId] = data.uidNext;
        }
        if (Array.isArray(data?.messages) && data.messages.length > 0) {
          await syncAndNotifyNewMessages(data.messages);
        }
      } catch (err) {
        if (isNetworkFetchError(err)) {
          // Connectivity loss on a background timer is routine (sleep/wake,
          // server restart); throttled notice instead of an error toast.
          console.warn("[noctua] Mail poll skipped: mail server unreachable", err);
          notifyMailServerUnreachable();
          return;
        }
        const cause = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        reportError(`Failed to check for new mail: ${cause}`, {
          requestPath: pollPath
        });
      } finally {
        pollInFlightRef.current = false;
      }
    };

    const startPoll = (intervalMs: number) => {
      stopPoll();
      setMailCheckMode("polling");
      setStreamMode("polling");
      void pollOnce();
      pollTimerRef.current = window.setInterval(pollOnce, intervalMs);
    };

    const streamMaxIdle = currentAccountSyncSettings?.maxIdleSessions ?? 3;
    const streamPollInterval =
      currentAccountSyncSettings?.pollIntervalMs ?? INBOX_POLL_DEFAULT_INTERVAL_MS;

    const stopStream = () => {
      if (streamSourceRef.current) {
        streamSourceRef.current.close();
        streamSourceRef.current = null;
      }
    };

    const requestFolderReconcileSync = (
      folderId?: string,
      mode: "repair" | "full" = "repair"
    ) => {
      const decision = decideStreamReconcileSync({ folderId, mode });
      const triggerId = logSyncPolicyCall({
        caller: "stream-reconcile",
        policy: "decideStreamReconcileSync",
        accountId: activeAccountId,
        folderId: folderId ?? null,
        input: {
          folderId: folderId ?? null,
          mode
        },
        decision
      });
      if (decision.kind !== "folder") return;
      const now = Date.now();
      const { isSyncing: syncing, syncingFolders: syncingSet } = syncStateRef.current;
      const canRun = canRunFolderReconcile({
        now,
        lastRunAt: lastDeleteReconcileAtRef.current[decision.folderId] ?? 0,
        isSyncingAccount: syncing,
        folderIsSyncing: syncingSet.has(decision.folderId)
      });
      if (!canRun) return;
      lastDeleteReconcileAtRef.current[decision.folderId] = now;
      const reconcileMode: "repair" | "full" =
        decision.mode === "full" ? "full" : "repair";
      void syncAccountRef.current?.(
        decision.folderId,
        reconcileMode,
        {
          fullSyncReason: decision.reason,
          triggerId
        }
      );
    };

    const startStream = () => {
      stopStream();
      stopPoll();
      if (typeof window === "undefined" || !("EventSource" in window)) {
        startPoll(streamPollInterval);
        return;
      }
      const params = new URLSearchParams();
      if (activeFolderId) {
        params.set("activeFolderId", activeFolderId);
      }
      const source = new EventSource(buildAccountImapStreamPath(activeAccountId, params));
      streamSourceRef.current = source;

      source.addEventListener("open", () => {
        setMailCheckMode("idle");
        setStreamMode("stream");
      });
      source.addEventListener("folder:update", (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as Array<{
            id: string;
            uidNext?: number;
            unseen?: number;
            exists?: number;
          }>;
          if (Array.isArray(data)) {
            setFolders((prev) =>
              prev.map((folder) => {
                const update = data.find((item) => item.id === folder.id);
                if (!update) return folder;
                const nextCount =
                  typeof update.exists === "number" ? update.exists : folder.count;
                const nextUnread =
                  typeof update.unseen === "number"
                    ? update.unseen
                    : folder.unreadCount ?? folder.count;
                return { ...folder, count: nextCount, unreadCount: nextUnread };
              })
            );
            data.forEach((item) => {
              if (typeof item.uidNext === "number") {
                lastUidNextByFolderRef.current[item.id] = item.uidNext;
              }
            });
          }
        } catch {
          // ignore
        }
      });
      source.addEventListener("new", (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as {
            uidNext?: number;
            messages?: Array<{
              uid: number;
              subject?: string;
              from?: string;
              messageId?: string | null;
              folderId?: string;
            }>;
          };
          if (Array.isArray(data?.messages) && data.messages.length > 0) {
            const nextUid = data?.uidNext;
            if (typeof nextUid === "number") {
              data.messages.forEach((msg) => {
                if (msg.folderId) {
                  lastUidNextByFolderRef.current[msg.folderId] = nextUid;
                }
              });
            }
            void syncAndNotifyNewMessages(data.messages);
          }
        } catch {
          // ignore parse errors
        }
      });
      source.addEventListener("flags:update", (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as {
            folderId?: string;
            uid?: number;
            flags?: string[];
          };
          if (!data || typeof data.uid !== "number") return;
          updateMessagesWithCurrentResultPrune(
            (msg) => {
              if (
                msg.accountId !== activeAccountId ||
                msg.imapUid !== data.uid ||
                (data.folderId && msg.folderId !== data.folderId)
              ) {
                return msg;
              }
              const flags = withCalendarInviteFlag(data.flags ?? msg.flags ?? [], {
                attachments: msg.attachments,
                textBody: msg.body,
                htmlBody: msg.htmlBody
              });
              return applyFlagsToMessage(msg, flags);
            },
            { source: "stream-flags-update" }
          );
        } catch {
          // ignore
        }
      });
      source.addEventListener("message:removed", (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as {
            folderId?: string;
            uid?: number;
            reconciled?: boolean;
          };
          const fId = data.folderId ?? activeFolderId;
          if (data.uid && fId) {
            setMessages((prev) =>
              prev.filter((msg) => !(msg.folderId === fId && msg.imapUid === data.uid))
            );
            setFolders((prev) =>
              prev.map((folder) =>
                folder.id === fId
                  ? { ...folder, count: Math.max(0, (folder.count ?? 0) - 1) }
                  : folder
              )
            );
            if (data.reconciled !== false) {
              return;
            }
          }
          const skipReconcile = shouldSkipDeleteReconcile({
            folderId: fId,
            uid: data.uid,
            now: Date.now(),
            folderExpiries: localDeleteReconcileByFolderRef.current,
            uidExpiries: localDeleteReconcileByUidRef.current
          });
          if (skipReconcile) return;
          requestFolderReconcileSync(fId, "repair");
        } catch {
          // ignore
        }
      });
      source.addEventListener("error", () => {
        stopStream();
        setMailCheckMode("polling");
        setStreamMode("polling");
        startPoll(streamPollInterval);
        if (!disposed) {
          if (streamReconnectTimer) window.clearTimeout(streamReconnectTimer);
          streamReconnectTimer = window.setTimeout(() => {
            if (!disposed && document.visibilityState === "visible") {
              startStream();
            }
          }, 15000);
        }
      });
      // The server ends every stream after its maximum lifetime; reopening
      // right away avoids the polling fallback the error path would start.
      source.addEventListener("reconnect", () => {
        if (!disposed) startStream();
      });
    };

    // Suppress unused variable warning for streamMaxIdle
    void streamMaxIdle;

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        startStream();
      } else {
        stopStream();
        startPoll(Math.max(INBOX_POLL_UNATTENDED_MIN_INTERVAL_MS, streamPollInterval));
      }
    };

    handleVisibility();
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", stopStream);
    window.addEventListener("beforeunload", stopStream);

    return () => {
      disposed = true;
      if (streamReconnectTimer) {
        window.clearTimeout(streamReconnectTimer);
        streamReconnectTimer = null;
      }
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", stopStream);
      window.removeEventListener("beforeunload", stopStream);
      stopStream();
      stopPoll();
    };
    // Other values used inside (apiFetch, reportError, callbacks, etc.) are accessed via stable
    // refs or useCallback wrappers and should not re-trigger a full stream/poll reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccountId, activeFolderId, authState, inboxMailboxPath]);

  // Seed the new-mail notification dedup ring with externally-known keys
  // (e.g. RFC 5322 Message-IDs of messages we're about to restore via undo,
  // which IMAP MOVE would otherwise resurface as "new" mail in the next
  // sync). Caps the Set at the same ceiling the planner uses so a large
  // undo batch can't grow it unbounded — unlike the planner's incremental
  // `pickKeysToEvict` (which only evicts one batchSize per call), here
  // we evict the full overflow in one pass since seeds can be arbitrarily
  // large. If the seed itself exceeds the cap, drop the oldest additions.
  const seedNotificationDedupKeys = (keys: readonly string[]) => {
    // Dedup against the ring AND against itself — repeated keys would
    // otherwise inflate the projected size and over-evict (Set.add silently
    // ignores duplicates, so the ring would end up smaller than intended).
    const additions = Array.from(
      new Set(keys.filter((key) => key && !notifiedKeysRef.current.has(key)))
    );
    if (additions.length === 0) return;
    const boundedAdditions =
      additions.length > DEFAULT_MAX_NOTIFIED_KEYS
        ? additions.slice(-DEFAULT_MAX_NOTIFIED_KEYS)
        : additions;
    const overflow =
      notifiedKeysRef.current.size + boundedAdditions.length - DEFAULT_MAX_NOTIFIED_KEYS;
    if (overflow > 0) {
      const iterator = notifiedKeysRef.current.values();
      for (let i = 0; i < overflow; i += 1) {
        const next = iterator.next();
        if (next.done) break;
        notifiedKeysRef.current.delete(next.value);
      }
    }
    for (const key of boundedAdditions) {
      notifiedKeysRef.current.add(key);
    }
  };

  return {
    // State
    isSyncing,
    setIsSyncing,
    isRecomputingThreads,
    setIsRecomputingThreads,
    isRecomputingCategories,
    setIsRecomputingCategories,
    syncingFolders,
    setSyncingFolders,
    syncCompletionVersion,
    setSyncCompletionVersion,
    syncProgressByJobId,
    mailCheckMode,
    streamMode,
    // Refs
    syncStateRef,
    syncAccountRef,
    recomputeThreadsRef,
    syncFolderWithBackgroundRef,
    autoRepairAttemptedFolderIdsRef,
    lastUidNextByFolderRef,
    localDeleteReconcileByFolderRef,
    localDeleteReconcileByUidRef,
    // Actions
    syncAccount,
    runSyncJob,
    waitForSyncJob,
    recomputeThreads,
    recomputeCategories,
    seedNotificationDedupKeys
  };
}
