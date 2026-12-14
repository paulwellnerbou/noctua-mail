import { describe, expect, it } from "bun:test";
import type { Message } from "@/lib/data";
import {
  doesCachedThreadCoverMessages,
  getComposeThreadFocusMessageId,
  getInlineComposePlacement,
  getRenderedThreadMessages,
  getVisibleThreadMessages,
  needsThreadContentLoad,
  shouldMinimizeComposerForMessage
} from "./threadViewState";

function makeMessage(overrides?: Partial<Message>): Message {
  return {
    id: "m1",
    threadId: "t1",
    subject: "Subject",
    from: "alice@example.com",
    to: "bob@example.com",
    preview: "Preview",
    date: new Date(0).toISOString(),
    dateValue: 0,
    folderId: "acc:INBOX",
    accountId: "acc",
    body: "",
    ...overrides
  };
}

describe("getVisibleThreadMessages", () => {
  it("hides the autosaved draft row while inline compose is open", () => {
    const original = makeMessage({ id: "original" });
    const draft = makeMessage({ id: "draft-1", draft: true, folderId: "acc:Drafts" });

    const result = getVisibleThreadMessages({
      activeThread: [original, draft],
      showComposeInline: true,
      composeDraftId: "draft-1"
    });

    expect(result).toEqual([original]);
  });

  it("keeps the draft row visible when inline compose is not open", () => {
    const original = makeMessage({ id: "original" });
    const draft = makeMessage({ id: "draft-1", draft: true, folderId: "acc:Drafts" });

    const result = getVisibleThreadMessages({
      activeThread: [original, draft],
      showComposeInline: false,
      composeDraftId: "draft-1"
    });

    expect(result).toEqual([original, draft]);
  });

  it("keeps the thread unchanged when there is no current compose draft", () => {
    const original = makeMessage({ id: "original" });
    const draft = makeMessage({ id: "draft-1", draft: true, folderId: "acc:Drafts" });

    const result = getVisibleThreadMessages({
      activeThread: [original, draft],
      showComposeInline: true,
      composeDraftId: null
    });

    expect(result).toEqual([original, draft]);
  });
});

describe("getRenderedThreadMessages", () => {
  const original = makeMessage({ id: "original" });
  const draft = makeMessage({ id: "draft-1", draft: true, folderId: "acc:Drafts" });
  const base = {
    activeMessage: draft,
    activeThread: [original, draft],
    supportsThreads: true,
    threadContentById: { t1: [original, draft] },
    threadContentLoading: null,
    showComposeInline: false,
    composeDraftId: null
  };

  it("renders the whole thread when threads are supported", () => {
    expect(getRenderedThreadMessages(base)).toEqual([original, draft]);
  });

  it("renders only the active message when threads are off", () => {
    expect(getRenderedThreadMessages({ ...base, supportsThreads: false })).toEqual([draft]);
  });

  it("renders only the active message while the full thread is still loading", () => {
    expect(
      getRenderedThreadMessages({ ...base, threadContentById: {}, threadContentLoading: "t1" })
    ).toEqual([draft]);
  });

  it("renders nothing without an active message", () => {
    expect(getRenderedThreadMessages({ ...base, activeMessage: null })).toEqual([]);
  });

  // Editing a reply/forward draft from the Drafts folder: threads are off
  // there, but the cached thread still contains the original message.
  it("places compose at the top when the reply target is cached but not rendered", () => {
    const rendered = getRenderedThreadMessages({
      ...base,
      supportsThreads: false,
      showComposeInline: true,
      composeDraftId: "draft-1"
    });

    expect(rendered).toEqual([]);
    expect(
      getInlineComposePlacement({
        activeThread: rendered,
        showComposeInline: true,
        composeReplyMessage: original
      })
    ).toEqual({
      replyMessageInThread: false,
      showComposeAtTop: true,
      composeReplyMessageId: null
    });
  });
});

describe("getInlineComposePlacement", () => {
  it("renders inline compose beneath the reply target when that message is visible", () => {
    const original = makeMessage({ id: "original" });
    const draft = makeMessage({ id: "draft-1", draft: true, folderId: "acc:Drafts" });

    expect(
      getInlineComposePlacement({
        activeThread: [original, draft],
        showComposeInline: true,
        composeReplyMessage: original
      })
    ).toEqual({
      replyMessageInThread: true,
      showComposeAtTop: false,
      composeReplyMessageId: "original"
    });
  });

  it("keeps compose at the top when the reply target is not in the visible thread", () => {
    const original = makeMessage({ id: "original" });
    const hiddenTarget = makeMessage({ id: "hidden-target" });

    expect(
      getInlineComposePlacement({
        activeThread: [original],
        showComposeInline: true,
        composeReplyMessage: hiddenTarget
      })
    ).toEqual({
      replyMessageInThread: false,
      showComposeAtTop: true,
      composeReplyMessageId: null
    });
  });
});

describe("getComposeThreadFocusMessageId", () => {
  it("prefers the compose reply target when one exists", () => {
    expect(
      getComposeThreadFocusMessageId({
        showComposeInline: true,
        composeReplyMessage: { id: "reply-target" },
        activeMessage: { id: "active" },
        composeDraftId: "draft-1"
      })
    ).toBe("reply-target");
  });

  it("falls back to the active message, then the draft id", () => {
    expect(
      getComposeThreadFocusMessageId({
        showComposeInline: true,
        composeReplyMessage: null,
        activeMessage: { id: "active" },
        composeDraftId: "draft-1"
      })
    ).toBe("active");

    expect(
      getComposeThreadFocusMessageId({
        showComposeInline: true,
        composeReplyMessage: null,
        activeMessage: null,
        composeDraftId: "draft-1"
      })
    ).toBe("draft-1");
  });

  it("returns null when inline compose is closed", () => {
    expect(
      getComposeThreadFocusMessageId({
        showComposeInline: false,
        composeReplyMessage: { id: "reply-target" },
        activeMessage: { id: "active" },
        composeDraftId: "draft-1"
      })
    ).toBeNull();
  });
});

