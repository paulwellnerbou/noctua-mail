// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it, jest } from "bun:test";
import { createRef, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { Message } from "@/lib/data";
import { hasHtmlContent } from "@/lib/ui/messageView";
import { MESSAGE_CONTENT_SLOW_MS } from "../constants";
import ThreadView from "./ThreadView";

type Props = ComponentProps<typeof ThreadView>;

const noop = () => {};

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

const listRow: Message = {
  id: "m1",
  threadId: "t1",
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
  bodyOmitted: true,
  hasSource: true
};

function renderView(message: Message, overrides: Partial<Props> = {}) {
  const reloads: string[] = [];
  const hydrations: string[] = [];
  const messageCardProps: Props["messageCardProps"] = {
    messageRefs: { ...createRef<Map<string, HTMLElement>>(), current: new Map() },
    pendingMessageActions: new Set(),
    includeThreadAcrossFolders: false,
    activeFolderId: message.folderId,
    threadPathById: () => "INBOX",
    folderById: () => undefined,
    setSearchScope: noop,
    setActiveFolderId: noop,
    getImapFlagBadges: () => [],
    toggleFlaggedFlag: noop,
    toggleTodoFlag: noop,
    isDraftMessage: () => false,
    renderQuickActions: () => null,
    renderMessageMenu: () => null,
    collapsedMessages: {},
    setCollapsedMessages: noop,
    messageTabs: {},
    setMessageTabs: noop,
    fetchSource: noop,
    ensureMessageContent: async ({ id }) => {
      hydrations.push(id);
      return null;
    },
    onReloadMessageContent: ({ id }) => reloads.push(id),
    messageContentStatus: {},
    setMessageFontScale: noop,
    messageFontScale: {},
    adjustMessageZoom: noop,
    resetMessageZoom: noop,
    messageZoom: {},
    darkMode: false,
    hasHtmlContent,
    renderMarkdownPanel: () => null,
    renderSourcePanel: () => null,
    handleSelectMessage: noop,
    messageByMessageId: new Map(),
    getPrimaryEmail: () => null,
    findRecipientAlias: () => null,
    onOpenRecipientAlias: noop,
    handleUnsubscribe: noop,
    readErrorMessage: async () => "",
    reportError: noop
  };
  render(
    <Theme>
      <ThreadView
        showComposeInline={false}
        activeMessage={message}
        activeThread={[message]}
        supportsThreads
        threadContentById={{}}
        threadContentLoading={null}
        threadContentErrorById={{}}
        messageCardProps={messageCardProps}
        composeDraftId={null}
        composeReplyMessageId={null}
        renderComposeInlineCard={null}
        {...overrides}
      />
    </Theme>
  );
  return { reloads, hydrations };
}

describe("ThreadView content states of a synced mail", () => {
  it("shows the loading animation, and Reload once it takes long", () => {
    jest.useFakeTimers();
    const { reloads } = renderView(listRow, { threadContentLoading: "t1" });
    expect(screen.getByText("Loading message content…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();

    act(() => {
      jest.advanceTimersByTime(MESSAGE_CONTENT_SLOW_MS);
    });
    expect(screen.getByText(/^Still loading/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reloads).toEqual(["m1"]);
    expect(screen.getByText("Loading message content…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("shows the error with Retry after a failed load", () => {
    const { reloads } = renderView(listRow, {
      threadContentErrorById: { t1: "Failed to load message content." }
    });
    expect(screen.getByRole("alert").textContent).toContain("Failed to load message content.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reloads).toEqual(["m1"]);
  });

  it("offers to load content that nothing is loading", () => {
    const { reloads, hydrations } = renderView(listRow);
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(reloads).toEqual(["m1"]);
    expect(hydrations).toEqual([]);
  });

  it("shows no content state for a loaded mail that is really empty", () => {
    const empty = { ...listRow, bodyOmitted: undefined };
    renderView(empty, { threadContentLoading: "t1" });
    expect(screen.queryByText("Loading message content…")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load" })).toBeNull();
  });

  it("fetches a mail whose source was never downloaded", () => {
    const { hydrations } = renderView({ ...listRow, bodyOmitted: undefined, hasSource: false });
    expect(hydrations).toEqual(["m1"]);
  });
});
