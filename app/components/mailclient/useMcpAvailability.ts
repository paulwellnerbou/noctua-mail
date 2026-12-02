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
  // Keyed by account, so an answer that arrives after an account switch only updates its own account.
  const [availabilityByAccount, setAvailabilityByAccount] = useState<Record<string, boolean>>({});

  const storeAvailability = useCallback((accountId: string, enabled: boolean) => {
    setAvailabilityByAccount((current) =>
      current[accountId] === enabled ? current : { ...current, [accountId]: enabled }
    );
  }, []);

  const refreshMcpAvailability = useCallback(async () => {
    if (!activeAccountId) return;
    storeAvailability(activeAccountId, await fetchMcpAvailability(apiFetch, activeAccountId));
  }, [activeAccountId, apiFetch, storeAvailability]);

  useEffect(() => {
    if (!activeAccountId) return;
    void fetchMcpAvailability(apiFetch, activeAccountId).then((enabled) =>
      storeAvailability(activeAccountId, enabled)
    );
  }, [activeAccountId, apiFetch, storeAvailability]);

  return {
    mcpEnabled: Boolean(activeAccountId) && availabilityByAccount[activeAccountId] === true,
    refreshMcpAvailability
  };
}
