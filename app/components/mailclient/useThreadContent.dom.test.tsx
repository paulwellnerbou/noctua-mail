// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it, jest } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Message } from "@/lib/data";
import { MESSAGE_CONTENT_TIMEOUT_MS } from "./constants";
import { MESSAGE_CONTENT_LOAD_ERROR, useThreadContent } from "./useThreadContent";

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

type FetchCall = {
  url: string;
  signal: AbortSignal;
  respond: (body: unknown, status?: number) => Promise<void>;
};

// Each call stays pending until the test answers it; an abort rejects it the
// way the browser's fetch does.
function createPendingFetch() {
  const calls: FetchCall[] = [];
  const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      if (!signal) throw new Error("content requests must carry an abort signal");
      signal.addEventListener("abort", () =>
        reject(new DOMException("The operation was aborted.", "AbortError"))
      );
      calls.push({
        url: String(input),
        signal,
        respond: (body, status = 200) =>
          act(async () => {
            resolve(new Response(JSON.stringify(body), { status }));
            await settle();
          })
      });
    });
  return { calls, apiFetch };
}

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

function makeMessage(id: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    threadId: `thread-${id}`,
    accountId: "acc-1",
    folderId: "acc-1:INBOX",
    mailboxPath: "INBOX",
    imapUid: 1,
    subject: "Subject",
    from: "alice@example.com",
    to: "bob@example.com",
    preview: "",
    date: new Date(0).toISOString(),
    dateValue: 0,
    body: "",
    hasSource: true,
    ...overrides
  };
}

function setup() {
  const { calls, apiFetch } = createPendingFetch();
  const errors: string[] = [];
  const messageById = new Map<string, Message>();
  let rows: Message[] = [];
  const threadMessagesRef = { current: [] as Message[] };
  const { result } = renderHook(() =>
    useThreadContent({
      activeAccountId: "acc-1",
      apiFetch,
      readErrorMessage: async () => "Server error",
      reportError: (message) => errors.push(message),
      updateMessagesWithCurrentResultPrune: (updater) => {
        rows = rows.flatMap((row) => updater(row) ?? []);
      },
      messageById,
      threadMessagesRef
    })
  );
  const loadThread = (id: string, threadMessageIds = [id]) =>
    act(async () => {
      void result.current.loadThreadContent({
        accountId: "acc-1",
        threadId: `thread-${threadMessageIds[0]}`,
        activeMessageId: id,
        payload: {
          threadIds: [`thread-${threadMessageIds[0]}`],
          messageIds: threadMessageIds,
          groupBy: "date",
          threadDateSource: "latestReceivedDateValue"
        },
        keepItem: (item) => item.id === id || item.folderId !== "acc-1:Trash"
      });
      await settle();
    });
  const list = { get: () => rows, set: (next: Message[]) => (rows = next) };
  return { calls, errors, list, messageById, result, loadThread };
}

