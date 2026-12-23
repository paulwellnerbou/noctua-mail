// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type {
  MailChange,
  MailUpdates,
  ProposeChangesOutput,
  TopicLabel
} from "@/lib/assistant/changes";
import {
  ASSISTANT_CHANGES_PATH,
  ASSISTANT_CHAT_PATH,
  ASSISTANT_SETTINGS_PATH,
  type AssistantSettingsView
} from "@/lib/assistant/providers";
import AssistantPanel from "./AssistantPanel";

afterEach(cleanup);

const accounts = [
  { id: "acc-1", name: "One", email: "one@example.test" },
  { id: "acc-2", name: "Two", email: "two@example.test" }
];

const configured: AssistantSettingsView = {
  configured: true,
  provider: "anthropic",
  model: "test-model",
  baseUrl: "",
  hasApiKey: true,
  excludedAccountIds: []
};

const mail = {
  id: "mail-2",
  accountId: "acc-2",
  messageId: "<mail-2@example.test>",
  threadId: "t",
  folder: "Inbox",
  date: "2026-12-01T08:00:00.000Z",
  from: "sender@example.test",
  to: "two@example.test",
  subject: "Contract"
};

const travel: TopicLabel = { id: "travel-1", name: "Travel", color: "teal" };
const work: TopicLabel = { id: "work-1", name: "Work", color: "purple" };

const searchResult = {
  mails: [mail],
  accounts: [{ accountId: "acc-2", total: 1, hasMore: false }]
};

const toolChunks = (toolName: string, output: unknown) => [
  { type: "start" },
  { type: "start-step" },
  { type: "tool-input-available", toolCallId: "c1", toolName, input: {} },
  { type: "tool-output-available", toolCallId: "c1", output },
  { type: "finish-step" }
];

const textChunks = (text: string) => [
  { type: "start-step" },
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: text },
  { type: "text-end", id: "t1" },
  { type: "finish-step" },
  { type: "finish" }
];

