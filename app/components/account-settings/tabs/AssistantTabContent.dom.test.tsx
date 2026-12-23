// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { AssistantSettingsView } from "@/lib/assistant/providers";
import AssistantTabContent from "./AssistantTabContent";

afterEach(cleanup);

async function renderTab(settings: Partial<AssistantSettingsView> = {}) {
  const view: AssistantSettingsView = {
    configured: false,
    provider: "anthropic",
    model: "claude-sonnet-5-6",
    baseUrl: "",
    hasApiKey: false,
    excludedAccountIds: [],
    ...settings
  };
  render(
    <Theme>
      <AssistantTabContent
        accounts={[]}
        apiFetch={async () => Response.json({ ok: true, settings: view })}
        onClose={() => {}}
      />
    </Theme>
  );
  await screen.findByRole("textbox", { name: "Model" });
}

async function chooseProvider(name: string) {
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Provider" }), { key: "Enter" });
  fireEvent.keyDown(await screen.findByRole("option", { name }), { key: "Enter" });
}

const model = () => (screen.getByRole("textbox", { name: "Model" }) as HTMLInputElement).value;

describe("AssistantTabContent", () => {
  test("fills in a model for the chosen provider, except for an unknown server", async () => {
    await renderTab();
    await chooseProvider("OpenAI");
    expect(model()).toBe("gpt-6.2-sol");
    await chooseProvider("Google Gemini");
    expect(model()).toBe("gemini-helium");
    await chooseProvider("Other (OpenAI-compatible server)");
    expect(model()).toBe("");
  });

  test("returns to the saved model with the saved provider", async () => {
    await renderTab({ configured: true, provider: "openai", model: "saved-model", hasApiKey: true });
    await chooseProvider("Google Gemini");
    await chooseProvider("OpenAI");
    expect(model()).toBe("saved-model");
  });

  test("links to the page where the chosen provider hands out keys", async () => {
    await renderTab();
    const keyLink = () => screen.queryByRole("link", { name: /^Create a key/ })?.getAttribute("href");
    expect(keyLink()).toBe("https://platform.claude.com/keys/api-keys");
    await chooseProvider("OpenAI");
    expect(keyLink()).toBe("https://platform.openai.com/api-keys");
    await chooseProvider("Google Gemini");
    expect(keyLink()).toBe("https://aistudio.google.com/apikey");
    await chooseProvider("Other (OpenAI-compatible server)");
    expect(keyLink()).toBeUndefined();
    expect(screen.getByText(/Leave empty if your server needs no key\. Stored encrypted/)).toBeTruthy();
  });

  test("says how Google may use the mail only for Gemini", async () => {
    await renderTab();
    expect(screen.queryByText(/Google may use your mail/)).toBeNull();
    await chooseProvider("Google Gemini");
    expect(screen.getByText(/Google may use your mail/)).toBeTruthy();
  });
});
