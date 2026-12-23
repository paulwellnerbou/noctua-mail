import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, RetryError, type LanguageModel } from "ai";
import { getAssistantProviderInfo, type AssistantProvider } from "@/lib/assistant/providers";
import { assertPublicUrl, fetchPublicUrl, type LookupFn } from "@/lib/net/urlSafety";

const LIST_MODELS_TIMEOUT_MS = 15_000;
const MAX_PROVIDER_MESSAGE_LENGTH = 300;

export type AssistantConnection = {
  provider: AssistantProvider;
  baseUrl: string;
  apiKey: string;
};

/** A failure whose message is meant for the user, with the status for the route. */
export class AssistantError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "AssistantError";
    this.status = status;
  }
}

/** Says what is missing before the assistant can use this connection, or null. */
export function missingConnectionPart(connection: AssistantConnection): string | null {
  if (connection.provider === "openai-compatible") {
    return connection.baseUrl ? null : "Enter the server URL.";
  }
  return connection.apiKey ? null : "Enter an API key.";
}

function arePrivateServersAllowed() {
  return (
    process.env.NOCTUA_DESKTOP_MODE === "true" ||
    process.env.ASSISTANT_ALLOW_PRIVATE_URLS === "true"
  );
}

type FetchOptions = { fetch?: typeof fetch; lookup?: LookupFn };

/**
 * Any user can enter a server URL, so the server must not be usable as a way
 * into its own network. Redirects are refused because their target would
 * bypass the check.
 */
function createGuardedFetch(options: FetchOptions): typeof fetch {
  const doFetch = options.fetch ?? fetch;
  const guarded = async (url: string | URL, init?: RequestInit) => {
    if (arePrivateServersAllowed()) return doFetch(url, { ...init, redirect: "error" });
    const result = await assertPublicUrl(String(url), {
      lookup: options.lookup,
      protocols: ["http:", "https:"]
    });
    if (!result.ok) {
      throw new AssistantError(
        result.reason === "private-ip"
          ? "The server URL points to a private network address, which this Noctua server does not allow."
          : "The server URL could not be resolved. Check the address.",
        400
      );
    }
    return fetchPublicUrl(result, init, doFetch);
  };
  // The callers are the provider SDK and the model list, and both pass a URL, never a Request.
  return guarded as typeof fetch;
}

export function createAssistantModel(
  connection: AssistantConnection,
  model: string,
  options: FetchOptions = {}
): LanguageModel {
  const { apiKey, baseUrl } = connection;
  switch (connection.provider) {
    case "anthropic":
      return createAnthropic({ apiKey, fetch: options.fetch })(model);
    case "openai":
      return createOpenAI({ apiKey, fetch: options.fetch })(model);
    case "google":
      return createGoogle({ apiKey, fetch: options.fetch })(model);
    case "openai-compatible":
      return createOpenAICompatible({
        name: "openai-compatible",
        baseURL: baseUrl,
        apiKey: apiKey || undefined,
        includeUsage: true,
        fetch: createGuardedFetch(options)
      })(model);
  }
}

function modelListRequest({ provider, apiKey, baseUrl }: AssistantConnection): {
  url: string;
  headers: Record<string, string>;
} {
  switch (provider) {
    case "anthropic":
      return {
        url: "https://api.anthropic.com/v1/models?limit=1000",
        headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
      };
    case "openai":
      return {
        url: "https://api.openai.com/v1/models",
        headers: { Authorization: `Bearer ${apiKey}` }
      };
    case "google":
      return {
        url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
        headers: { "x-goog-api-key": apiKey }
      };
    case "openai-compatible":
      return {
        url: `${baseUrl}/models`,
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
      };
  }
}

type ModelListBody = {
  data?: Array<{ id?: unknown }>;
  models?: Array<{ name?: unknown; supportedGenerationMethods?: unknown }>;
};

/** Lists the models the key can use. Costs no tokens, so it doubles as the key test. */
export async function listAssistantModels(
  connection: AssistantConnection,
  options: FetchOptions = {}
): Promise<string[]> {
  const missing = missingConnectionPart(connection);
  if (missing) throw new AssistantError(missing, 400);

  const { url, headers } = modelListRequest(connection);
  const doFetch =
    connection.provider === "openai-compatible"
      ? createGuardedFetch(options)
      : (options.fetch ?? fetch);
  let response: Response;
  try {
    response = await doFetch(url, {
      headers,
      signal: AbortSignal.timeout(LIST_MODELS_TIMEOUT_MS)
    });
  } catch (error) {
    if (error instanceof AssistantError) throw error;
    throw new AssistantError(unreachableMessage(connection.provider), 502);
  }
  if (!response.ok) {
    throw new AssistantError(messageForStatus(connection.provider, response.status), 400);
  }
  const body = (await response.json().catch(() => null)) as ModelListBody | null;
  const ids =
    connection.provider === "google"
      ? (body?.models ?? [])
          .filter(
            (entry) =>
              Array.isArray(entry.supportedGenerationMethods) &&
              entry.supportedGenerationMethods.includes("generateContent")
          )
          .map((entry) => String(entry.name ?? "").replace(/^models\//, ""))
      : (body?.data ?? []).map((entry) => String(entry.id ?? ""));
  const models = Array.from(new Set(ids.filter(Boolean))).sort();
  if (models.length === 0) {
    throw new AssistantError(
      `${getAssistantProviderInfo(connection.provider).label} returned no models.`,
      502
    );
  }
  return models;
}

function unreachableMessage(provider: AssistantProvider) {
  return provider === "openai-compatible"
    ? "Could not reach the AI server. Check the server URL."
    : `Could not reach ${getAssistantProviderInfo(provider).label}. Try again later.`;
}

function messageForStatus(provider: AssistantProvider, status: number, detail?: string): string {
  const { label } = getAssistantProviderInfo(provider);
  if (status === 401 || status === 403) {
    return `${label} rejected the API key. Check it in the assistant settings.`;
  }
  if (status >= 500) return `${label} is temporarily unavailable. Try again later.`;
  const reason = detail?.trim().slice(0, MAX_PROVIDER_MESSAGE_LENGTH);
  if (reason) return `${label}: ${reason}`;
  // Providers use 429 for a short pause and for missing credit alike; only their text tells which.
  return status === 429
    ? `${label} is limiting requests, or the account's quota is used up.`
    : `${label} answered with an error (HTTP ${status}).`;
}

/** The text the chat shows when the model call fails. */
export function describeAssistantError(error: unknown, provider: AssistantProvider): string {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (cause instanceof AssistantError) return cause.message;
  if (APICallError.isInstance(cause)) {
    if (cause.cause instanceof AssistantError) return cause.cause.message;
    return cause.statusCode
      ? messageForStatus(provider, cause.statusCode, cause.message)
      : unreachableMessage(provider);
  }
  return "The assistant could not answer. Try again.";
}