function streamOf(chunks: object[]) {
  return new Response(
    [...chunks.map((chunk) => JSON.stringify(chunk)), "[DONE]"]
      .map((data) => `data: ${data}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } }
  );
}

const answerStream = (text: string, toolName = "search_mail", output: unknown = searchResult) =>
  streamOf([...toolChunks(toolName, output), ...textChunks(text)]);

function renderPanel(
  settings: AssistantSettingsView,
  chat: () => Response,
  applyChanges: (changes: MailChange[]) => Response | Promise<Response> = () => Response.error()
) {
  const requests: Array<Record<string, unknown>> = [];
  const mailUpdates: MailUpdates[][] = [];
  /** Announced moves and sent changes, in the order they happened. */
  const log: string[] = [];
  const opened: string[][] = [];
  let settingsOpened = 0;
  let stored = settings;
  const apiFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === ASSISTANT_SETTINGS_PATH) {
      return Response.json({ ok: true, settings: stored });
    }
    if (String(input) === ASSISTANT_CHANGES_PATH) {
      log.push("sent");
      return applyChanges(JSON.parse(String(init?.body)).changes);
    }
    expect(String(input)).toBe(ASSISTANT_CHAT_PATH);
    requests.push(JSON.parse(String(init?.body)));
    return chat();
  };
  const panel = (active: boolean) => (
    <Theme>
      <AssistantPanel
        accounts={accounts}
        active={active}
        apiFetch={apiFetch}
        onClose={() => {}}
        onOpenSettings={() => (settingsOpened += 1)}
        onOpenMail={(messageId, accountId) => opened.push([messageId, accountId])}
        onOpenTopic={(topicId, accountId) => opened.push([topicId, accountId])}
        onBeforeMove={(messageIds) => log.push(messageIds.join())}
        onMailChanged={(updates) => mailUpdates.push(updates)}
      />
    </Theme>
  );
  const view = render(panel(true));
  /** Hides the panel, as the settings dialog does, and shows it with other settings. */
  const reopenWith = async (next: AssistantSettingsView) => {
    stored = next;
    view.rerender(panel(false));
    await act(async () => view.rerender(panel(true)));
  };
  return { ...view, requests, opened, mailUpdates, log, reopenWith, settingsOpened: () => settingsOpened };
}

describe("AssistantPanel", () => {
  test("only offers the setup while there is no key", async () => {
    const view = renderPanel({ ...configured, configured: false }, () => answerStream(""));
    fireEvent.click(await screen.findByRole("button", { name: "Set up assistant" }));
    expect(view.settingsOpened()).toBe(1);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("asks a preset and opens a mail of another account from the answer", async () => {
    const view = renderPanel(configured, () =>
      answerStream("Sign this: [Contract](mail:acc-2/mail-2), unlike [this](mail:acc-1/mail-2).")
    );
    fireEvent.click(await screen.findByRole("button", { name: "Important" }));
    fireEvent.click(await screen.findByRole("button", { name: "Contract" }));

    expect(view.opened).toEqual([["<mail-2@example.test>", "acc-2"]]);
    expect(screen.getByText("two@example.test", { selector: "span" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "this" })).toBeNull();
    expect(view.requests[0]?.accountId).toBeUndefined();
    expect(typeof view.requests[0]?.timeZone).toBe("string");
    expect(await screen.findByText("Looked at 1 mail")).toBeTruthy();
  });

  test("shows topics in the answer as badges that open their mails", async () => {
    const output = { ...searchResult, mails: [{ ...mail, topics: [travel] }] };
    const view = renderPanel(configured, () =>
      answerStream(
        "In [travel](topic:acc-2), not in [Travel](topic:acc-1) or [Other](topic:acc-2).",
        "search_mail",
        output
      )
    );
    fireEvent.click(await screen.findByRole("button", { name: "Important" }));
    const badge = await screen.findByRole("button", {
      name: "Show mails with the topic Travel in two@example.test"
    });
    expect(badge.querySelector("[data-accent-color=teal]")).toBeTruthy();
    fireEvent.click(badge);
    expect(view.opened).toEqual([["travel-1", "acc-2"]]);
    expect(view.container.textContent).toContain("In Travel, not in Travel or Other.");
    expect(screen.queryByRole("button", { name: /Other/ })).toBeNull();
  });

  test("renders neither images nor web links nor HTML from an answer", async () => {
    const { container } = renderPanel(configured, () =>
      answerStream(
        "![x](https://evil.example/?q=secret) [Click](https://evil.example/a) <img src=https://evil.example/b>"
      )
    );
    fireEvent.click(await screen.findByRole("button", { name: "Important" }));
    await screen.findByText(/Click/);
    expect(container.querySelectorAll("img, a, iframe")).toHaveLength(0);
    expect(container.textContent).toContain("Click (https://evil.example/a)");
  });

  test("keeps the links of an answer in place while the panel renders again", async () => {
    const view = renderPanel(configured, () => answerStream("[Contract](mail:acc-2/mail-2)"));
    fireEvent.click(await screen.findByRole("button", { name: "Important" }));
    const link = await screen.findByRole("button", { name: "Contract" });
    await screen.findByText("Looked at 1 mail");
    await view.reopenWith(configured);
    expect(screen.getByRole("button", { name: "Contract" })).toBe(link);
  });

  test.each([
    ["an account is excluded", { excludedAccountIds: ["acc-2"] }],
    ["the provider changes", { provider: "openai" as const }],
    ["the server changes", { baseUrl: "https://ai.example.test/v1" }]
  ])("starts a new conversation when %s", async (_, patch) => {
    const view = renderPanel(configured, () => answerStream("All fine."));
    fireEvent.click(await screen.findByRole("button", { name: "Important" }));
    await screen.findByText("Looked at 1 mail");

    await view.reopenWith({ ...configured, model: "other-model" });
    expect(screen.getByText("All fine.")).toBeTruthy();

    await view.reopenWith({ ...configured, ...patch });
    await waitFor(() => expect(screen.queryByText("All fine.") === null).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Important" }));
    await screen.findByText("Looked at 1 mail");
    expect(view.requests).toHaveLength(2);
    expect(view.requests[1]?.messages).toHaveLength(1);
  });

  test("shows why a request was refused and asks again on demand", async () => {
    let attempts = 0;
    const view = renderPanel(configured, () => {
      attempts += 1;
      return attempts === 1
        ? Response.json({ ok: false, message: "Quota used up." }, { status: 429 })
        : answerStream("All fine.");
    });
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Anything new?" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await screen.findByText("Quota used up.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("All fine.");
    await waitFor(() => expect(screen.queryByText("Quota used up.")).toBeNull());
    expect(view.requests).toHaveLength(2);
  });

  describe("proposed changes", () => {
    const move = (mailId: string, target = "bills"): MailChange => ({
      accountId: "acc-2",
      mailId,
      action: "move",
      target
    });
    const proposal: ProposeChangesOutput = {
      unchanged: 0,
      changes: ["One", "Two", "Three"].map((subject) => ({
        change: move(subject),
        mail: { messageId: `<${subject}@example.test>`, subject, from: "a@example.test", folder: "Inbox", topics: [] },
        targetName: "Bills"
      }))
    };
    const answer = () => answerStream("Please check.", "propose_changes", proposal);
    const updates: MailUpdates[] = [
      { accountId: "acc-2", movedIds: ["One"], flagsByMailId: {}, topicsByThreadId: {} }
    ];

    test("applies only the ticked ones, takes them back, and tells the assistant", async () => {
      const applied: MailChange[][] = [];
      const view = renderPanel(configured, answer, (changes) => {
        applied.push(changes);
        const results = changes.map((change) =>
          change.mailId === "Three"
            ? { status: "failed", error: "Refused." }
            : { status: "done", undo: move(change.mailId, "inbox") }
        );
        return Response.json({ ok: true, results, updates });
      });
      fireEvent.click(await screen.findByRole("button", { name: "Sort my inbox" }));
      await screen.findByRole("group", { name: "Move to Bills" });
      expect(applied).toEqual([]);

      fireEvent.click(screen.getByRole("checkbox", { name: "Include Two" }));
      fireEvent.click(await screen.findByRole("button", { name: "Apply 2 changes" }));
      expect(await screen.findByText("1 change made, 1 failed")).toBeTruthy();
      expect(applied[0]).toEqual([move("One"), move("Three")]);
      expect(screen.getByText("Refused.")).toBeTruthy();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(view.mailUpdates).toEqual([updates]);

      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      expect(await screen.findByText("1 undone, 1 failed")).toBeTruthy();
      expect(applied[1]).toEqual([move("One", "inbox")]);
      expect(view.log).toEqual([
        "<One@example.test>,<Three@example.test>",
        "sent",
        "<One@example.test>",
        "sent"
      ]);
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

      fireEvent.change(screen.getByRole("textbox"), { target: { value: "And now?" } });
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
      await waitFor(() => expect(view.requests).toHaveLength(2));
      const sent = JSON.stringify(view.requests[1]?.messages);
      for (const status of ["undone", "skipped", "failed"]) {
        expect(sent).toContain(`"status":"${status}"`);
      }
    });

    test("keeps an applied card when the rest of its answer is asked for again", async () => {
      let attempts = 0;
      let finishApplying = (_: Response) => {};
      const view = renderPanel(
        configured,
        () => {
          attempts += 1;
          return attempts === 1
            ? streamOf([
                ...toolChunks("propose_changes", proposal),
                { type: "start-step" },
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "Half an ans" },
                { type: "error", errorText: "Quota used up." }
              ])
            : streamOf([{ type: "start" }, ...textChunks("All moved.")]);
        },
        () => new Promise((resolve) => (finishApplying = resolve))
      );
      fireEvent.click(await screen.findByRole("button", { name: "Sort my inbox" }));
      const tryAgain = await screen.findByRole<HTMLButtonElement>("button", { name: "Try again" });
      fireEvent.click(screen.getByRole("button", { name: "Apply 3 changes" }));
      await waitFor(() => expect(tryAgain.disabled).toBe(true));
      const results = proposal.changes.map(({ change }) => ({
        status: "done",
        undo: { ...change, target: "inbox" }
      }));
      await act(async () => finishApplying(Response.json({ ok: true, results, updates })));
      await screen.findByText("3 changes made");
      await waitFor(() => expect(tryAgain.disabled).toBe(false));

      fireEvent.click(tryAgain);
      await screen.findByText("All moved.");
      expect(screen.queryByText("Half an ans")).toBeNull();
      expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
      const sent = view.requests[1]?.messages as Array<{ role: string; parts: unknown[] }>;
      expect(sent.map(({ role }) => role)).toEqual(["user", "assistant"]);
      expect(JSON.stringify(sent[1]?.parts.at(-1))).toContain('"status":"done"');
    });

    test("groups mails under what happens to them, with the badges of topics and states", async () => {
      const entry = (subject: string, change: Partial<ProposeChangesOutput["changes"][number]>) => ({
        change: { ...move(subject), target: undefined },
        mail: {
          messageId: `<${subject}@example.test>`,
          subject,
          from: "a@example.test",
          folder: "Inbox",
          topics: [travel, work]
        },
        ...change
      });
      const removal = { ...move("One", travel.id), action: "remove_topic" as const };
      const todo = { ...move("Two"), action: "mark_todo" as const, target: undefined };
      const mixed: ProposeChangesOutput = {
        unchanged: 0,
        changes: [
          entry("One", { change: removal, targetName: "Travel", targetTopic: travel }),
          entry("Two", { change: todo })
        ]
      };
      renderPanel(configured, () => answerStream("Please check.", "propose_changes", mixed));
      fireEvent.click(await screen.findByRole("button", { name: "Sort my inbox" }));

      const topicGroup = within(await screen.findByRole("group", { name: "Remove topic Travel" }));
      expect(topicGroup.getByText("1 mail")).toBeTruthy();
      expect(topicGroup.getAllByText("Travel")).toHaveLength(1);
      expect(topicGroup.getByText("Travel").getAttribute("data-accent-color")).toBe("teal");
      expect(topicGroup.getByText("Work").getAttribute("data-accent-color")).toBe("purple");

      const todoGroup = within(screen.getByRole("group", { name: "Mark as To-Do" }));
      expect(todoGroup.getByText("Travel")).toBeTruthy();
      fireEvent.click(todoGroup.getByRole("checkbox", { name: "Include all: Mark as To-Do" }));
      expect(screen.getByRole("button", { name: "Apply 1 change" })).toBeTruthy();
    });

    test("ticks a whole group and keeps the card open when applying fails", async () => {
      renderPanel(configured, answer, () =>
        Response.json({ ok: false, message: "Signed out." }, { status: 401 })
      );
      fireEvent.click(await screen.findByRole("button", { name: "Sort my inbox" }));
      const all = await screen.findByRole("checkbox", { name: "Include all: Move to Bills" });
      fireEvent.click(all);
      expect(
        screen.getByRole("button", { name: "Apply 0 changes" }).hasAttribute("disabled")
      ).toBe(true);
      fireEvent.click(all);
      fireEvent.click(await screen.findByRole("button", { name: "Apply 3 changes" }));
      expect(await screen.findByText("Signed out.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Apply 3 changes" })).toBeTruthy();
    });
  });
});
