// Runs only under `bun run test:dom`, which preloads lib/testSetupDom.ts to
// register happy-dom before any component module loads.
import { describe, expect, it, mock } from "bun:test";
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { Message } from "@/lib/data";
import type { NoticeInput } from "../types";
import ComposeOrchestrator, { type ComposeMirror } from "./ComposeOrchestrator";

type ApiCall = { url: string; method: string; body?: unknown; signal?: AbortSignal | null };

type RenderComposeOptions = {
  smtpResponse?: Response | (() => Response | Promise<Response>);
  reportError?: (message: string) => void;
  readErrorMessage?: (response: Response) => Promise<string>;
  updateKeywordFlag?: (message: Message, keyword: string, value: boolean) => void | Promise<void>;
  ensureMessageContent?: (message: Message) => Promise<Message | null | undefined>;
  attachmentResponse?: () => Response | Promise<Response>;
  draftSaveResponse?: () => Response | Promise<Response>;
  pushNotice?: (notice: NoticeInput) => void;
  dismissNotice?: (noticeId: string) => void;
  sourceResponse?: () => Response | Promise<Response>;
  isDraftMessage?: () => boolean;
  refreshFolders?: () => Promise<void>;
  onComposeMirrorChange?: (mirror: ComposeMirror) => void;
  accountSignatures?: Array<{ id: string; name: string; body: string }>;
  holdDraftSaves?: boolean;
  detachedWindow?: boolean;
  onDetachedComposeOutcome?: React.ComponentProps<typeof ComposeOrchestrator>["onDetachedComposeOutcome"];
  showComposeInline?: boolean;
  showComposeModal?: boolean;
  handoffSaveLimitMs?: number;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Every caller passes a path string today, but reading `.url`/`.href` keeps the
 * stub from silently matching nothing (and the test from silently passing) if
 * one ever switches to a Request or URL — `String(new Request(...))` is
 * "[object Request]".
 */
function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

function draftMessage(overrides: Partial<Message> = {}) {
  return {
    id: "draft-open",
    accountId: "acc-test",
    folderId: "folder-drafts",
    draft: true,
    subject: "Draft",
    from: "me@example.test",
    to: "recipient@example.test",
    preview: "Text",
    date: "2026-08-14T10:00:00.000Z",
    dateValue: 1,
    body: "Text",
    xComposeFormat: "text",
    ...overrides
  } as Message;
}

/** A received mail to reply to or forward. */
function sourceMessage(overrides: Partial<Message> = {}) {
  return {
    id: "source-1",
    accountId: "acc-test",
    folderId: "folder-inbox",
    threadId: "thread-1",
    messageId: "<source-1@example.test>",
    subject: "Original",
    from: "sender@example.test",
    to: "me@example.test",
    preview: "Original body",
    date: "2026-08-14T10:00:00.000Z",
    dateValue: 1,
    body: "Original body",
    ...overrides
  } as Message;
}

type ComposeTabName = "html" | "text" | "markdown";

async function switchComposeTab(root: HTMLElement, tab: ComposeTabName) {
  await act(async () => {
    fireEvent.mouseDown(root.querySelector(`[role="tab"][id$="-trigger-${tab}"]`)!, { button: 0 });
  });
}

const composeTextBody = (root: HTMLElement) =>
  root.querySelector<HTMLTextAreaElement>("#compose-text-body");

const subjectField = (view: ReturnType<typeof renderCompose>["view"]) =>
  view.baseElement.querySelector<HTMLInputElement>("#compose-modal-subject");

/**
 * Renders the real ComposeOrchestrator with stub collaborators. Everything the
 * send path touches arrives through props, so the draft-save and SMTP calls can
 * be driven from the test without touching the network.
 */
function renderCompose(options: RenderComposeOptions = {}) {
  const calls: ApiCall[] = [];
  const draftSaveGate = deferred<void>();

  const apiFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const body = typeof init?.body === "string"
      ? JSON.parse(init.body) as unknown
      : undefined;
    calls.push({ url, method: init?.method ?? "GET", body, signal: init?.signal });

    if (url.includes("/attachments/") && options.attachmentResponse) {
      return options.attachmentResponse();
    }
    if (url.endsWith("/source") && options.sourceResponse) {
      return options.sourceResponse();
    }
    if (url.includes("/drafts/save")) {
      // Hold the save open so the pre-send flush blocks, reproducing the slow
      // IMAP APPEND the user hit.
      if (options.holdDraftSaves ?? true) await draftSaveGate.promise;
      if (options.draftSaveResponse) return options.draftSaveResponse();
      return jsonResponse({ draftId: "draft-1", message: null });
    }
    if (url.includes("/smtp/send")) {
      if (typeof options.smtpResponse === "function") {
        return options.smtpResponse();
      }
      if (options.smtpResponse) return options.smtpResponse;
      return jsonResponse({ ok: true, sentFolderId: null, sentMessageUid: null });
    }
    return jsonResponse({ ok: true });
  };

  const handleRef = React.createRef<React.ElementRef<typeof ComposeOrchestrator>>();

  const props = {
    activeAccountId: "acc-test",
    currentAccount: null,
    accountDateFormat: "locale" as const,
    defaultSignatureId: "",
    accountSignatures: options.accountSignatures ?? [],
    darkMode: false,
    activeThread: [],
    messageById: new Map(),
    viewMessage: null,
    searchScope: "folder",
    activeFolderId: "folder-inbox",
    isDraftsFolder: () => false,
    setMessages: () => {},
    setViewMessage: () => {},
    setActiveMessageId: () => {},
    suppressDraftDeleteReconcile: () => {},
    removeDraftFromUi: () => {},
    reconcileSavedDraftInUi: () => {},
    refreshFolders: options.refreshFolders ?? (async () => {}),
    refreshMailboxData: async () => {},
    pushNotice: options.pushNotice ?? (() => {}),
    dismissNotice: options.dismissNotice ?? (() => {}),
    evictThreadCache: () => {},
    updateFlagState: () => {},
    updateKeywordFlag: options.updateKeywordFlag ?? (() => {}),
    accountFolders: [],
    findSentFolder: () => null,
    syncFolderWithBackgroundRef: { current: async () => {} },
    getPreferredComposeTab: () => undefined,
    isDraftMessage: options.isDraftMessage ?? (() => false),
    ensureMessageContent: options.ensureMessageContent ?? (async () => null),
    applyRecipientSelection: (current: string) => current,
    loadRecipientOptions: async () => [],
    clearRecipientSuggestionCache: () => {},
    getComposeToken: (value: string) => value,
    formatRelativeTime: () => "just now",
    fromValue: "me@example.test",
    apiFetch,
    reportError: options.reportError ?? (() => {}),
    onComposeMirrorChange: options.onComposeMirrorChange,
    readErrorMessage: options.readErrorMessage ?? (async () => "error"),
    stripHtml: (value: string) => value,
    showComposeInline: options.showComposeInline ?? false,
    showComposeModal: options.showComposeModal ?? true,
    showComposeMinimized: false,
    detachedWindow: options.detachedWindow ?? false,
    onDetachedComposeOutcome: options.onDetachedComposeOutcome,
    handoffSaveLimitMs: options.handoffSaveLimitMs
  } as unknown as React.ComponentProps<typeof ComposeOrchestrator>;

  const view = render(
    <Theme>
      <ComposeOrchestrator ref={handleRef} {...props} />
    </Theme>
  );

  const rerender = (changed: Partial<typeof props>) =>
    view.rerender(
      <Theme>
        <ComposeOrchestrator ref={handleRef} {...props} {...changed} />
      </Theme>
    );

  const sendButton = () =>
    [...view.baseElement.querySelectorAll("button")].find((button) =>
      /^(Send|Sending\.\.\.)$/.test((button.textContent ?? "").trim())
    );

  const countSmtpSends = () => calls.filter((call) => call.url.includes("/smtp/send")).length;
  const countDraftSaves = () => calls.filter((call) => call.url.includes("/drafts/save")).length;

  return {
    view,
    props,
    rerender,
    handleRef,
    calls,
    draftSaveGate,
    sendButton,
    countSmtpSends,
    countDraftSaves
  };
}

