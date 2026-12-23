/** Shared by the settings UI and the server, so no server-only imports here. */
export type AssistantProvider = "anthropic" | "openai" | "google" | "openai-compatible";

export type AssistantProviderInfo = {
  id: AssistantProvider;
  label: string;
  /** Preselected model; providers without one ask for a choice. */
  defaultModel: string;
  keyHint: string;
  /** Where the user creates a key; `keyHint` becomes the link text. */
  keyUrl?: string;
  /** What the user should know about the provider's handling of their mail. */
  dataNote?: string;
};

export const ASSISTANT_PROVIDERS: AssistantProviderInfo[] = [
  {
    id: "anthropic",
    label: "Claude (Anthropic)",
    defaultModel: "claude-sonnet-5-6",
    keyHint: "Create a key in the Claude Console",
    keyUrl: "https://platform.claude.com/keys/api-keys"
  },
  {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-6.2-sol",
    keyHint: "Create a key in the OpenAI Platform",
    keyUrl: "https://platform.openai.com/api-keys"
  },
  {
    id: "google",
    label: "Google Gemini",
    defaultModel: "gemini-helium",
    keyHint: "Create a key in Google AI Studio",
    keyUrl: "https://aistudio.google.com/apikey",
    dataNote:
      "Without billing on your Google project, Google may use your mail to improve its products, and people may read it. This does not apply in the EEA, Switzerland and the UK."
  },
  {
    id: "openai-compatible",
    label: "Other (OpenAI-compatible server)",
    defaultModel: "",
    keyHint: "Leave empty if your server needs no key"
  }
];

export function getAssistantProviderInfo(provider: AssistantProvider): AssistantProviderInfo {
  return ASSISTANT_PROVIDERS.find((entry) => entry.id === provider)!;
}

export function isAssistantProvider(value: unknown): value is AssistantProvider {
  return ASSISTANT_PROVIDERS.some((entry) => entry.id === value);
}

export const ASSISTANT_SETTINGS_PATH = "/api/assistant/settings";
export const ASSISTANT_MODELS_PATH = "/api/assistant/models";
export const ASSISTANT_CHAT_PATH = "/api/assistant/chat";
export const ASSISTANT_CHANGES_PATH = "/api/assistant/changes";

/** What the browser may know about the stored settings: never the key itself. */
export type AssistantSettingsView = {
  configured: boolean;
  provider: AssistantProvider;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  excludedAccountIds: string[];
};
