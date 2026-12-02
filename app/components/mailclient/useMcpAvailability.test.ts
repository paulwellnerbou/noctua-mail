import { describe, expect, test } from "bun:test";
import type { McpTokenMetadata } from "@/lib/data";
import { hasActiveMcpToken } from "./useMcpAvailability";

const NOW = 1_700_000_000_000;

function token(expiresAt: number | null): McpTokenMetadata {
  return {
    id: `tok-${String(expiresAt)}`,
    accountId: "acc-example",
    createdByUserId: "user-example",
    label: "Example client",
    tokenSuffix: "abcd",
    createdAt: NOW - 1000,
    expiresAt,
    lastUsedAt: null
  };
}

describe("hasActiveMcpToken", () => {
  test("is false without tokens", () => {
    expect(hasActiveMcpToken([], NOW)).toBe(false);
  });

  test("is false when every token has expired", () => {
    expect(hasActiveMcpToken([token(NOW - 1), token(NOW)], NOW)).toBe(false);
  });

  test("is true for a token that never expires", () => {
    expect(hasActiveMcpToken([token(NOW - 1), token(null)], NOW)).toBe(true);
  });

  test("is true for a token expiring in the future", () => {
    expect(hasActiveMcpToken([token(NOW + 1)], NOW)).toBe(true);
  });
});