/**
 * Shows the composer where MailClient does: the slot of the thread view exists
 * only while the composer is shown in it, and appears after the composer has
 * looked for a field to focus in the mail it opened.
 */
function ComposeHost({
  handleRef,
  composeProps
}: {
  handleRef: React.RefObject<React.ElementRef<typeof ComposeOrchestrator> | null>;
  composeProps: React.ComponentProps<typeof ComposeOrchestrator>;
}) {
  const [shown, setShown] = React.useState<{
    view: ComposeMirror["composeView"] | null;
    inlineCard: React.ReactNode;
  }>({ view: null, inlineCard: null });
  const pendingRef = React.useRef(new Set<number>());
  const showMirror = React.useCallback(
    (mirror: ComposeMirror) => {
      const next = {
        view: mirror.composeOpen ? mirror.composeView : null,
        inlineCard: handleRef.current?.renderInlineCard() ?? null
      };
      const timer = window.setTimeout(() => {
        pendingRef.current.delete(timer);
        setShown(next);
      }, 20);
      pendingRef.current.add(timer);
    },
    [handleRef]
  );
  React.useEffect(() => {
    const pending = pendingRef.current;
    return () => pending.forEach((timer) => window.clearTimeout(timer));
  }, []);
  return (
    <Theme>
      <ComposeOrchestrator
        ref={handleRef}
        {...composeProps}
        onComposeMirrorChange={showMirror}
        showComposeInline={shown.view === "inline"}
        showComposeModal={shown.view === "modal"}
      />
      {shown.view === "inline" && shown.inlineCard}
    </Theme>
  );
}

describe("send while a draft save is still in flight", () => {
  it("sends once when Send is clicked repeatedly during the pre-send draft flush", async () => {
    const { view, handleRef, draftSaveGate, sendButton, countSmtpSends, countDraftSaves } =
      renderCompose();

    await act(async () => {
      handleRef.current?.openCompose("new");
    });

    // Typing marks the compose dirty, which schedules the debounced auto-save.
    const toField = view.baseElement.querySelector<HTMLInputElement>("#compose-modal-to");
    expect(toField).not.toBeNull();
    await act(async () => {
      fireEvent.change(toField!, { target: { value: "someone@example.test" } });
    });

    // Wait for the auto-save to actually be in flight; it now blocks on the gate.
    await waitFor(() => expect(countDraftSaves()).toBe(1), { timeout: 5000 });

    // The frustrated-user sequence: the button looks unresponsive because the
    // flush is blocked, so it gets clicked three times.
    const labels: Array<{ label: string; disabled: boolean }> = [];
    for (let click = 0; click < 3; click += 1) {
      const button = sendButton();
      expect(button).toBeDefined();
      labels.push({
        label: (button!.textContent ?? "").trim(),
        disabled: (button as HTMLButtonElement).disabled
      });
      await act(async () => {
        fireEvent.click(button!);
      });
    }

    // Let the draft save settle so the flush completes and the send proceeds.
    await act(async () => {
      draftSaveGate.resolve();
    });

    // Settle on observable state rather than a delay: the handler clears
    // `sendingMail` in its finally, so an enabled button means the send ran to
    // completion. Any duplicate handler was parked on the same gate and calls
    // apiFetch well before it finishes, so its call is already counted here.
    await waitFor(
      () => {
        const button = sendButton();
        expect(button).toBeDefined();
        expect((button as HTMLButtonElement).disabled).toBe(false);
      },
      { timeout: 5000 }
    );

    // The bug: every click that landed during the flush sent its own copy.
    expect(countSmtpSends()).toBe(1);

    // The UX symptom behind it: the button kept reading "Send" and stayed
    // clickable for the whole flush, so it looked unresponsive.
    expect(labels[0]).toEqual({ label: "Send", disabled: false });
    expect(labels[1]).toEqual({ label: "Sending...", disabled: true });
    expect(labels[2]).toEqual({ label: "Sending...", disabled: true });

    cleanup();
  }, 20000);

  it("surfaces an SMTP timeout and re-enables Send after the request fails", async () => {
    const errors: string[] = [];
    const timeoutMessage =
      "Timed out while connecting to the outgoing mail server. Check the SMTP server and firewall settings, then try again.";
    const { view, handleRef, draftSaveGate, sendButton, countSmtpSends } = renderCompose({
      smtpResponse: new Response(
        JSON.stringify({
          ok: false,
          message: timeoutMessage,
          code: "smtp_connection_timeout"
        }),
        { status: 504, headers: { "Content-Type": "application/json" } }
      ),
      reportError: (message) => errors.push(message),
      readErrorMessage: async (response) => {
        const body = (await response.json()) as { message?: string };
        return body.message ?? `Request failed (${response.status})`;
      }
    });

    await act(async () => {
      handleRef.current?.openCompose("new");
    });

    const toField = view.baseElement.querySelector<HTMLInputElement>("#compose-modal-to");
    expect(toField).not.toBeNull();
    await act(async () => {
      fireEvent.change(toField!, { target: { value: "someone@example.test" } });
    });
    await act(async () => {
      fireEvent.click(sendButton()!);
    });

    await act(async () => {
      draftSaveGate.resolve();
    });

    await waitFor(() => expect(errors).toEqual([timeoutMessage]), { timeout: 5000 });
    expect(countSmtpSends()).toBe(1);
    expect((sendButton()?.textContent ?? "").trim()).toBe("Send");
    expect((sendButton() as HTMLButtonElement).disabled).toBe(false);

    cleanup();
  }, 20000);
});

describe("detached compose semantics", () => {
  it("renders the existing inline compose card without the modal header", async () => {
    const { view, props, handleRef } = renderCompose({
      detachedWindow: true,
      showComposeInline: true,
      showComposeModal: false
    });
    const inlineCard = handleRef.current?.renderInlineCard();
    view.rerender(
      <Theme>
        <ComposeOrchestrator ref={handleRef} {...props} />
        {inlineCard}
      </Theme>
    );

    await act(async () => {
      await handleRef.current?.openDetachedCompose(null, {
        mode: "new",
        sourceMessage: null
      });
    });

    await waitFor(() => {
      expect(view.baseElement.querySelector("#compose-inline-to")).not.toBeNull();
    });
    expect(view.baseElement.querySelector("#compose-modal-to")).toBeNull();
    expect(view.getByText("New message")).toBeTruthy();
    expect(view.queryByLabelText("Close composer")).toBeNull();
    expect(view.queryByLabelText("Open composer in new window")).toBeNull();
    expect(view.getByLabelText("Open in modal")).toBeTruthy();

    cleanup();
  });

  it("retains forward metadata when a saved handoff is reopened", async () => {
    const forwardedFlags: Array<{ messageId: string; keyword: string; value: boolean }> = [];
    const { view, handleRef, calls, sendButton } = renderCompose({
      updateKeywordFlag: (message, keyword, value) => {
        forwardedFlags.push({ messageId: message.id, keyword, value });
      }
    });
    const source = sourceMessage();
    const draft = draftMessage({
      ...source,
      id: "draft-forward-1",
      folderId: "folder-drafts",
      to: "recipient@example.test",
      subject: "Fwd: Original",
      body: "Forwarded note",
      xForwardedMessageId: source.messageId
    });

    await act(async () => {
      await handleRef.current?.openDetachedCompose(draft, {
        mode: "forward",
        sourceMessage: source
      });
    });
    await act(async () => {
      fireEvent.click(sendButton()!);
    });

    await waitFor(() => {
      expect(calls.filter((call) => call.url.includes("/smtp/send"))).toHaveLength(1);
    });
    const smtpCall = calls.find((call) => call.url.includes("/smtp/send"));
    expect(smtpCall?.body).toMatchObject({
      to: "recipient@example.test",
      xForwardedMessageId: "<source-1@example.test>"
    });
    expect(forwardedFlags).toEqual([
      { messageId: "source-1", keyword: "$Forwarded", value: true }
    ]);

    cleanup();
  });
});

