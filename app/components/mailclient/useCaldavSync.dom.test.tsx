// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Account } from "@/lib/data";
import { useCaldavSync } from "./useCaldavSync";

afterEach(cleanup);

function account(id: string, caldavUrl?: string): Account {
  const server = { host: "mail.example.test", port: 993, secure: true, user: "", password: "" };
  return {
    id,
    name: id,
    email: `${id}@example.test`,
    avatar: "",
    imap: server,
    smtp: server,
    caldav: caldavUrl ? { url: caldavUrl, user: "", password: "" } : undefined
  };
}

const buildAccounts = () => [
  account("acc-1", "https://caldav.example.test/1/"),
  account("acc-2"),
  account("acc-3", "https://caldav.example.test/3/")
];

async function renderSync(enabled: boolean) {
  const synced: string[] = [];
  const apiFetch = async (input: RequestInfo | URL) => {
    synced.push(/accounts\/([^/]+)\/calendar\/sync/.exec(String(input))?.[1] ?? String(input));
    return Response.json({ ok: true });
  };
  const { rerender } = renderHook(
    (accounts: Account[]) => useCaldavSync({ accounts, enabled, apiFetch }),
    { initialProps: buildAccounts() }
  );
  await act(async () => {});
  return { synced, rerender };
}

describe("useCaldavSync", () => {
  it("syncs every account that has a CalDAV calendar", async () => {
    const { synced } = await renderSync(true);
    expect(synced).toEqual(["acc-1", "acc-3"]);
  });

  it("does not sync again when the account list is reloaded unchanged", async () => {
    const { synced, rerender } = await renderSync(true);
    rerender(buildAccounts());
    await act(async () => {});
    expect(synced).toHaveLength(2);
  });

  it("waits until it is enabled", async () => {
    const { synced } = await renderSync(false);
    expect(synced).toEqual([]);
  });
});
