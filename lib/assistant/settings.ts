import {
  getAssistantProviderInfo,
  isAssistantProvider,
  type AssistantSettingsView
} from "@/lib/assistant/providers";
import {
  AssistantError,
  missingConnectionPart,
  type AssistantConnection
} from "@/lib/assistant/providerClient";
import type { UserAssistantSettings } from "@/lib/db";
import { shouldStorePasswordInDb } from "@/lib/secret";

type SettingsInput = Record<string, unknown>;

function readString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function parseBaseUrl(value: string) {
  const trimmed = value.replace(/\/+$/, "");
  if (!trimmed) return "";
  const url = URL.canParse(trimmed) ? new URL(trimmed) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw new AssistantError("The server URL must start with http:// or https://.", 400);
  }
  return trimmed;
}

/**
 * Reads provider, server and key from a form. A blank key means the stored one,
 * but only for the provider and server it was entered for: anything else would
 * hand the key to a third party.
 */
export function resolveAssistantConnection(
  input: SettingsInput,
  stored: UserAssistantSettings | null
): AssistantConnection {
  if (!isAssistantProvider(input.provider)) {
    throw new AssistantError("Choose an AI provider.", 400);
  }
  const provider = input.provider;
  const baseUrl = provider === "openai-compatible" ? parseBaseUrl(readString(input.baseUrl)) : "";
  const sameTarget = stored?.provider === provider && stored.baseUrl === baseUrl;
  const apiKey = readString(input.apiKey) || (sameTarget ? stored.apiKey : "");
  return { provider, baseUrl, apiKey };
}

export function resolveAssistantSettings(
  input: SettingsInput,
  stored: UserAssistantSettings | null,
  ownAccountIds: string[]
): UserAssistantSettings {
  const connection = resolveAssistantConnection(input, stored);
  if (connection.apiKey && !shouldStorePasswordInDb()) {
    throw new AssistantError(
      "Can't save an API key because this server doesn't store credentials in its database.",
      400
    );
  }
  const missing = missingConnectionPart(connection);
  if (missing) throw new AssistantError(missing, 400);

  const model = readString(input.model);
  if (!model) throw new AssistantError("Choose a model.", 400);

  const excluded = Array.isArray(input.excludedAccountIds) ? input.excludedAccountIds : [];
  return {
    ...connection,
    model,
    excludedAccountIds: ownAccountIds.filter((id) => excluded.includes(id))
  };
}

export function isAssistantConfigured(settings: UserAssistantSettings | null) {
  return Boolean(settings?.model && missingConnectionPart(settings) === null);
}

export function toAssistantSettingsView(
  settings: UserAssistantSettings | null
): AssistantSettingsView {
  return {
    configured: isAssistantConfigured(settings),
    provider: settings?.provider ?? "anthropic",
    model: settings?.model ?? getAssistantProviderInfo("anthropic").defaultModel,
    baseUrl: settings?.baseUrl ?? "",
    hasApiKey: Boolean(settings?.apiKey),
    excludedAccountIds: settings?.excludedAccountIds ?? []
  };
}