describe("sending from a detached window", () => {
  it("keeps the mail in view until the window closes, and leaves the notice to the main window", async () => {
    const closed = mock(() => {});
    const originalClose = window.close;
    window.close = closed;
    try {
      const flagUpdated = deferred<void>();
      const notices: NoticeInput[] = [];
      const outcomes: unknown[][] = [];
      let folderRefreshes = 0;
      let composeOpen = false;
      const { view, handleRef, sendButton, countSmtpSends } = renderCompose({
        detachedWindow: true,
        updateKeywordFlag: () => flagUpdated.promise,
        pushNotice: (notice) => notices.push(notice),
        refreshFolders: async () => {
          folderRefreshes += 1;
        },
        onComposeMirrorChange: (mirror) => {
          composeOpen = mirror.composeOpen;
        },
        onDetachedComposeOutcome: (...outcome) => outcomes.push(outcome),
        smtpResponse: () =>
          jsonResponse({ ok: true, sentFolderId: null, sentMessageUid: 7, inviteWarning: "Not saved" })
      });
      const source = sourceMessage();
      await act(async () => {
        await handleRef.current?.openDetachedCompose(
          draftMessage({ subject: "Fwd: Original", xForwardedMessageId: source.messageId }),
          { mode: "forward", sourceMessage: source }
        );
      });
      await act(async () => {
        fireEvent.click(sendButton()!);
      });

      await waitFor(() => expect(countSmtpSends()).toBe(1));
      expect(subjectField(view)?.value).toBe("Fwd: Original");
      expect(composeOpen).toBe(true);
      expect(sendButton()?.textContent?.trim()).toBe("Sending...");
      expect(closed).not.toHaveBeenCalled();

      await act(async () => {
        flagUpdated.resolve();
      });
      await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
      expect(outcomes).toEqual([
        [
          "sent",
          "draft-open",
          [
            { type: "success", title: "Email sent.", description: "Fwd: Original" },
            { type: "warning", title: "Invitation email sent", description: "Not saved" }
          ]
        ]
      ]);
      expect(notices).toEqual([]);
      expect(folderRefreshes).toBe(0);
      expect(composeOpen).toBe(false);
    } finally {
      window.close = originalClose;
      cleanup();
    }
  });
});

describe("forwarding a mail with a large attachment", () => {
  const source = sourceMessage({
    id: "source-big",
    threadId: "thread-big",
    messageId: "<source-big@example.test>",
    subject: "Big file",
    preview: "See attached",
    body: "See attached",
    attachments: [
      {
        id: "att-big",
        filename: "big.pdf",
        contentType: "application/pdf",
        size: 25_000_000,
        inline: false
      }
    ]
  });

  const attachmentFetches = (calls: ApiCall[]) =>
    calls.filter((call) => call.url.includes("/attachments/att-big"));
  // Plain snapshot rather than the element: a failed matcher on a DOM node
  // makes bun pretty-print the whole happy-dom graph, which stalls `waitFor`.
  const sendState = (root: HTMLElement) => {
    const button = [...root.querySelectorAll("button")].find((candidate) =>
      /^(Send|Loading attachments…)$/.test((candidate.textContent ?? "").trim())
    );
    return button
      ? { label: (button.textContent ?? "").trim(), disabled: button.disabled }
      : null;
  };

  it("opens at once, blocks Send and auto-save until the bytes arrive, then saves them", async () => {
    const download = deferred<Response>();
    const { view, handleRef, calls, countDraftSaves } = renderCompose({
      attachmentResponse: () => download.promise,
      holdDraftSaves: false
    });

    // Three impatient clicks while the first open is still initializing.
    await act(async () => {
      handleRef.current?.openCompose("forward", source);
      handleRef.current?.openCompose("forward", source);
      handleRef.current?.openCompose("forward", source);
    });

    const toField = view.baseElement.querySelector<HTMLInputElement>("#compose-modal-to");
    expect(toField).not.toBeNull();
    expect(attachmentFetches(calls)).toHaveLength(1);
    expect(view.getByText(/Loading…/)).toBeTruthy();
    expect(sendState(view.baseElement)).toEqual({
      label: "Loading attachments…",
      disabled: true
    });

    await act(async () => {
      fireEvent.change(toField!, { target: { value: "someone@example.test" } });
    });
    // Longer than the auto-save debounce: a save here would store a draft
    // without the file.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    });
    expect(countDraftSaves()).toBe(0);

    await act(async () => {
      download.resolve(new Response(new Blob(["%PDF"], { type: "application/pdf" })));
    });

    await waitFor(() => {
      expect(sendState(view.baseElement)).toEqual({ label: "Send", disabled: false });
    });
    await waitFor(() => expect(countDraftSaves()).toBe(1), { timeout: 5000 });
    const saved = calls.find((call) => call.url.includes("/drafts/save"))?.body as {
      attachments?: Array<{ id: string; dataUrl?: string; loadStatus?: string }>;
    };
    expect(saved.attachments).toHaveLength(1);
    expect(saved.attachments?.[0]?.dataUrl).toMatch(/^data:application\/pdf;base64,/);
    expect(saved.attachments?.[0]?.loadStatus).toBeUndefined();

    cleanup();
  }, 20000);

  it("goes on downloading when a draft opened meanwhile cannot be loaded", async () => {
    const download = deferred<Response>();
    const { view, handleRef } = renderCompose({
      attachmentResponse: () => download.promise,
      ensureMessageContent: async () => null
    });
    await act(async () => {
      await handleRef.current?.openCompose("forward", source);
    });
    await act(async () => {
      await handleRef.current?.openCompose("edit", draftMessage({ body: "", bodyOmitted: true }));
    });
    expect(subjectField(view)?.value).toBe("Fwd: Big file");

    await act(async () => {
      download.resolve(new Response(new Blob(["%PDF"], { type: "application/pdf" })));
    });
    await waitFor(() => {
      expect(sendState(view.baseElement)).toEqual({ label: "Send", disabled: false });
    });

    cleanup();
  }, 20000);

  it("aborts the download on Cancel and never saves a draft", async () => {
    const download = deferred<Response>();
    const { view, handleRef, calls, countDraftSaves } = renderCompose({
      attachmentResponse: () => download.promise,
      holdDraftSaves: false
    });

    await act(async () => {
      await handleRef.current?.openCompose("forward", source);
    });
    const [fetchCall] = attachmentFetches(calls);
    expect(fetchCall?.signal?.aborted).toBe(false);

    await act(async () => {
      fireEvent.click(view.getByText("Cancel"));
    });
    expect(fetchCall?.signal?.aborted).toBe(true);

    await act(async () => {
      download.resolve(new Response(new Blob(["%PDF"], { type: "application/pdf" })));
      await new Promise((resolve) => setTimeout(resolve, 2500));
    });
    expect(countDraftSaves()).toBe(0);

    cleanup();
  }, 20000);

  it("keeps Send blocked after a failed download until it is retried", async () => {
    const errors: string[] = [];
    let attempts = 0;
    const { view, handleRef } = renderCompose({
      attachmentResponse: () => {
        attempts += 1;
        return attempts === 1
          ? new Response("nope", { status: 502 })
          : new Response(new Blob(["%PDF"], { type: "application/pdf" }));
      },
      reportError: (message) => errors.push(message)
    });

    await act(async () => {
      await handleRef.current?.openCompose("forward", source);
    });
    await waitFor(() => expect(view.getByText(/Failed to load/)).toBeTruthy());
    expect(sendState(view.baseElement)).toEqual({ label: "Send", disabled: true });

    await act(async () => {
      fireEvent.click(view.getByLabelText("Retry loading attachment: big.pdf"));
    });
    await waitFor(() => {
      expect(sendState(view.baseElement)).toEqual({ label: "Send", disabled: false });
    });
    expect(view.queryByText(/Failed to load/)).toBeNull();
    expect(errors).toEqual([]);

    cleanup();
  }, 20000);
});