describe("loadThreadContent", () => {
  it("keeps the request in flight when the same thread is asked for again", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    await loadThread("a");
    expect(calls).toHaveLength(1);
    expect(calls[0].signal.aborted).toBe(false);

    await calls[0].respond({ items: [makeMessage("a", { body: "Hello" })] });
    expect(result.current.threadContentLoading).toBeNull();
    expect(result.current.threadContentById["thread-a"]?.[0]?.body).toBe("Hello");
  });

  it("cancels a thread that another one replaces and keeps the new one loading", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    await loadThread("b");
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.threadContentLoading).toBe("thread-b");
    expect(result.current.threadContentErrorById).toEqual({});

    await calls[1].respond({ items: [makeMessage("b", { body: "Hi" })] });
    expect(result.current.threadContentLoading).toBeNull();
  });

  it("reports a failed response and a response without the open mail", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    await calls[0].respond({}, 500);
    expect(result.current.threadContentErrorById["thread-a"]).toBe(MESSAGE_CONTENT_LOAD_ERROR);
    expect(result.current.threadContentLoading).toBeNull();

    await loadThread("b");
    await calls[1].respond({ items: [] });
    expect(result.current.threadContentErrorById["thread-b"]).toBe(MESSAGE_CONTENT_LOAD_ERROR);
  });

  it("gives up after the timeout", async () => {
    jest.useFakeTimers();
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    await act(async () => {
      jest.advanceTimersByTime(MESSAGE_CONTENT_TIMEOUT_MS);
      await settle();
    });
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.threadContentLoading).toBeNull();
    expect(result.current.threadContentErrorById["thread-a"]).toBe(MESSAGE_CONTENT_LOAD_ERROR);
  });

  it("applies the response to the mail that is open by then", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a", ["a", "b"]);
    await loadThread("b", ["a", "b"]);
    expect(calls).toHaveLength(1);
    await calls[0].respond({
      items: [makeMessage("a"), makeMessage("b", { folderId: "acc-1:Trash", body: "Hi" })]
    });
    expect(result.current.threadContentById["thread-a"].map((item) => item.id)).toEqual(["a", "b"]);
    expect(result.current.threadContentErrorById).toEqual({});
  });

  it("keeps a message that changed while its thread was loading", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    act(() => result.current.updateThreadCacheWithMessage(makeMessage("a", { body: "new" })));
    await calls[0].respond({ items: [makeMessage("a", { body: "old" })] });
    expect(result.current.threadContentById["thread-a"].map((item) => item.body)).toEqual(["new"]);
  });

  it("keeps flags that changed while the thread was loading", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    act(() => result.current.updateThreadCacheWithFlags("a", ["\\Seen"]));
    await calls[0].respond({ items: [makeMessage("a", { body: "Hi", flags: [], unread: true })] });
    expect(result.current.threadContentById["thread-a"][0]).toMatchObject({
      body: "Hi",
      flags: ["\\Seen"],
      unread: false
    });
  });

  it("asks again when the response has a message that was removed meanwhile", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a", ["a", "b"]);
    const version = result.current.threadEvictVersion;
    act(() => result.current.evictMessagesFromThreadCache(["b"]));
    await calls[0].respond({ items: [makeMessage("a"), makeMessage("b")] });
    expect(result.current.threadContentById).toEqual({});
    expect(result.current.threadContentErrorById).toEqual({});
    expect(result.current.threadContentLoading).toBeNull();
    expect(result.current.threadEvictVersion).toBe(version + 1);
  });

  it("does not keep an empty thread, so that it can be asked for again", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    await calls[0].respond({ items: [] });
    expect(result.current.threadContentById).toEqual({});
    expect(result.current.threadContentErrorById["thread-a"]).toBe(MESSAGE_CONTENT_LOAD_ERROR);

    act(() => result.current.evictThreadCache("thread-a"));
    await loadThread("a");
    await calls[1].respond({ items: [makeMessage("a", { body: "Hi" })] });
    expect(result.current.threadContentById["thread-a"][0].body).toBe("Hi");
    expect(result.current.threadContentErrorById).toEqual({});
  });

  it("cancels everything and asks for a new load when the cache is reset", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    await act(async () => {
      void result.current.ensureMessageContent(makeMessage("b", { hasSource: false }));
      await settle();
    });
    const version = result.current.threadEvictVersion;
    await act(async () => {
      result.current.resetThreadCache();
      await settle();
    });
    expect(calls.map((call) => call.signal.aborted)).toEqual([true, true]);
    expect(result.current.threadContentLoading).toBeNull();
    expect(result.current.messageContentStatus).toEqual({});
    expect(result.current.threadEvictVersion).toBe(version + 1);
  });

  it("cancels the load and allows a new one when the thread is evicted", async () => {
    const { calls, result, loadThread } = setup();
    await loadThread("a");
    const version = result.current.threadEvictVersion;
    act(() => result.current.evictThreadCache("thread-a"));
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.threadEvictVersion).toBe(version + 1);
    await loadThread("a");
    expect(calls).toHaveLength(2);
    expect(result.current.threadContentLoading).toBe("thread-a");
  });
});

