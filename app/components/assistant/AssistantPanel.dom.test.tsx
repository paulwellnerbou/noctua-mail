// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import {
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

function answerStream(text: string) {
  const chunks = [
    { type: "start" },
    { type: "start-step" },
    { type: "tool-input-available", toolCallId: "c1", toolName: "search_mail", input: {} },
    {
      type: "tool-output-available",
      toolCallId: "c1",
      output: { mails: [mail], accounts: [{ accountId: "acc-2", total: 1, hasMore: false }] }
    },
    { type: "finish-step" },
    { type: "start-step" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: text },
    { type: "text-end", id: "t1" },
    { type: "finish-step" },
    { type: "finish" }
  ];
  return new Response(
    [...chunks.map((chunk) => JSON.stringify(chunk)), "[DONE]"]
      .map((data) => `data: ${data}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } }
  );
}

function renderPanel(settings: AssistantSettingsView, chat: () => Response) {
  const requests: Array<Record<string, unknown>> = [];
  const opened: string[][] = [];
  let settingsOpened = 0;
  const apiFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === ASSISTANT_SETTINGS_PATH) return Response.json({ ok: true, settings });
    expect(String(input)).toBe(ASSISTANT_CHAT_PATH);
    requests.push(JSON.parse(String(init?.body)));
    return chat();
  };
  const view = render(
    <Theme>
      <AssistantPanel
        accounts={accounts}
        active
        apiFetch={apiFetch}
        onClose={() => {}}
        onOpenSettings={() => (settingsOpened += 1)}
        onOpenMail={(messageId, accountId) => opened.push([messageId, accountId])}
      />
    </Theme>
  );
  return { ...view, requests, opened, settingsOpened: () => settingsOpened };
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
      answerStream("Sign this: [Contract](mail:mail-2), unlike [this](mail:unknown).")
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
});