describe("starting a mail while another is being written", () => {
  // Its text is still to be fetched when a reply to it is started.
  const unloadedSource = sourceMessage({
    id: "source-unloaded",
    threadId: "thread-unloaded",
    messageId: "<source-unloaded@example.test>",
    preview: "",
    body: ""
  });

  async function writeMail(rendered: ReturnType<typeof renderCompose>, subject: string) {
    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await act(async () => {
      fireEvent.change(subjectField(rendered.view)!, { target: { value: subject } });
    });
  }

  it("saves the open mail as a draft before the new one takes its place", async () => {
    const notices: NoticeInput[] = [];
    const rendered = renderCompose({ holdDraftSaves: false, pushNotice: (notice) => notices.push(notice) });
    await writeMail(rendered, "First mail");

    // Before the debounced auto-save has run.
    expect(rendered.countDraftSaves()).toBe(0);
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, {
        to: "second@example.test",
        subject: "Second mail"
      });
    });

    const saves = rendered.calls.filter((call) => call.url.includes("/drafts/save"));
    expect(saves).toHaveLength(1);
    expect(saves[0].body).toMatchObject({ subject: "First mail" });
    expect(subjectField(rendered.view)?.value).toBe("Second mail");
    expect(notices).toEqual([{ type: "info", title: "Saved to Drafts", description: "First mail" }]);

    cleanup();
  }, 20000);

  it("keeps the open mail when it cannot be saved", async () => {
    const errors: string[] = [];
    const rendered = renderCompose({
      holdDraftSaves: false,
      draftSaveResponse: () => new Response(JSON.stringify({ ok: false }), { status: 503 }),
      reportError: (message) => errors.push(message)
    });
    await writeMail(rendered, "First mail");

    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });

    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(errors).toContain("The mail you are writing could not be saved, so it stays open.");

    cleanup();
  }, 20000);

  it("replaces a mail nothing was written in without saving it", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });

    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });

    expect(rendered.countDraftSaves()).toBe(0);
    expect(subjectField(rendered.view)?.value).toBe("Second mail");

    // Longer than the auto-save debounce: nothing was written in the second
    // mail either, so it is no draft yet.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    });
    expect(rendered.countDraftSaves()).toBe(0);

    cleanup();
  }, 20000);

  it("takes no input while the open mail is saved, and saves it once for every mail started meanwhile", async () => {
    const notices: NoticeInput[] = [];
    // Draft saves are held until the gate opens.
    const rendered = renderCompose({ pushNotice: (notice) => notices.push(notice) });
    const takesNoInput = () => Boolean(subjectField(rendered.view)?.closest("[inert]"));
    await writeMail(rendered, "First mail");
    expect(takesNoInput()).toBe(false);

    await act(async () => {
      void rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    await waitFor(() => expect(rendered.countDraftSaves()).toBe(1));
    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(takesNoInput()).toBe(true);

    await act(async () => {
      void rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Third mail" });
    });
    await act(async () => {
      rendered.draftSaveGate.resolve();
    });

    await waitFor(() => expect(subjectField(rendered.view)?.value).toBe("Third mail"));
    expect(rendered.countDraftSaves()).toBe(1);
    expect(notices).toEqual([{ type: "info", title: "Saved to Drafts", description: "First mail" }]);
    expect(takesNoInput()).toBe(false);

    cleanup();
  }, 20000);


  it("takes no input and is not sent while the mail that takes its place loads", async () => {
    const content = deferred<Message>();
    let contentRequests = 0;
    const mirrors: ComposeMirror[] = [];
    const rendered = renderCompose({
      holdDraftSaves: false,
      ensureMessageContent: () => {
        contentRequests += 1;
        return content.promise;
      },
      onComposeMirrorChange: (mirror) => mirrors.push(mirror)
    });
    const takesNoInput = () => Boolean(subjectField(rendered.view)?.closest("[inert]"));
    await writeMail(rendered, "First mail");
    await act(async () => {
      fireEvent.change(rendered.view.baseElement.querySelector("#compose-modal-to")!, {
        target: { value: "someone@example.test" }
      });
    });

    await act(async () => {
      void rendered.handleRef.current?.openCompose("reply", unloadedSource);
    });
    // The first mail is saved by now, the reply's text is still on its way.
    await waitFor(() => expect(contentRequests).toBe(1));
    expect(rendered.countDraftSaves()).toBe(1);
    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(takesNoInput()).toBe(true);
    expect(mirrors.at(-1)?.handingOver).toBe(true);
    await act(async () => {
      fireEvent.click(rendered.sendButton()!);
    });
    expect(rendered.countSmtpSends()).toBe(0);

    await act(async () => {
      content.resolve({ ...unloadedSource, body: "Original text" });
    });
    await waitFor(() => expect(subjectField(rendered.view)?.value).toBe("Re: Original"));
    expect(takesNoInput()).toBe(false);
    expect(mirrors.at(-1)?.handingOver).toBe(false);
    expect(rendered.countSmtpSends()).toBe(0);

    cleanup();
  }, 20000);

  it("takes input again when another mail takes the place of the one still loading", async () => {
    const content = deferred<Message>();
    let contentRequests = 0;
    const rendered = renderCompose({
      holdDraftSaves: false,
      ensureMessageContent: () => {
        contentRequests += 1;
        return content.promise;
      }
    });
    const takesNoInput = () => Boolean(subjectField(rendered.view)?.closest("[inert]"));
    await writeMail(rendered, "First mail");
    await act(async () => {
      void rendered.handleRef.current?.openCompose("reply", unloadedSource);
    });
    await waitFor(() => expect(contentRequests).toBe(1));
    expect(takesNoInput()).toBe(true);

    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, {
        to: "someone@example.test",
        subject: "Second mail"
      });
    });
    expect(subjectField(rendered.view)?.value).toBe("Second mail");
    expect(takesNoInput()).toBe(false);
    await act(async () => {
      fireEvent.click(rendered.sendButton()!);
    });
    await waitFor(() => expect(rendered.countSmtpSends()).toBe(1));

    // The reply's text arrives after all and opens nothing.
    await act(async () => {
      content.resolve({ ...unloadedSource, body: "Original text" });
    });
    expect(subjectField(rendered.view)?.value ?? "").not.toBe("Re: Original");
    expect(takesNoInput()).toBe(false);

    cleanup();
  }, 20000);

  it("takes input again when its save gets no answer", async () => {
    const errors: string[] = [];
    // Draft saves are held until the gate opens.
    const rendered = renderCompose({
      handoffSaveLimitMs: 50,
      reportError: (message) => errors.push(message)
    });
    const takesNoInput = () => Boolean(subjectField(rendered.view)?.closest("[inert]"));
    await writeMail(rendered, "First mail");

    await act(async () => {
      void rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    await waitFor(() =>
      expect(errors).toEqual(["The mail you are writing could not be saved, so it stays open."])
    );
    expect(rendered.countDraftSaves()).toBe(1);
    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(takesNoInput()).toBe(false);

    // The save is answered after all, and the next try opens the mail.
    await act(async () => {
      rendered.draftSaveGate.resolve();
    });
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    expect(subjectField(rendered.view)?.value).toBe("Second mail");
    expect(errors).toHaveLength(1);

    cleanup();
  }, 20000);

  it("waits for a save that only uploads slowly", async () => {
    const errors: string[] = [];
    const rendered = renderCompose({
      holdDraftSaves: false,
      handoffSaveLimitMs: 50,
      // Later than the limit alone allows.
      draftSaveResponse: async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return jsonResponse({ draftId: "draft-1", message: null });
      },
      reportError: (message) => errors.push(message)
    });
    const root = rendered.view.baseElement;
    await writeMail(rendered, "First mail");
    await switchComposeTab(root, "text");
    // 200 kB to upload: two seconds more at the rate the limit assumes.
    await act(async () => {
      fireEvent.change(composeTextBody(root)!, { target: { value: "a".repeat(200_000) } });
    });

    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    expect(errors).toEqual([]);
    expect(subjectField(rendered.view)?.value).toBe("Second mail");

    cleanup();
  }, 20000);

  it("is uploaded once when it is handed over again while its save still runs", async () => {
    const errors: string[] = [];
    // Draft saves are held until the gate opens.
    const rendered = renderCompose({
      handoffSaveLimitMs: 200,
      reportError: (message) => errors.push(message)
    });
    await writeMail(rendered, "First mail");
    await act(async () => {
      void rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    await waitFor(() => expect(errors).toHaveLength(1));

    await act(async () => {
      const opened = rendered.handleRef.current?.openCompose("new", undefined, false, {
        subject: "Second mail"
      });
      rendered.draftSaveGate.resolve();
      await opened;
    });
    expect(subjectField(rendered.view)?.value).toBe("Second mail");
    expect(rendered.countDraftSaves()).toBe(1);
    expect(errors).toHaveLength(1);

    cleanup();
  }, 20000);

  it("is not closed by a click beside it while it is saved", async () => {
    const mirrors: ComposeMirror[] = [];
    // Draft saves are held until the gate opens.
    const rendered = renderCompose({ onComposeMirrorChange: (mirror) => mirrors.push(mirror) });
    await writeMail(rendered, "First mail");
    await act(async () => {
      void rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    await waitFor(() => expect(rendered.countDraftSaves()).toBe(1));

    await act(async () => {
      fireEvent.click(rendered.view.baseElement.querySelector(".modal-backdrop")!);
    });
    expect(mirrors.at(-1)?.composeOpen).toBe(true);

    await act(async () => {
      rendered.draftSaveGate.resolve();
    });
    await waitFor(() => expect(subjectField(rendered.view)?.value).toBe("Second mail"));
    expect(mirrors.at(-1)?.composeOpen).toBe(true);

    cleanup();
  }, 20000);

  it("gets the focus back when it takes input again", async () => {
    const saves = [deferred<Response>(), deferred<Response>()];
    let started = 0;
    // Shown in the thread view, where a mail that is opened always starts.
    const rendered = renderCompose({
      holdDraftSaves: false,
      draftSaveResponse: () => saves[started++].promise,
      showComposeInline: true,
      showComposeModal: false
    });
    rendered.view.rerender(
      <Theme>
        <ComposeOrchestrator ref={rendered.handleRef} {...rendered.props} />
        {rendered.handleRef.current?.renderInlineCard()}
      </Theme>
    );
    const subject = () =>
      rendered.view.baseElement.querySelector<HTMLInputElement>("#compose-inline-subject");
    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await waitFor(() => expect(subject()).not.toBeNull());
    await act(async () => {
      fireEvent.change(subject()!, { target: { value: "First mail" } });
    });
    const field = subject()!;
    const startSecondMail = async () => {
      field.focus();
      await act(async () => {
        void rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
      });
      // What a browser does with the focus of a field that takes no input.
      field.blur();
    };

    await startSecondMail();
    await waitFor(() => expect(started).toBe(1));
    await act(async () => {
      saves[0].resolve(new Response(JSON.stringify({ ok: false }), { status: 503 }));
    });
    // The first mail stays, and so does the field the focus was in.
    await waitFor(() => expect(document.activeElement === field).toBe(true));

    await startSecondMail();
    await waitFor(() => expect(started).toBe(2));
    await act(async () => {
      saves[1].resolve(jsonResponse({ draftId: "draft-1", message: null }));
    });
    await waitFor(() => expect(subject()?.value).toBe("Second mail"));
    // The second mail has fields of its own.
    expect(field.isConnected).toBe(false);
    const firstField = subject()!.closest("article")!.querySelector("input");
    await waitFor(() => expect(document.activeElement === firstField).toBe(true));

    cleanup();
  }, 20000);

  it("gives the focus to the mail that takes the place of one shown in the modal", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    rendered.view.rerender(<ComposeHost handleRef={rendered.handleRef} composeProps={rendered.props} />);
    const root = rendered.view.baseElement;
    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await act(async () => {
      rendered.handleRef.current?.setComposeView("modal");
    });
    await waitFor(() => expect(subjectField(rendered.view)).not.toBeNull());
    await act(async () => {
      fireEvent.change(subjectField(rendered.view)!, { target: { value: "First mail" } });
    });
    const field = subjectField(rendered.view)!;
    field.focus();

    await act(async () => {
      void rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    // What a browser does with the focus of a field that takes no input.
    field.blur();

    const inlineSubject = () => root.querySelector<HTMLInputElement>("#compose-inline-subject");
    await waitFor(() => expect(inlineSubject()?.value).toBe("Second mail"));
    const firstField = inlineSubject()!.closest("article")!.querySelector("input");
    await waitFor(() => expect(document.activeElement === firstField).toBe(true));

    cleanup();
  }, 20000);

  it("leaves a mail that is being sent in its place", async () => {
    const notices: NoticeInput[] = [];
    const sent = deferred<Response>();
    const rendered = renderCompose({
      holdDraftSaves: false,
      smtpResponse: () => sent.promise,
      pushNotice: (notice) => notices.push(notice)
    });
    await writeMail(rendered, "First mail");
    await act(async () => {
      fireEvent.change(rendered.view.baseElement.querySelector("#compose-modal-to")!, {
        target: { value: "someone@example.test" }
      });
    });
    await act(async () => {
      fireEvent.click(rendered.sendButton()!);
    });
    await waitFor(() => expect(rendered.countSmtpSends()).toBe(1));

    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });

    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(notices).toEqual([
      {
        type: "info",
        title: "The mail you are writing is still being sent",
        description: "Try again in a moment."
      }
    ]);

    await act(async () => {
      sent.resolve(jsonResponse({ ok: true, sentFolderId: null, sentMessageUid: null }));
    });
    await waitFor(() =>
      expect(notices.map((notice) => notice.title)).toEqual([
        "The mail you are writing is still being sent",
        "Email sent."
      ])
    );
    expect(rendered.countDraftSaves()).toBe(0);

    cleanup();
  }, 20000);


  it("lets a mail started after a send be replaced while the send still tidies up", async () => {
    const notices: NoticeInput[] = [];
    const foldersRefreshed = deferred<void>();
    let folderRefreshes = 0;
    const rendered = renderCompose({
      holdDraftSaves: false,
      refreshFolders: () => {
        folderRefreshes += 1;
        return foldersRefreshed.promise;
      },
      pushNotice: (notice) => notices.push(notice)
    });
    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await act(async () => {
      fireEvent.change(rendered.view.baseElement.querySelector("#compose-modal-to")!, {
        target: { value: "someone@example.test" }
      });
    });
    await act(async () => {
      fireEvent.click(rendered.sendButton()!);
    });
    // The mail is sent and closed; the send now waits for the folder list.
    await waitFor(() => expect(folderRefreshes).toBeGreaterThan(0));
    expect(rendered.countSmtpSends()).toBe(1);

    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Second mail" });
    });
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new", undefined, false, { subject: "Third mail" });
    });

    expect(subjectField(rendered.view)?.value).toBe("Third mail");
    expect(notices).toEqual([]);

    await act(async () => {
      foldersRefreshed.resolve();
    });
    await waitFor(() => expect(notices.map((notice) => notice.title)).toEqual(["Email sent."]));

    cleanup();
  }, 20000);

  it("does not get the text typed in the mail before it", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    const root = rendered.view.baseElement;
    const emptyDraft = draftMessage({ id: "draft-empty", subject: "Empty", preview: "", body: "" });
    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await switchComposeTab(root, "text");
    // The second change reaches the state only after a pause in typing.
    await act(async () => {
      fireEvent.change(composeTextBody(root)!, { target: { value: "Hello" } });
      fireEvent.change(composeTextBody(root)!, { target: { value: "Hello there" } });
    });

    await act(async () => {
      await rendered.handleRef.current?.openCompose("edit", emptyDraft);
    });
    await waitFor(() => expect(subjectField(rendered.view)?.value).toBe("Empty"));
    expect(composeTextBody(root)?.value).toBe("");
    // Longer than that pause.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    });
    await act(async () => {
      fireEvent.click(rendered.sendButton()!);
    });
    await waitFor(() => expect(rendered.countSmtpSends()).toBe(1));
    const sent = rendered.calls.find((call) => call.url.includes("/smtp/send"))?.body;
    expect(JSON.stringify(sent)).not.toContain("Hello");

    cleanup();
  }, 20000);

  it("does not send text that was just deleted in the Text tab", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    const root = rendered.view.baseElement;
    await act(async () => {
      rendered.handleRef.current?.openCompose("new", undefined, false, {
        to: "someone@example.test",
        subject: "First mail"
      });
    });
    await switchComposeTab(root, "text");
    // The second change reaches the state only after a pause in typing.
    await act(async () => {
      fireEvent.change(composeTextBody(root)!, { target: { value: "Not meant to be sent" } });
      fireEvent.change(composeTextBody(root)!, { target: { value: "" } });
    });

    await act(async () => {
      fireEvent.click(rendered.sendButton()!);
    });
    await waitFor(() => expect(rendered.countSmtpSends()).toBe(1));
    const sent = rendered.calls.find((call) => call.url.includes("/smtp/send"))?.body;
    expect(JSON.stringify(sent)).not.toContain("Not meant");

    cleanup();
  }, 20000);

  it("does not bring text back that was just deleted in the Text tab when the tab is left", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    const root = rendered.view.baseElement;
    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await switchComposeTab(root, "text");
    await act(async () => {
      fireEvent.change(composeTextBody(root)!, { target: { value: "Not meant to stay" } });
      fireEvent.change(composeTextBody(root)!, { target: { value: "" } });
    });

    await switchComposeTab(root, "html");
    await waitFor(() => expect(root.querySelector('[contenteditable="true"]')).not.toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(root.querySelector('[contenteditable="true"]')?.textContent).toBe("");
    await switchComposeTab(root, "text");
    expect(composeTextBody(root)?.value).toBe("");

    cleanup();
  }, 20000);

  it("keeps the open draft as it is when it is opened for editing again", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    const draft = draftMessage();
    await act(async () => {
      await rendered.handleRef.current?.openCompose("edit", draft);
    });
    await act(async () => {
      fireEvent.change(subjectField(rendered.view)!, { target: { value: "Draft, changed" } });
    });

    await act(async () => {
      await rendered.handleRef.current?.openCompose("edit", draft);
    });

    expect(rendered.countDraftSaves()).toBe(0);
    expect(subjectField(rendered.view)?.value).toBe("Draft, changed");

    cleanup();
  }, 20000);
});

