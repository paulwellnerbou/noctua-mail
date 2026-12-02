"use client";

import { useCallback, useEffect, useState } from "react";
import { buildAccountMcpTokensPath } from "@/lib/accountApiPaths";
import type { McpTokenMetadata } from "@/lib/data";

type ApiFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type UseMcpAvailabilityOptions = {
  activeAccountId: string;
  apiFetch: ApiFetch;
};

export function hasActiveMcpToken(tokens: McpTokenMetadata[], now = Date.now()) {
  return tokens.some((token) => token.expiresAt === null || token.expiresAt > now);
}

async function fetchMcpAvailability(apiFetch: ApiFetch, accountId: string) {
  try {
    const response = await apiFetch(buildAccountMcpTokensPath(accountId), { cache: "no-store" });
    const data = (await response.json()) as { ok?: boolean; tokens?: McpTokenMetadata[] };
    return data.ok === true && Array.isArray(data.tokens) && hasActiveMcpToken(data.tokens);
  } catch {
    return false;
  }
}

/** MCP counts as enabled for an account while it has at least one unexpired token. */
export function useMcpAvailability({ activeAccountId, apiFetch }: UseMcpAvailabilityOptions) {
  const [enabledAccountId, setEnabledAccountId] = useState<string | null>(null);

  const refreshMcpAvailability = useCallback(async () => {
    if (!activeAccountId) return;
    const enabled = await fetchMcpAvailability(apiFetch, activeAccountId);
    setEnabledAccountId(enabled ? activeAccountId : null);
  }, [activeAccountId, apiFetch]);

  useEffect(() => {
    if (!activeAccountId) return;
    let cancelled = false;
    void fetchMcpAvailability(apiFetch, activeAccountId).then((enabled) => {
      if (!cancelled) setEnabledAccountId(enabled ? activeAccountId : null);
    });
    return () => {
      cancelled = true;
    };
  }, [activeAccountId, apiFetch]);

  return {
    mcpEnabled: Boolean(activeAccountId) && enabledAccountId === activeAccountId,
    refreshMcpAvailability
  };
}