describe("ensureMessageContent", () => {
  const start = async (run: () => Promise<Message | null>) => {
    let promise: Promise<Message | null> = Promise.resolve(null);
    await act(async () => {
      promise = run();
      await settle();
    });
    return promise;
  };

  it("loads the stored content of a synced list row without a re-sync", async () => {
    const { calls, result } = setup();
    const row = makeMessage("a", { bodyOmitted: true });
    const promise = start(() => result.current.ensureMessageContent(row, { manual: true }));
    await act(settle);
    expect(calls.map((call) => call.url)).toEqual(["/api/accounts/acc-1/messages/a"]);
    expect(result.current.messageContentStatus).toEqual({ a: "loading" });

    await calls[0].respond({ ok: true, message: makeMessage("a", { body: "Hello" }) });
    expect((await promise)?.body).toBe("Hello");
    expect(result.current.messageContentStatus).toEqual({});
  });

  it("re-syncs a mail whose source was never downloaded and shows when that fails", async () => {
    const { calls, errors, result } = setup();
    const promise = start(() =>
      result.current.ensureMessageContent(makeMessage("a", { hasSource: false }))
    );
    await act(settle);
    expect(calls[0].url).toEndWith("/messages/a/resync");
    await calls[0].respond({}, 503);
    expect(await promise).toBeNull();
    expect(result.current.messageContentStatus).toEqual({ a: "failed" });
    expect(errors).toEqual([]);
  });

  it("replaces a hanging load and hands the new result to whoever waited for it", async () => {
    const { calls, errors, result } = setup();
    const row = makeMessage("a", { bodyOmitted: true });
    const first = start(() => result.current.ensureMessageContent(row, { manual: true }));
    await act(settle);
    const second = start(() => result.current.ensureMessageContent(row, { manual: true }));
    await act(settle);
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.messageContentStatus).toEqual({ a: "loading" });

    await calls[1].respond({ ok: true, message: makeMessage("a", { body: "Hello" }) });
    expect((await first)?.body).toBe("Hello");
    expect((await second)?.body).toBe("Hello");
    expect(errors).toEqual([]);
  });

  it("reports a load that the user started when it times out", async () => {
    jest.useFakeTimers();
    const { errors, result } = setup();
    const row = makeMessage("a", { bodyOmitted: true });
    const promise = start(() => result.current.ensureMessageContent(row, { manual: true }));
    await act(settle);
    await act(async () => {
      jest.advanceTimersByTime(MESSAGE_CONTENT_TIMEOUT_MS);
      await settle();
    });
    expect(await promise).toBeNull();
    expect(errors).toEqual([MESSAGE_CONTENT_LOAD_ERROR]);
    expect(result.current.messageContentStatus).toEqual({ a: "failed" });
  });

  it("keeps the list metadata of a row that gets its content", async () => {
    const { calls, list, result } = setup();
    const row = makeMessage("a", {
      bodyOmitted: true,
      fromEmail: "alice@example.com",
      threadSortDateValue: 5,
      groupKey: "Today"
    });
    list.set([row]);
    const promise = start(() => result.current.ensureMessageContent(row, { manual: true }));
    await act(settle);
    await calls[0].respond({ ok: true, message: makeMessage("a", { body: "Hello" }) });
    await promise;
    expect(list.get()[0]).toMatchObject({
      body: "Hello",
      fromEmail: "alice@example.com",
      threadSortDateValue: 5,
      groupKey: "Today"
    });
    expect(list.get()[0].bodyOmitted).toBeUndefined();
  });

  it("hands content the list already has to the cached thread", async () => {
    const { calls, messageById, result } = setup();
    const stale = makeMessage("a", { hasSource: false });
    act(() => result.current.upsertThreadCache("thread-a", [stale]));
    messageById.set("a", makeMessage("a", { body: "Hello" }));
    await start(() => result.current.ensureMessageContent(stale, { manual: true }));
    expect(calls).toHaveLength(0);
    expect(result.current.threadContentById["thread-a"][0].body).toBe("Hello");
  });

  it("tries a failed mail again by itself, but only after the cooldown", async () => {
    jest.useFakeTimers();
    const { calls, result } = setup();
    const load = () =>
      start(() => result.current.ensureMessageContent(makeMessage("a", { hasSource: false })));
    void load();
    await act(settle);
    jest.advanceTimersByTime(40_000);
    await calls[0].respond({}, 503);

    await load();
    expect(calls).toHaveLength(1);
    expect(result.current.messageContentStatus).toEqual({ a: "failed" });

    jest.advanceTimersByTime(30_000);
    void load();
    await act(settle);
    expect(calls).toHaveLength(2);
    expect(result.current.messageContentStatus).toEqual({ a: "loading" });
  });
});