describe("leaving the open mail for another account", () => {
  async function writeMail(rendered: ReturnType<typeof renderCompose>) {
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new");
    });
    await act(async () => {
      fireEvent.change(subjectField(rendered.view)!, { target: { value: "First mail" } });
    });
  }
  const leave = async (rendered: ReturnType<typeof renderCompose>) => {
    let release: (() => void) | null | undefined;
    await act(async () => {
      release = await rendered.handleRef.current?.leaveOpenMail();
    });
    return release;
  };
  const takesNoInput = (rendered: ReturnType<typeof renderCompose>) =>
    Boolean(subjectField(rendered.view)?.closest("[inert]"));

  it("saves what was typed since the last auto-save, then takes no input until it is released", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    await writeMail(rendered);
    expect(rendered.countDraftSaves()).toBe(0);

    const release = await leave(rendered);

    const saves = rendered.calls.filter((call) => call.url.includes("/drafts/save"));
    expect(saves).toHaveLength(1);
    expect(saves[0].url).toContain("acc-test");
    expect(saves[0].body).toMatchObject({ subject: "First mail" });
    expect(takesNoInput(rendered)).toBe(true);

    await act(async () => release?.());
    expect(takesNoInput(rendered)).toBe(false);

    cleanup();
  }, 20000);

  it("stays when it cannot be saved", async () => {
    const errors: string[] = [];
    const rendered = renderCompose({
      holdDraftSaves: false,
      draftSaveResponse: () => new Response(JSON.stringify({ ok: false }), { status: 503 }),
      reportError: (message) => errors.push(message)
    });
    await writeMail(rendered);

    expect(await leave(rendered)).toBeNull();
    expect(errors).toContain("The mail you are writing could not be saved, so it stays open.");
    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(takesNoInput(rendered)).toBe(false);

    cleanup();
  }, 20000);

  it("stays while it is sent: a failed send leaves the text only in the composer", async () => {
    const notices: NoticeInput[] = [];
    const smtp = deferred<Response>();
    const rendered = renderCompose({
      holdDraftSaves: false,
      smtpResponse: () => smtp.promise,
      pushNotice: (notice) => notices.push(notice)
    });
    await writeMail(rendered);
    await act(async () => {
      fireEvent.change(rendered.view.baseElement.querySelector("#compose-modal-to")!, {
        target: { value: "someone@example.test" }
      });
    });
    await act(async () => {
      fireEvent.click(rendered.sendButton()!);
    });

    expect(await leave(rendered)).toBeNull();
    expect(notices.map((notice) => notice.title)).toEqual([
      "The mail you are writing is still being sent"
    ]);

    await act(async () => {
      smtp.resolve(new Response("{}", { status: 503 }));
    });
    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(await leave(rendered)).toBeFunction();

    cleanup();
  }, 20000);

  it("saves the last words typed in the text tab before it was minimized", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    const root = rendered.view.baseElement;
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new");
    });
    await switchComposeTab(root, "text");
    // The first change reaches the state at once, the next one after a pause.
    for (const value of ["First", "First and last words"]) {
      await act(async () => {
        fireEvent.change(composeTextBody(root)!, { target: { value } });
      });
    }
    await act(async () => {
      rendered.handleRef.current?.setComposeView("minimized");
      rendered.rerender({ showComposeModal: false, showComposeMinimized: true });
    });
    expect(composeTextBody(root)).toBeNull();

    expect(await leave(rendered)).toBeFunction();
    const saves = rendered.calls.filter((call) => call.url.includes("/drafts/save"));
    expect(saves.map((save) => save.body)).toMatchObject([{ text: "First and last words" }]);

    cleanup();
  }, 20000);

  it("shows the last words typed in the text tab after it moved to the modal", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    rendered.view.rerender(<ComposeHost handleRef={rendered.handleRef} composeProps={rendered.props} />);
    const root = rendered.view.baseElement;
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new");
    });
    await waitFor(() => expect(root.querySelector("#compose-inline-subject")).not.toBeNull());
    await switchComposeTab(root, "text");
    const inlineBody = composeTextBody(root)!;
    for (const value of ["First", "First and last words"]) {
      await act(async () => {
        fireEvent.change(inlineBody, { target: { value } });
      });
    }
    await act(async () => {
      rendered.handleRef.current?.setComposeView("modal");
    });

    await waitFor(() => expect(subjectField(rendered.view)).not.toBeNull());
    expect(inlineBody.isConnected).toBe(false);
    expect(composeTextBody(root)?.value).toBe("First and last words");

    cleanup();
  }, 20000);

  it("saves nothing when nothing was written", async () => {
    const rendered = renderCompose({ holdDraftSaves: false });
    expect(await leave(rendered)).toBeFunction();
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new");
    });
    expect(await leave(rendered)).toBeFunction();
    expect(rendered.countDraftSaves()).toBe(0);

    cleanup();
  }, 20000);
});

