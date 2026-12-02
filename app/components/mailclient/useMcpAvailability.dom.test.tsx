// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useMcpAvailability } from "./useMcpAvailability";

afterEach(() => cleanup());

type Pending = { accountId: string; resolve: (hasToken: boolean) => void };

function createControlledFetch() {
  const pending: Pending[] = [];
  const apiFetch = (input: RequestInfo | URL) => {
    const accountId = String(input).match(/accounts\/([^/]+)\//)?.[1] ?? "";
    return new Promise<Response>((resolve) => {
      pending.push({
        accountId,
        resolve: (hasToken) =>
          resolve(
            new Response(
              JSON.stringify({ ok: true, tokens: hasToken ? [{ expiresAt: null }] : [] }),
              { headers: { "Content-Type": "application/json" } }
            )
          )
      });
    });
  };
  const answer = async (accountId: string, hasToken: boolean) => {
    const index = pending.findIndex((entry) => entry.accountId === accountId);
    if (index === -1) throw new Error(`No pending availability request for ${accountId}`);
    const [entry] = pending.splice(index, 1);
    await act(async () => entry.resolve(hasToken));
  };
  return { apiFetch, answer };
}

describe("useMcpAvailability", () => {
  it("is enabled once the active account reports a token", async () => {
    const { apiFetch, answer } = createControlledFetch();
    const { result } = renderHook(() =>
      useMcpAvailability({ activeAccountId: "acc-a", apiFetch })
    );
    expect(result.current.mcpEnabled).toBe(false);
    await answer("acc-a", true);
    expect(result.current.mcpEnabled).toBe(true);
  });

  it("ignores a late answer for the previous account after a switch", async () => {
    const { apiFetch, answer } = createControlledFetch();
    const { result, rerender } = renderHook(
      ({ accountId }) => useMcpAvailability({ activeAccountId: accountId, apiFetch }),
      { initialProps: { accountId: "acc-a" } }
    );
    rerender({ accountId: "acc-b" });
    await answer("acc-b", false);
    await answer("acc-a", true);
    expect(result.current.mcpEnabled).toBe(false);
  });

  it("keeps the current account enabled when a refresh for the previous one answers late", async () => {
    const { apiFetch, answer } = createControlledFetch();
    const { result, rerender } = renderHook(
      ({ accountId }) => useMcpAvailability({ activeAccountId: accountId, apiFetch }),
      { initialProps: { accountId: "acc-a" } }
    );
    await answer("acc-a", true);
    let refresh: Promise<void> = Promise.resolve();
    act(() => {
      refresh = result.current.refreshMcpAvailability();
    });
    rerender({ accountId: "acc-b" });
    await answer("acc-b", true);
    await answer("acc-a", true);
    await act(() => refresh);
    expect(result.current.mcpEnabled).toBe(true);
  });

  it("keeps the current account enabled when the previous one answers late without a token", async () => {
    const { apiFetch, answer } = createControlledFetch();
    const { result, rerender } = renderHook(
      ({ accountId }) => useMcpAvailability({ activeAccountId: accountId, apiFetch }),
      { initialProps: { accountId: "acc-a" } }
    );
    rerender({ accountId: "acc-b" });
    await answer("acc-b", true);
    await answer("acc-a", false);
    expect(result.current.mcpEnabled).toBe(true);
  });
});
