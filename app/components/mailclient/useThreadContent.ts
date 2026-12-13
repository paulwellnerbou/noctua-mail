"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildAccountApiPath,
  buildAccountMessageActionPath,
  buildAccountMessagePath,
  buildAccountMessageSourcePath
} from "@/lib/accountApiPaths";
import type { Message } from "@/lib/data";
import { mergeLocalOnlyMessageState } from "@/lib/messageLocalState";
import { isMessageContentMissing, needsMessageContentHydration } from "@/lib/ui/messageView";
import type { ThreadDateSource } from "@/lib/threadDate";
import {
  evictMessagesFromThreadCacheMap,
  updateThreadCacheMapWithCategory,
  updateThreadCacheMapWithFlags,
  updateThreadCacheWithMessageMap,
  upsertThreadInCache,
  type ThreadContentMap
} from "./utils/threadContentCache";
import {
  MESSAGE_CONTENT_TIMEOUT_MS,
  MESSAGE_RESYNC_TIMEOUT_MS,
  THREAD_CACHE_LIMIT
} from "./constants";

type ApiFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const MESSAGE_CONTENT_LOAD_ERROR = "Failed to load message content.";

const AUTO_HYDRATION_COOLDOWN_MS = 30_000;

const TIMEOUT_ERROR_NAME = "TimeoutError";

const abortAfter = (controller: AbortController, timeoutMs: number) =>
  setTimeout(
    () => controller.abort(new DOMException("The request timed out.", TIMEOUT_ERROR_NAME)),
    timeoutMs
  );

/** Nobody waits for a request that was replaced or dropped, so it fails silently. */
const isCancelled = (signal?: AbortSignal) =>
  Boolean(signal?.aborted) && signal?.reason?.name !== TIMEOUT_ERROR_NAME;

/** Absent means idle. */
export type MessageContentStatusById = Record<string, "loading" | "failed">;

export type ThreadContentRequest = {
  accountId: string;
  threadId: string;
  activeMessageId: string;
  payload: {
    threadIds: string[];
    messageIds: string[];
    groupBy: string;
    threadDateSource: ThreadDateSource;
  };
  keepItem: (item: Message) => boolean;
};

type InFlightThreadRequest = {
  key: string;
  latest: ThreadContentRequest;
  controller: AbortController;
  /** Changes made meanwhile; the response may still carry the state before them. */
  updates: Array<(cache: ThreadContentMap) => ThreadContentMap>;
  /** Messages moved or deleted meanwhile: a response that has them is outdated. */
  evicted: Set<string>;
};
type InFlightMessageRequest = {
  controller: AbortController;
  promise: Promise<Message | null>;
};

export type UseThreadContentParams = {
  activeAccountId: string;
  apiFetch: ApiFetch;
  readErrorMessage: (res: Response) => Promise<string>;
  reportError: (message: string) => void;
  updateMessagesWithCurrentResultPrune: (
    updater: (message: Message) => Message | null,
    options?: { source?: string }
  ) => void;
  messageById: Map<string, Message>;
  threadMessagesRef: { current: Message[] };
};