describe("a signature picked in one tab", () => {
  function renderWithSignature() {
    const rendered = renderCompose({
      holdDraftSaves: false,
      accountSignatures: [
        { id: "sig-work", name: "Work", body: "-- \nKind regards" },
        { id: "sig-short", name: "Short", body: "Cheers" },
        { id: "sig-contact", name: "Contact", body: "Jane Doe\njane_doe@example.test" }
      ]
    });
    const root = rendered.view.baseElement;
    const switchTab = (tab: ComposeTabName) => switchComposeTab(root, tab);
    const signatureItem = (name: string) =>
      [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
        (item) => (item.textContent ?? "").trim() === name
      );
    const pickSignature = async (name = "Work") => {
      await act(async () => {
        fireEvent.pointerDown(root.querySelector('button[title="Choose signature"]')!, {
          button: 0,
          pointerType: "mouse"
        });
      });
      await waitFor(() => expect(signatureItem(name)).toBeDefined());
      await act(async () => {
        fireEvent.click(signatureItem(name)!);
      });
    };
    const textBody = () => composeTextBody(root);
    const markdownBody = () =>
      root.querySelector<HTMLTextAreaElement>("textarea.w-md-editor-text-input");
    const editorText = () =>
      root.querySelector<HTMLElement>('[contenteditable="true"]')?.textContent ?? "";
    // The editor makes its own markup of what it is given, a moment later. A
    // draft save with that markup shows that it is the mail's HTML by now.
    const editorMarkupIsTheMail = () =>
      waitFor(
        () => {
          const saved = rendered.calls.filter((call) => call.url.includes("/drafts/save")).at(-1);
          expect(JSON.stringify(saved?.body ?? null)).toContain("<span");
        },
        { timeout: 10_000 }
      );
    return {
      rendered,
      root,
      switchTab,
      pickSignature,
      textBody,
      markdownBody,
      editorText,
      editorMarkupIsTheMail
    };
  }

  it("is in the text another tab makes from it", async () => {
    const { rendered, switchTab, pickSignature, textBody } = renderWithSignature();

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await switchTab("text");
    await act(async () => {
      fireEvent.change(textBody()!, { target: { value: "Hello" } });
    });
    await switchTab("html");
    await pickSignature();

    await switchTab("text");
    await waitFor(() => expect(textBody()?.value ?? "").toContain("Kind regards"));
    expect(textBody()?.value).toContain("Hello");

    cleanup();
  }, 20000);

  it("leaves the HTML as it was written when it is picked in the Text tab", async () => {
    const { rendered, root, switchTab, pickSignature, textBody } = renderWithSignature();
    const draft = draftMessage({
      id: "draft-html",
      preview: "See the page",
      body: "See the page",
      htmlBody: '<p>See <a href="https://example.test/page">the page</a></p>',
      xComposeFormat: "html"
    });
    const editor = () => root.querySelector<HTMLElement>('[contenteditable="true"]');
    const link = () => editor()?.querySelector("a")?.getAttribute("href") ?? null;

    await act(async () => {
      await rendered.handleRef.current?.openCompose("edit", draft);
    });
    await waitFor(() => expect(link()).toBe("https://example.test/page"));

    await switchTab("text");
    await waitFor(() => expect(textBody()?.value ?? "").toContain("the page"));
    await pickSignature();
    await waitFor(() => expect(textBody()?.value ?? "").toContain("Kind regards"));

    await switchTab("html");
    await waitFor(() => expect(editor()?.textContent ?? "").toContain("Kind regards"));
    expect(link()).toBe("https://example.test/page");

    cleanup();
  }, 20000);

  it("keeps the text typed just before it", async () => {
    const { rendered, switchTab, pickSignature, textBody } = renderWithSignature();

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await switchTab("text");
    // The second change reaches the state only after a pause in typing.
    await act(async () => {
      fireEvent.change(textBody()!, { target: { value: "Hello" } });
      fireEvent.change(textBody()!, { target: { value: "Hello there" } });
    });
    await pickSignature();

    await waitFor(() => expect(textBody()?.value).toBe("Hello there\n\n-- \nKind regards"));
    // Longer than that pause: the signature is still there.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    });
    expect(textBody()?.value).toBe("Hello there\n\n-- \nKind regards");

    cleanup();
  }, 20000);

  it("keeps the text typed just before the tab it is picked in was opened", async () => {
    const { rendered, switchTab, pickSignature, textBody } = renderWithSignature();

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await switchTab("text");
    await act(async () => {
      fireEvent.change(textBody()!, { target: { value: "Hello" } });
      fireEvent.change(textBody()!, { target: { value: "Hello there" } });
    });
    await switchTab("markdown");
    await pickSignature();

    await switchTab("text");
    await waitFor(() => expect(textBody()?.value).toBe("Hello there\n\n-- \nKind regards"));

    cleanup();
  }, 20000);

  it("takes the place of the one picked before it in the HTML tab", async () => {
    const { rendered, pickSignature, editorText, editorMarkupIsTheMail } = renderWithSignature();

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await pickSignature("Work");
    await waitFor(() => expect(editorText()).toContain("Kind regards"));
    await editorMarkupIsTheMail();

    await pickSignature("Short");
    await waitFor(() => expect(editorText()).toContain("Cheers"));
    expect(editorText()).not.toContain("Kind regards");

    await pickSignature("No signature");
    await waitFor(() => expect(editorText()).not.toContain("Cheers"));
    expect(editorText().trim()).toBe("");

    cleanup();
  }, 20000);

  it("takes the place of the one in the HTML when it is picked in the Text tab", async () => {
    const { rendered, switchTab, pickSignature, textBody, editorText, editorMarkupIsTheMail } =
      renderWithSignature();

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await pickSignature("Work");
    await waitFor(() => expect(editorText()).toContain("Kind regards"));
    await editorMarkupIsTheMail();

    await switchTab("text");
    await waitFor(() => expect(textBody()?.value ?? "").toContain("Kind regards"));
    await pickSignature("Short");
    // The text made from the HTML has lost the space at the end of "-- ".
    await waitFor(() => expect(textBody()?.value).toBe("Cheers"));

    await switchTab("html");
    await waitFor(() => expect(editorText()).toContain("Cheers"));
    expect(editorText()).not.toContain("Kind regards");

    cleanup();
  }, 20000);

  it("takes the place of the one in the Markdown that was made from the HTML", async () => {
    const { rendered, switchTab, pickSignature, markdownBody, editorText, editorMarkupIsTheMail } =
      renderWithSignature();

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await pickSignature("Contact");
    await waitFor(() => expect(editorText()).toContain("Jane Doe"));
    await editorMarkupIsTheMail();

    await switchTab("markdown");
    // The conversion has escaped the "_" of the address.
    await waitFor(() => expect(markdownBody()?.value ?? "").toContain("jane\\_doe@example.test"));
    await pickSignature("Short");
    await waitFor(() => expect(markdownBody()?.value).toBe("Cheers"));

    cleanup();
  }, 20000);

  it("takes the place of the one in the Text that was made from the Markdown", async () => {
    const {
      rendered,
      switchTab,
      pickSignature,
      textBody,
      markdownBody,
      editorText,
      editorMarkupIsTheMail
    } = renderWithSignature();

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await pickSignature("Contact");
    await waitFor(() => expect(editorText()).toContain("Jane Doe"));
    await editorMarkupIsTheMail();

    await switchTab("markdown");
    await waitFor(() => expect(markdownBody()?.value ?? "").toContain("jane\\_doe@example.test"));
    // Written in the Markdown tab: the text is made from the Markdown, not the HTML.
    await act(async () => {
      fireEvent.change(markdownBody()!, {
        target: { value: `Ask <team@example.test>\n\n${markdownBody()!.value}` }
      });
    });

    await switchTab("text");
    await waitFor(() => expect(textBody()?.value ?? "").toContain("jane\\_doe@example.test"));
    await pickSignature("Short");
    await waitFor(() => expect(textBody()?.value).toBe("Ask <team@example.test>\n\nCheers"));

    cleanup();
  }, 20000);

  it("takes the place of the one in the HTML that was made from the Text", async () => {
    const { rendered, switchTab, pickSignature, textBody, editorText } = renderWithSignature();
    const lastSave = () =>
      JSON.stringify(
        rendered.calls.filter((call) => call.url.includes("/drafts/save")).at(-1)?.body ?? null
      );

    await act(async () => {
      rendered.handleRef.current?.openCompose("new");
    });
    await switchTab("text");
    await act(async () => {
      fireEvent.change(textBody()!, { target: { value: "Hello" } });
    });
    await pickSignature("Work");
    await waitFor(() => expect(textBody()?.value).toBe("Hello\n\n-- \nKind regards"));

    // The HTML made from the text is one paragraph, the signature its last lines.
    await switchTab("html");
    await waitFor(() => expect(editorText()).toContain("Kind regards"));
    await pickSignature("Short");
    await waitFor(() => expect(editorText()).toContain("Cheers"));
    expect(editorText()).toContain("Hello");
    expect(editorText()).not.toContain("Kind regards");
    await waitFor(() => expect(lastSave()).toContain("Cheers"), { timeout: 10_000 });
    expect(lastSave()).not.toContain("Kind regards");

    cleanup();
  }, 20000);

  it("takes the place of the one above the quoted original in the Text tab", async () => {
    const { rendered, switchTab, pickSignature, textBody, editorText, editorMarkupIsTheMail } =
      renderWithSignature();
    const original = sourceMessage({
      preview: "Quoted line",
      body: "Quoted line",
      htmlBody: "<p>Quoted line</p>"
    });

    await act(async () => {
      await rendered.handleRef.current?.openCompose("reply", original);
    });
    await pickSignature("Work");
    await waitFor(() => expect(editorText()).toContain("Kind regards"));
    await editorMarkupIsTheMail();

    await switchTab("text");
    // The text made from the HTML has the signature above the original.
    await waitFor(() => expect(textBody()?.value ?? "").toMatch(/Kind regards[\s\S]*Quoted line/));
    await pickSignature("Short");
    await waitFor(() => expect(textBody()?.value ?? "").toMatch(/Cheers[\s\S]*Quoted line/));
    expect(textBody()?.value).not.toContain("Kind regards");
    expect(textBody()?.value).not.toMatch(/Quoted line[\s\S]*Cheers/);

    await pickSignature("No signature");
    await waitFor(() => expect(textBody()?.value ?? "").not.toContain("Cheers"));
    expect(textBody()?.value).toContain("Quoted line");

    cleanup();
  }, 20000);
});

