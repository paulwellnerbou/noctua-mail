/** Shared by the settings UI and the server, so no server-only imports here. */
export type AssistantProvider = "anthropic" | "openai" | "google" | "openai-compatible";

export type AssistantProviderInfo = {
  id: AssistantProvider;
  label: string;
  /** Preselected model; providers without one ask for a choice. */
  defaultModel: string;
  keyHint: string;
};

export const ASSISTANT_PROVIDERS: AssistantProviderInfo[] = [
  {
    id: "anthropic",
    label: "Claude (Anthropic)",
    defaultModel: "claude-sonnet-5-6",
    keyHint: "From your Anthropic Console account."
  },
  {
    id: "openai",
    label: "OpenAI",
    defaultModel: "",
    keyHint: "From your OpenAI Platform account."
  },
  {
    id: "google",
    label: "Google Gemini",
    defaultModel: "",
    keyHint: "From Google AI Studio."
  },
  {
    id: "openai-compatible",
    label: "Other (OpenAI-compatible server)",
    defaultModel: "",
    keyHint: "Leave empty if your server needs no key."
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

/** What the browser may know about the stored settings: never the key itself. */
export type AssistantSettingsView = {
  configured: boolean;
  provider: AssistantProvider;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  excludedAccountIds: string[];
};
