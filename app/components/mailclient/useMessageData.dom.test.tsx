// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { useRef } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Message } from "@/lib/data";
import { useSyncedRef } from "@/lib/ui/latestRef";
import { useMessageData } from "./useMessageData";
import { DEFAULT_SEARCH_BADGES } from "./useSearchState";

afterEach(() => cleanup());

type FetchCall = {
  url: string;
  signal: AbortSignal;
  resolve: (items: Message[]) => void;
};

// Each call stays pending until the test resolves it; an abort rejects it the
// way the browser's fetch does.
function createPendingFetch() {
  const calls: FetchCall[] = [];
  const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      if (!signal) throw new Error("list requests must carry an abort signal");
      signal.addEventListener("abort", () =>
        reject(new DOMException("The operation was aborted.", "AbortError"))
      );
      calls.push({
        url: String(input),
        signal,
        resolve: (items) =>
          resolve(
            new Response(JSON.stringify({ items, hasMore: false, total: items.length }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          )
      });
    });
  return { calls, apiFetch };
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

function renderMessageData(apiFetch: FetchCallFactory["apiFetch"], errors: string[]) {
  return renderHook(
    ({ query }: { query: string }) => {
      const messagesKey = `acc-1|folder|${query}`;
      const currentKeyRef = useRef(messagesKey);
      useSyncedRef(currentKeyRef, messagesKey);
      return useMessageData({
        messagesKey,
        activeAccountId: "acc-1",
        searchScope: "folder",
        activeFolderId: "acc-1:INBOX",
        isRelatedSearch: false,
        relatedQueryId: "",
        selectedSearchFields: ["subject"],
        searchBadges: DEFAULT_SEARCH_BADGES,
        effectiveSearchBadges: [],
        currentSearchExcludedFolderIds: [],
        supportsThreads: false,
        groupBy: "date",
        threadDateSource: "latestReceivedDateValue",
        sortBy: "date",
        query,
        authState: "ok",
        apiFetch,
        readErrorMessage: async () => "",
        reportError: (message) => errors.push(message),
        setRelatedContext: () => {},
        relatedContext: null,
        setCollapsedGroups: () => {},
        setCollapsedThreads: () => {},
        currentKeyRef
      });
    },
    { initialProps: { query: "e" } }
  );
}

type FetchCallFactory = ReturnType<typeof createPendingFetch>;

describe("useMessageData page requests", () => {
  it("aborts the request in flight when the key changes and fetches the new key", async () => {
    const { calls, apiFetch } = createPendingFetch();
    const errors: string[] = [];
    const { result, rerender } = renderMessageData(apiFetch, errors);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("q=e");
    expect(result.current.loadingMessages).toBe(true);

    rerender({ query: "ebay" });
    await flush();
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toContain("q=ebay");
    expect(calls[1].signal.aborted).toBe(false);
    expect(errors).toEqual([]);
    expect(result.current.messageListError).toBeNull();

    const message = { id: "m-1", accountId: "acc-1" } as Message;
    await act(async () => {
      calls[1].resolve([message]);
    });
    await flush();
    expect(result.current.messages.map((item) => item.id)).toEqual(["m-1"]);
    expect(result.current.loadingMessages).toBe(false);
  });

  it("applies a response that was not superseded", async () => {
    const { calls, apiFetch } = createPendingFetch();
    const errors: string[] = [];
    const { result } = renderMessageData(apiFetch, errors);
    await flush();
    const message = { id: "m-2", accountId: "acc-1" } as Message;
    await act(async () => {
      calls[0].resolve([message]);
    });
    await flush();
    expect(result.current.messages.map((item) => item.id)).toEqual(["m-2"]);
    expect(result.current.totalMessages).toBe(1);
    expect(errors).toEqual([]);
  });

  it("aborts the request in flight on unmount", async () => {
    const { calls, apiFetch } = createPendingFetch();
    const { unmount } = renderMessageData(apiFetch, []);
    await flush();
    expect(calls).toHaveLength(1);
    unmount();
    expect(calls[0].signal.aborted).toBe(true);
  });
});

describe("useMessageData day change", () => {
  const evening = new Date(2026, 11, 19, 23, 58, 30);
  const dayStart = (day: number) => String(new Date(2026, 11, day).getTime());

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(evening);
  });
  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  const settle = () =>
    act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
  const advance = async (ms: number) => {
    act(() => {
      jest.advanceTimersByTime(ms);
    });
    await settle();
  };
  const requestedDay = (url: string) =>
    new URLSearchParams(url.split("?")[1]).get("dayStarts")?.split(",")[0];

  function createListFetch() {
    const urls: string[] = [];
    const state = { offline: false };
    const apiFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (state.offline) throw new TypeError("Failed to fetch");
      const groupKey = requestedDay(url) === dayStart(19) ? "Today" : "Yesterday";
      return Response.json({
        items: [{ id: "m-1", accountId: "acc-1", groupKey }],
        groups: [{ key: groupKey, label: groupKey, count: 1 }],
        hasMore: false,
        total: 1
      });
    };
    return { urls, state, apiFetch };
  }

  it("regroups the open list once after midnight", async () => {
    const { urls, apiFetch } = createListFetch();
    const { result } = renderMessageData(apiFetch, []);
    await settle();
    expect(urls.map(requestedDay)).toEqual([dayStart(19)]);

    await advance(60_000);
    expect(urls).toHaveLength(1);
    expect(result.current.messages[0].groupKey).toBe("Today");

    await advance(60_000);
    expect(urls.map(requestedDay)).toEqual([dayStart(19), dayStart(20)]);
    expect(result.current.messages[0].groupKey).toBe("Yesterday");
    expect(result.current.groupMeta.map((group) => group.key)).toEqual(["Yesterday"]);

    await advance(5 * 60_000);
    expect(urls).toHaveLength(2);
  });

  it("tries again when the refresh after midnight fails", async () => {
    const { urls, state, apiFetch } = createListFetch();
    const { result } = renderMessageData(apiFetch, []);
    await settle();

    state.offline = true;
    await advance(2 * 60_000);
    expect(urls).toHaveLength(2);
    expect(result.current.messages[0].groupKey).toBe("Today");

    state.offline = false;
    await advance(60_000);
    expect(urls).toHaveLength(3);
    expect(result.current.messages[0].groupKey).toBe("Yesterday");
  });

  it("drops a page requested while the refresh after midnight replaces the list", async () => {
    const calls: Array<{ day?: string; page: string | null; respond: () => void }> = [];
    const apiFetch = (input: RequestInfo | URL) =>
      new Promise<Response>((resolve) => {
        const url = String(input);
        const page = new URLSearchParams(url.split("?")[1]).get("page");
        const day = requestedDay(url);
        const groupKey = day === dayStart(19) ? "Today" : "Yesterday";
        calls.push({
          day,
          page,
          respond: () =>
            resolve(
              Response.json({
                items: [{ id: `m-${page}`, accountId: "acc-1", groupKey }],
                groups: [{ key: groupKey, label: groupKey, count: 2 }],
                hasMore: page === "1",
                total: 2
              })
            )
        });
      });
    const listed = () => result.current.messages.map(({ id, groupKey }) => [id, groupKey]);
    const { result } = renderMessageData(apiFetch, []);
    calls[0].respond();
    await settle();

    await advance(2 * 60_000);
    act(() => result.current.setMessagesPage(2));
    await settle();
    expect(calls.map(({ day, page }) => [day, page])).toEqual([
      [dayStart(19), "1"],
      [dayStart(20), "1"],
      [dayStart(19), "2"]
    ]);

    calls[1].respond();
    await settle();
    calls[2].respond();
    await settle();
    expect(listed()).toEqual([["m-1", "Yesterday"]]);
    expect(result.current.hasMoreMessages).toBe(true);
    expect(calls).toHaveLength(3);

    act(() => result.current.setMessagesPage(2));
    await settle();
    expect(calls[3].day).toBe(dayStart(20));
    calls[3].respond();
    await settle();
    expect(listed()).toEqual([
      ["m-1", "Yesterday"],
      ["m-2", "Yesterday"]
    ]);
  });
});