describe("editing a draft whose text is not loaded", () => {
  const draftRow = draftMessage({
    id: "draft-row",
    body: "",
    bodyOmitted: true,
    hasSource: true,
    mailboxPath: "Drafts",
    imapUid: 7
  });

  it("does not open it empty, where the autosave would replace the stored text", async () => {
    const errors: string[] = [];
    const mirrors: ComposeMirror[] = [];
    const rendered = renderCompose({
      holdDraftSaves: false,
      ensureMessageContent: async () => null,
      reportError: (message) => errors.push(message),
      onComposeMirrorChange: (mirror) => mirrors.push(mirror)
    });
    await act(async () => {
      await rendered.handleRef.current?.openCompose("edit", draftRow);
    });
    // The test renders the modal even while the composer is closed.
    await act(async () => {
      fireEvent.change(subjectField(rendered.view)!, { target: { value: "Draft, changed" } });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    });

    expect(rendered.calls.filter((call) => call.url.includes("/drafts/save"))).toEqual([]);
    expect(mirrors.at(-1)?.composeOpen).toBe(false);
    expect(errors).toEqual([
      "Failed to open composer: The text of this draft could not be loaded."
    ]);

    cleanup();
  }, 20000);

  it("leaves the mail being written open and usable", async () => {
    const rendered = renderCompose({
      holdDraftSaves: false,
      ensureMessageContent: async () => null
    });
    await act(async () => {
      await rendered.handleRef.current?.openCompose("new");
    });
    await act(async () => {
      fireEvent.change(subjectField(rendered.view)!, { target: { value: "First mail" } });
    });
    await act(async () => {
      await rendered.handleRef.current?.openCompose("edit", draftRow);
    });

    expect(subjectField(rendered.view)?.value).toBe("First mail");
    expect(subjectField(rendered.view)?.closest("[inert]")).toBeNull();

    cleanup();
  }, 20000);

  it("opens a draft that is really empty", async () => {
    const mirrors: ComposeMirror[] = [];
    const rendered = renderCompose({
      holdDraftSaves: false,
      ensureMessageContent: async () => ({ ...draftRow, bodyOmitted: undefined }),
      onComposeMirrorChange: (mirror) => mirrors.push(mirror)
    });
    await act(async () => {
      await rendered.handleRef.current?.openCompose("edit", draftRow);
    });

    expect(mirrors.at(-1)?.composeOpen).toBe(true);
    expect(subjectField(rendered.view)?.value).toBe("Draft");

    cleanup();
  }, 20000);
});

