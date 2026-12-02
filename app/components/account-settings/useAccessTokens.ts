"use client";

import { useCallback, useEffect, useState } from "react";
import type { AccessTokenMetadata } from "@/lib/data";

type Options<Token extends AccessTokenMetadata> = {
  accountId?: string;
  /** Load the list only while the surrounding tab is showing an existing account. */
  enabled: boolean;
  request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  listPath: (accountId: string) => string;
  createPath: (accountId: string) => string;
  itemPath: (token: Token) => string;
  /** How the tokens are named in messages, e.g. "MCP token" / "MCP tokens". */
  noun: { singular: string; plural: string };
};

type CreateTokenResponse<Token> = {
  ok?: boolean;
  token?: Token;
  secret?: string;
  message?: string;
};

type ListTokensResponse<Token> = {
  ok?: boolean;
  tokens?: Token[];
  message?: string;
};

async function readError(response: Response) {
  const data = (await response.json().catch(() => null)) as { message?: string } | null;
  return data?.message ?? `Request failed (${response.status})`;
}

/**
 * A token's secret exists only in the create response, so it is kept here
 * until the next create replaces it or that token is deleted.
 */
export function useAccessTokens<Token extends AccessTokenMetadata = AccessTokenMetadata>({
  accountId,
  enabled,
  request,
  listPath,
  createPath,
  itemPath,
  noun
}: Options<Token>) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [created, setCreated] = useState<{ tokenId: string; secret: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState("");
  const [error, setError] = useState("");
  const { singular, plural } = noun;

  const load = useCallback(async () => {
    if (!accountId) {
      setTokens([]);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await request(listPath(accountId), { cache: "no-store" });
      if (!response.ok) {
        setError(await readError(response));
        return;
      }
      const data = (await response.json()) as ListTokensResponse<Token>;
      setTokens(data.ok && Array.isArray(data.tokens) ? data.tokens : []);
    } catch {
      setError(`Failed to load ${plural}.`);
    } finally {
      setLoading(false);
    }
  }, [accountId, listPath, plural, request]);

  useEffect(() => {
    if (enabled) {
      // The loader updates state synchronously before its request starts.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void load();
    }
  }, [enabled, load]);

  const create = useCallback(
    async (body: Record<string, unknown>) => {
      if (!accountId) return false;
      setCreating(true);
      setError("");
      setCreated(null);
      try {
        const response = await request(createPath(accountId), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
        const data = (await response.json().catch(() => null)) as CreateTokenResponse<Token> | null;
        if (!response.ok || !data?.ok || !data.token || !data.secret) {
          setError(data?.message ?? `Failed to create ${singular}.`);
          return false;
        }
        const token = data.token;
        setTokens((current) => [token, ...current.filter((item) => item.id !== token.id)]);
        setCreated({ tokenId: token.id, secret: data.secret });
        return true;
      } catch {
        setError(`Failed to create ${singular}.`);
        return false;
      } finally {
        setCreating(false);
      }
    },
    [accountId, createPath, request, singular]
  );

  const remove = useCallback(
    async (token: Token) => {
      const tokenId = token.id;
      const confirmed = window.confirm(`Delete this ${singular}?`);
      if (!confirmed) return;
      setDeletingId(tokenId);
      setError("");
      try {
        const response = await request(itemPath(token), { method: "DELETE" });
        if (!response.ok) {
          setError(await readError(response));
          return;
        }
        setTokens((current) => current.filter((item) => item.id !== tokenId));
        // A secret that no longer opens anything must not stay on screen.
        setCreated((current) => (current?.tokenId === tokenId ? null : current));
      } catch {
        setError(`Failed to delete ${singular}.`);
      } finally {
        setDeletingId("");
      }
    },
    [itemPath, request, singular]
  );

  return {
    tokens,
    createdSecret: created?.secret ?? "",
    loading,
    creating,
    deletingId,
    error,
    setError,
    create,
    remove
  };
}