export function useThreadContent({
  activeAccountId,
  apiFetch,
  readErrorMessage,
  reportError,
  updateMessagesWithCurrentResultPrune,
  messageById,
  threadMessagesRef
}: UseThreadContentParams) {
  const [threadRelatedMessages, setThreadRelatedMessages] = useState<Message[]>([]);
  const [threadContentById, setThreadContentById] = useState<Record<string, Message[]>>({});
  const [threadEvictVersion, setThreadEvictVersion] = useState(0);
  const [threadContentLoading, setThreadContentLoading] = useState<string | null>(null);
  const [threadContentErrorById, setThreadContentErrorById] = useState<Record<string, string>>(
    {}
  );
  const [loadingSource, setLoadingSource] = useState<Record<string, boolean>>({});
  const [messageContentStatus, setMessageContentStatus] = useState<MessageContentStatusById>({});

  const threadContentByIdRef = useRef(threadContentById);
  const threadCacheOrderRef = useRef<string[]>([]);
  const loadingSourceRef = useRef<Record<string, boolean>>({});
  const sourceFetchRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const threadRequestRef = useRef<InFlightThreadRequest | null>(null);
  const messageRequestsRef = useRef<Map<string, InFlightMessageRequest>>(new Map());
  const autoHydrationAttemptAtRef = useRef<Record<string, number>>({});

  useEffect(() => {
    threadContentByIdRef.current = threadContentById;
  }, [threadContentById]);

  useEffect(() => {
    loadingSourceRef.current = loadingSource;
  }, [loadingSource]);

  const upsertThreadCache = useCallback((threadId: string, items: Message[]) => {
    setThreadContentById((prev) => {
      const result = upsertThreadInCache(
        prev,
        threadCacheOrderRef.current,
        threadId,
        items,
        THREAD_CACHE_LIMIT
      );
      threadCacheOrderRef.current = result.order;
      return result.next;
    });
  }, []);

  const dropThread = useCallback((threadId: string) => {
    setThreadContentById((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      threadCacheOrderRef.current = threadCacheOrderRef.current.filter((id) => id !== threadId);
      return next;
    });
  }, []);

  const updateThreadCache = useCallback((update: (cache: ThreadContentMap) => ThreadContentMap) => {
    threadRequestRef.current?.updates.push(update);
    setThreadContentById(update);
  }, []);

  const clearThreadContentError = useCallback((threadId: string) => {
    setThreadContentErrorById((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
  }, []);

  const setThreadContentError = useCallback(
    (threadId: string, message = MESSAGE_CONTENT_LOAD_ERROR) => {
      setThreadContentErrorById((prev) =>
        prev[threadId] === message ? prev : { ...prev, [threadId]: message }
      );
    },
    []
  );

  const cancelThreadRequest = useCallback((threadId?: string) => {
    const request = threadRequestRef.current;
    if (!request || (threadId && request.latest.threadId !== threadId)) return;
    threadRequestRef.current = null;
    request.controller.abort();
    setThreadContentLoading(null);
  }, []);

  // One thread loads at a time. List refreshes ask again for a thread that is
  // still loading; that request is kept, since restarting it would never finish
  // on a slow connection. Any other request replaces it.
  const loadThreadContent = useCallback(
    async (params: ThreadContentRequest) => {
      const { accountId, threadId, payload } = params;
      const key = JSON.stringify([accountId, threadId, payload]);
      const inFlight = threadRequestRef.current;
      if (inFlight?.key === key) {
        // Another mail of the thread may have been opened since.
        inFlight.latest = params;
        return;
      }
      inFlight?.controller.abort();
      const controller = new AbortController();
      const request: InFlightThreadRequest = {
        key,
        latest: params,
        controller,
        updates: [],
        evicted: new Set()
      };
      threadRequestRef.current = request;
      const isCurrent = () => threadRequestRef.current === request;
      const timeout = abortAfter(controller, MESSAGE_CONTENT_TIMEOUT_MS);
      setThreadContentLoading(threadId);
      clearThreadContentError(threadId);
      try {
        const res = await apiFetch(buildAccountApiPath(accountId, "/thread/related"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        if (!res.ok) throw new Error(`Thread request failed with status ${res.status}`);
        const data = (await res.json()) as { items?: Message[] };
        if (!isCurrent()) return;
        const { activeMessageId, keepItem } = request.latest;
        const received = Array.isArray(data?.items) ? data.items : [];
        if (received.some((item) => request.evicted.has(item.id))) {
          setThreadEvictVersion((v) => v + 1);
          return;
        }
        const items = received.filter(keepItem);
        // An empty thread is not kept, so that Retry asks for it again.
        if (items.length > 0) {
          upsertThreadCache(threadId, items);
          setThreadContentById((prev) =>
            request.updates.reduce((cache, update) => update(cache), prev)
          );
        } else {
          dropThread(threadId);
        }
        if (!items.some((item) => item.id === activeMessageId)) setThreadContentError(threadId);
      } catch (error) {
        if (!isCurrent()) return;
        console.warn("[noctua] thread content failed", { threadId, error });
        setThreadContentError(threadId);
      } finally {
        clearTimeout(timeout);
        if (isCurrent()) {
          threadRequestRef.current = null;
          setThreadContentLoading(null);
        }
      }
    },
    [apiFetch, clearThreadContentError, dropThread, setThreadContentError, upsertThreadCache]
  );

  const updateMessageContentStatus = useCallback(
    (messageId: string, status: MessageContentStatusById[string] | null) => {
      setMessageContentStatus((prev) => {
        if ((prev[messageId] ?? null) === status) return prev;
        const next = { ...prev };
        if (status) {
          next[messageId] = status;
        } else {
          delete next[messageId];
        }
        return next;
      });
    },
    []
  );

  const updateThreadCacheWithMessage = useCallback((message: Message) => {
    updateThreadCache((cache) => updateThreadCacheWithMessageMap(cache, message));
  }, [updateThreadCache]);

  const dropMessageRequests = useCallback((messageIds: string[]) => {
    messageIds.forEach((id) => {
      const request = messageRequestsRef.current.get(id);
      messageRequestsRef.current.delete(id);
      request?.controller.abort();
    });
    setMessageContentStatus((prev) => {
      const dropped = new Set(messageIds);
      const kept = Object.entries(prev).filter(([id]) => !dropped.has(id));
      return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept);
    });
  }, []);

  const evictMessagesFromThreadCache = useCallback((messageIds: string[]) => {
    if (messageIds.length === 0) return;
    dropMessageRequests(messageIds);
    messageIds.forEach((id) => threadRequestRef.current?.evicted.add(id));
    setThreadContentById((prev) => {
      const { next, changed } = evictMessagesFromThreadCacheMap(prev, messageIds);
      if (!changed) return prev;
      threadCacheOrderRef.current = threadCacheOrderRef.current.filter((id) => id in next);
      return next;
    });
  }, [dropMessageRequests]);

  const evictThreadCache = useCallback(
    (threadId?: string | null) => {
      if (!threadId) return;
      cancelThreadRequest(threadId);
      dropThread(threadId);
      setThreadEvictVersion((v) => v + 1);
      clearThreadContentError(threadId);
    },
    [cancelThreadRequest, clearThreadContentError, dropThread]
  );

  const updateThreadCacheWithFlags = useCallback((messageId: string, flags: string[]) => {
    updateThreadCache((cache) => updateThreadCacheMapWithFlags(cache, messageId, flags));
  }, [updateThreadCache]);

  const updateThreadCacheWithCategory = useCallback(
    (
      messageId: string,
      category: Message["category"],
      categoryScore: Message["categoryScore"],
      categorySignals: Message["categorySignals"]
    ) => {
      updateThreadCache((cache) =>
        updateThreadCacheMapWithCategory(cache, messageId, category, categoryScore, categorySignals)
      );
    },
    [updateThreadCache]
  );

  const hydrateMessageFromServer = useCallback(
    async (
      message: Message,
      options?: { silent?: boolean; resync?: boolean; signal?: AbortSignal }
    ) => {
      const signal = options?.signal;
      const canResync =
        options?.resync !== false &&
        message.mailboxPath &&
        typeof message.imapUid === "number" &&
        !Number.isNaN(message.imapUid);

      if (canResync) {
        try {
          const res = await apiFetch(
            buildAccountMessageActionPath(message.accountId, message.id, "resync"),
            { method: "POST", signal }
          );
          if (!res.ok) {
            if (!options?.silent) {
              reportError(await readErrorMessage(res));
            }
            return null;
          }
        } catch {
          if (!options?.silent && !isCancelled(signal)) {
            reportError("Re-sync failed due to a network error.");
          }
          return null;
        }
      }

      try {
        const detailRes = await apiFetch(
          buildAccountMessagePath(message.accountId, message.id),
          { cache: "no-store", signal }
        );
        if (!detailRes.ok) {
          if (!options?.silent) reportError(MESSAGE_CONTENT_LOAD_ERROR);
          return null;
        }
        const detail = (await detailRes.json()) as { ok?: boolean; message?: Message };
        const hydrated = detail?.ok ? detail.message : null;
        if (!hydrated?.id) throw new Error("The response has no message.");
        const mergedHydrated = mergeLocalOnlyMessageState(
          hydrated,
          messageById.get(message.id) ??
            threadMessagesRef.current.find((item: Message) => item.id === message.id) ??
            message
        );

        updateMessagesWithCurrentResultPrune(
          (item) => {
            if (item.id !== mergedHydrated.id) return item;
            return {
              // Message detail responses do not include list metadata such as the group key or the
              // thread's sort date; keep it so the row stays where it is after hydration.
              ...item,
              ...mergedHydrated,
              htmlBody: mergedHydrated.htmlBody,
              bodyOmitted: mergedHydrated.bodyOmitted,
              groupKey: item.groupKey ?? mergedHydrated.groupKey
            };
          },
          { source: "hydrate-message-from-server" }
        );
        return mergedHydrated;
      } catch {
        if (!options?.silent && !isCancelled(signal)) reportError(MESSAGE_CONTENT_LOAD_ERROR);
        return null;
      }
    },
    [
      apiFetch,
      messageById,
      readErrorMessage,
      reportError,
      threadMessagesRef,
      updateMessagesWithCurrentResultPrune
    ]
  );

  const fetchSource = useCallback(
    async (messageId: string) => {
      const existing = sourceFetchRef.current.get(messageId);
      if (existing) {
        console.info("[noctua] fetch source reuse", { messageId });
        return existing;
      }
      console.info("[noctua] fetch source start", { messageId });
      setLoadingSource((prev) => ({ ...prev, [messageId]: true }));
      const promise = (async () => {
        const loadSource = async () => {
          const res = await apiFetch(
            buildAccountMessageSourcePath(activeAccountId, messageId)
          );
          if (!res.ok) {
            const errorMessage = await readErrorMessage(res);
            return { source: null as string | null, status: res.status, errorMessage };
          }
          const data = (await res.json()) as { source?: string };
          return { source: data.source ?? "", status: res.status, errorMessage: "" };
        };

        try {
          let result = await loadSource();
          if (!result.source && result.status === 404) {
            const message =
              messageById.get(messageId) ?? threadMessagesRef.current.find((item: Message) => item.id === messageId);
            if (message && !message.hasSource) {
              await hydrateMessageFromServer(message, { silent: true });
              result = await loadSource();
            }
          }
          if (result.source !== null) {
            console.info("[noctua] fetch source ok", { messageId, size: result.source.length });
            return result.source;
          }
          console.warn("[noctua] fetch source failed", {
            messageId,
            status: result.status,
            errorMessage: result.errorMessage
          });
          reportError(result.errorMessage || "Failed to load source.");
          return null;
        } catch (error) {
          console.warn("[noctua] fetch source exception", { messageId, error });
          reportError("Failed to load source.");
          return null;
        } finally {
          sourceFetchRef.current.delete(messageId);
          setLoadingSource((prev) => {
            const next = { ...prev };
            delete next[messageId];
            return next;
          });
        }
      })();
      sourceFetchRef.current.set(messageId, promise);
      return promise;
    },
    // apiFetch/readErrorMessage/reportError are stable props (wrapped in useCallback by the caller)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeAccountId, hydrateMessageFromServer, messageById, threadMessagesRef]
  );

  const ensureMessageContent = useCallback(
    async (message: Message, options?: { manual?: boolean }): Promise<Message | null> => {
      if (!isMessageContentMissing(message)) return message;
      const resolved = messageById.get(message.id) ?? message;
      if (!isMessageContentMissing(resolved)) {
        updateThreadCacheWithMessage(resolved);
        return resolved;
      }

      const requests = messageRequestsRef.current;
      const attemptKey = `${message.accountId}:${message.id}`;
      const manual = Boolean(options?.manual);
      if (!manual) {
        if (requests.has(message.id)) return null;
        const lastAttempt = autoHydrationAttemptAtRef.current[attemptKey] ?? 0;
        if (Date.now() - lastAttempt < AUTO_HYDRATION_COOLDOWN_MS) return null;
      }

      const resync = needsMessageContentHydration(resolved);
      const controller = new AbortController();
      const timeout = abortAfter(
        controller,
        resync ? MESSAGE_RESYNC_TIMEOUT_MS : MESSAGE_CONTENT_TIMEOUT_MS
      );
      const load = async () => {
        const hydrated = await hydrateMessageFromServer(resolved, {
          silent: !manual,
          resync,
          signal: controller.signal
        });
        clearTimeout(timeout);
        const latest = requests.get(message.id);
        if (latest?.controller !== controller) {
          // Whoever waits for a replaced request gets the outcome of its replacement.
          return hydrated ?? latest?.promise ?? null;
        }
        requests.delete(message.id);
        // Counted from the end, or a load that outlasts the cooldown would
        // start again right away.
        autoHydrationAttemptAtRef.current[attemptKey] = Date.now();
        updateMessageContentStatus(message.id, hydrated ? null : "failed");
        if (hydrated) updateThreadCacheWithMessage(hydrated);
        return hydrated;
      };

      const replaced = requests.get(message.id);
      updateMessageContentStatus(message.id, "loading");
      const promise = load();
      requests.set(message.id, { controller, promise });
      replaced?.controller.abort();
      return promise;
    },
    [
      hydrateMessageFromServer,
      messageById,
      updateMessageContentStatus,
      updateThreadCacheWithMessage
    ]
  );

  const resetThreadCache = useCallback(() => {
    setThreadContentById({});
    setThreadContentErrorById({});
    threadCacheOrderRef.current = [];
    cancelThreadRequest();
    messageRequestsRef.current.forEach((request) => request.controller.abort());
    messageRequestsRef.current.clear();
    setMessageContentStatus({});
    setThreadEvictVersion((v) => v + 1);
  }, [cancelThreadRequest]);

  return {
    // State
    threadRelatedMessages,
    setThreadRelatedMessages,
    threadContentById,
    setThreadContentById,
    threadEvictVersion,
    threadContentLoading,
    threadContentErrorById,
    loadingSource,
    setLoadingSource,
    messageContentStatus,
    // Refs
    threadContentByIdRef,
    loadingSourceRef,
    sourceFetchRef,
    autoHydrationAttemptAtRef,
    // Actions
    upsertThreadCache,
    loadThreadContent,
    updateThreadCacheWithMessage,
    evictMessagesFromThreadCache,
    evictThreadCache,
    resetThreadCache,
    updateThreadCacheWithFlags,
    updateThreadCacheWithCategory,
    hydrateMessageFromServer,
    fetchSource,
    ensureMessageContent
  };
}