describe("editing a draft that does not load completely", () => {
  const serverError = () => new Response("{}", { status: 500 });
  const inviteDraft = draftMessage({ id: "draft-invite", hasSource: true });
  const imageDraft = draftMessage({
    id: "draft-image",
    xComposeFormat: "html",
    htmlBody: '<p>Hi <img src="cid:logo"></p>',
    attachments: [
      {
        id: "logo",
        filename: "logo.png",
        contentType: "image/png",
        size: 3,
        inline: true,
        cid: "logo"
      }
    ]
  });

  const open = async (draft: Message, mode: "edit" | "editAsNew" = "edit") => {
    const errors: string[] = [];
    const mirrors: ComposeMirror[] = [];
    const rendered = renderCompose({
      isDraftMessage: () => true,
      sourceResponse: serverError,
      attachmentResponse: serverError,
      reportError: (message) => errors.push(message),
      onComposeMirrorChange: (mirror) => mirrors.push(mirror)
    });
    await act(async () => {
      await rendered.handleRef.current?.openCompose(mode, draft, mode === "editAsNew");
    });
    const composeOpen = mirrors.at(-1)?.composeOpen;
    cleanup();
    return { composeOpen, errors };
  };

  it("does not open it when its source, which holds the invitation, fails to load", async () => {
    expect(await open(inviteDraft)).toEqual({
      composeOpen: false,
      errors: ["Failed to open composer: This draft could not be loaded completely."]
    });
  });

  it("does not open it when an inline image fails to load", async () => {
    expect(await open(imageDraft)).toEqual({
      composeOpen: false,
      errors: ["Failed to open composer: An image of this mail could not be loaded."]
    });
  });

  it("still opens it as a new mail, which leaves the stored draft alone", async () => {
    expect(await open(inviteDraft, "editAsNew")).toEqual({ composeOpen: true, errors: [] });
    expect(await open(imageDraft, "editAsNew")).toEqual({ composeOpen: true, errors: [] });
  });
});

describe("opening a mail whose content takes long to load", () => {
  const setup = () => {
    const content = deferred<Message | null>();
    const notices: NoticeInput[] = [];
    const errors: string[] = [];
    const mirrors: ComposeMirror[] = [];
    const rendered = renderCompose({
      ensureMessageContent: () => content.promise,
      pushNotice: (notice) => notices.push(notice),
      dismissNotice: (id) => {
        const index = notices.findIndex((notice) => notice.id === id);
        if (index >= 0) notices.splice(index, 1);
      },
      reportError: (message) => errors.push(message),
      onComposeMirrorChange: (mirror) => mirrors.push(mirror)
    });
    const row = sourceMessage({ body: "", bodyOmitted: true });
    const reply = () => {
      void rendered.handleRef.current?.openCompose("reply", row);
    };
    return { content, notices, errors, mirrors, rendered, reply };
  };
  const noticeShown = async (notices: NoticeInput[]) => {
    await waitFor(() => expect(notices).toHaveLength(1), { timeout: 3000 });
    expect(notices[0]).toMatchObject({ title: "Opening the mail…", durationMs: null });
  };

  it("says so until the mail is open", async () => {
    const { content, notices, mirrors, reply } = setup();
    await act(async () => {
      reply();
      reply();
    });
    await act(() => noticeShown(notices));
    await act(async () => {
      content.resolve(sourceMessage());
    });
    expect(notices).toEqual([]);
    expect(mirrors.at(-1)?.composeOpen).toBe(true);

    cleanup();
  }, 20000);

  it("opens nothing after the account was switched", async () => {
    const { content, errors, notices, mirrors, rendered, reply } = setup();
    await act(async () => reply());
    await act(() => noticeShown(notices));
    await act(async () => {
      rendered.handleRef.current?.resetSession();
    });
    expect(notices).toEqual([]);
    await act(async () => {
      content.resolve(null);
    });
    expect(mirrors.at(-1)?.composeOpen).toBe(false);
    expect(errors).toEqual([]);

    cleanup();
  }, 20000);
});

describe("compose initialization errors", () => {
  it("reports hydration failures without rejecting fire-and-forget callers", async () => {
    const errors: string[] = [];
    const { view, handleRef } = renderCompose({
      ensureMessageContent: async () => {
        throw new Error("hydration failed");
      },
      reportError: (message) => errors.push(message)
    });
    const source = sourceMessage({
      id: "source-without-content",
      subject: "Needs hydration",
      preview: "",
      body: "",
      htmlBody: ""
    });

    await act(async () => {
      await handleRef.current?.openCompose("reply", source);
    });

    expect(errors).toEqual(["Failed to open composer: hydration failed"]);
    cleanup();
  });
});