describe("doesCachedThreadCoverMessages", () => {
  it("returns false when the visible thread includes a newer uncached message", () => {
    const original = makeMessage({ id: "original" });
    const reply = makeMessage({ id: "reply" });

    expect(
      doesCachedThreadCoverMessages({
        activeThread: [original, reply],
        cachedThread: [original]
      })
    ).toBe(false);
  });

  it("returns true when the cached thread already includes every visible message", () => {
    const original = makeMessage({ id: "original" });
    const reply = makeMessage({ id: "reply" });

    expect(
      doesCachedThreadCoverMessages({
        activeThread: [original, reply],
        cachedThread: [reply, original]
      })
    ).toBe(true);
  });
});

describe("shouldMinimizeComposerForMessage", () => {
  const current = makeMessage({ id: "current", threadId: "t1" });
  const sibling = makeMessage({ id: "sibling", threadId: "t1" });
  const other = makeMessage({ id: "other", threadId: "t2" });
  const docked = { composeOpen: true, composeView: "inline", currentMessage: current } as const;

  it("moves a docked new mail aside for any message, the one shown before included", () => {
    for (const nextMessage of [current, sibling, other]) {
      expect(
        shouldMinimizeComposerForMessage({ ...docked, composeMode: "new", nextMessage })
      ).toBe(true);
    }
  });

  it("moves a docked reply aside only for another thread", () => {
    for (const composeMode of ["reply", "replyAll"] as const) {
      expect(
        shouldMinimizeComposerForMessage({ ...docked, composeMode, nextMessage: sibling })
      ).toBe(false);
      expect(
        shouldMinimizeComposerForMessage({ ...docked, composeMode, nextMessage: other })
      ).toBe(true);
    }
  });

  it("keeps docked modes that show the thread below the composer", () => {
    for (const composeMode of ["edit", "editAsNew", "forward"] as const) {
      expect(
        shouldMinimizeComposerForMessage({ ...docked, composeMode, nextMessage: other })
      ).toBe(false);
    }
  });

  it("moves the modal composer aside in every mode", () => {
    for (const composeMode of ["new", "reply", "edit", "forward"] as const) {
      expect(
        shouldMinimizeComposerForMessage({
          ...docked,
          composeView: "modal",
          composeMode,
          nextMessage: sibling
        })
      ).toBe(true);
    }
  });

  it("does nothing while the composer is closed or already minimized", () => {
    expect(
      shouldMinimizeComposerForMessage({
        ...docked,
        composeOpen: false,
        composeMode: "new",
        nextMessage: other
      })
    ).toBe(false);
    expect(
      shouldMinimizeComposerForMessage({
        ...docked,
        composeView: "minimized",
        composeMode: "new",
        nextMessage: other
      })
    ).toBe(false);
  });
});

describe("needsThreadContentLoad", () => {
  const open = makeMessage({ id: "open", body: "", bodyOmitted: true });
  const loaded = makeMessage({ id: "open", body: "Hello" });
  const params = { activeMessage: open, localThread: [open], supportsThreads: true };

  it("loads a thread that is not cached or does not hold the open mail", () => {
    expect(needsThreadContentLoad(params)).toBe(true);
    expect(
      needsThreadContentLoad({ ...params, cachedThread: [makeMessage({ id: "other" })] })
    ).toBe(true);
  });

  it("skips a cached thread, also when the open mail is really empty", () => {
    expect(needsThreadContentLoad({ ...params, cachedThread: [loaded] })).toBe(false);
    expect(
      needsThreadContentLoad({
        ...params,
        cachedThread: [makeMessage({ id: "open", body: "", hasSource: true })]
      })
    ).toBe(false);
  });

  it("loads again while the cached open mail lacks its content", () => {
    expect(needsThreadContentLoad({ ...params, cachedThread: [open] })).toBe(true);
    const neverDownloaded = makeMessage({
      id: "open",
      body: "",
      hasSource: false,
      mailboxPath: "INBOX",
      imapUid: 1
    });
    expect(needsThreadContentLoad({ ...params, cachedThread: [neverDownloaded] })).toBe(true);
  });

  it("loads again for a new local message only when threads are shown", () => {
    const localThread = [open, makeMessage({ id: "new" })];
    const cachedThread = [loaded];
    expect(needsThreadContentLoad({ ...params, localThread, cachedThread })).toBe(true);
    expect(
      needsThreadContentLoad({ ...params, localThread, cachedThread, supportsThreads: false })
    ).toBe(false);
  });
});

describe("getRenderedThreadMessages without a local thread", () => {
  it("keeps showing a mail from outside the list when its load failed", () => {
    const activeMessage = makeMessage({ id: "open", bodyOmitted: true });
    expect(
      getRenderedThreadMessages({
        activeMessage,
        activeThread: [],
        supportsThreads: true,
        threadContentById: {},
        threadContentLoading: null,
        showComposeInline: false,
        composeDraftId: null
      })
    ).toEqual([activeMessage]);
  });
});
