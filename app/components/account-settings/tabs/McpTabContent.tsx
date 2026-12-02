"use client";

import { useCallback, useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Box, Button, Card, Flex, Select, Text, TextField } from "@radix-ui/themes";
import {
  buildAccountMcpTokensPath,
  buildMcpTokenPath,
  buildMcpTokensPath
} from "@/lib/accountApiPaths";
import type { AccountDateFormat, AccountLabeledAccessTokenMetadata } from "@/lib/data";
import TooltipIconButton from "@/app/components/TooltipIconButton";
import AccessTokenList from "@/app/components/account-settings/AccessTokenList";
import McpClientSetup from "@/app/components/account-settings/McpClientSetup";
import { useAccessTokens } from "@/app/components/account-settings/useAccessTokens";
import { useCopyFeedback } from "@/app/components/useCopyFeedback";

type Props = {
  accountId?: string;
  isActive: boolean;
  isExistingAccount: boolean;
  accountDateFormat?: AccountDateFormat;
  apiFetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onClose: () => void;
};

const MCP_TOKEN_NOUN = { singular: "MCP token", plural: "MCP tokens" };

const buildListedMcpTokenPath = (token: AccountLabeledAccessTokenMetadata) =>
  buildMcpTokenPath(token.id);

const EXPIRY_PRESETS = [
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "180d", label: "180 days" },
  { value: "never", label: "Never" },
  { value: "custom", label: "Custom" }
] as const;

function toDateTimeLocalValue(value: number) {
  const date = new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

function expiryFromPreset(
  preset: (typeof EXPIRY_PRESETS)[number]["value"],
  customDateTime: string
) {
  if (preset === "never") return null;
  if (preset === "custom") {
    return customDateTime ? new Date(customDateTime).getTime() : Number.NaN;
  }
  const days = Number.parseInt(preset, 10);
  if (!Number.isFinite(days) || days <= 0) return Number.NaN;
  return Date.now() + days * 24 * 60 * 60 * 1000;
}

export default function McpTabContent({
  accountId,
  isActive,
  isExistingAccount,
  accountDateFormat,
  apiFetch,
  onClose
}: Props) {
  const request = apiFetch ?? fetch;
  const [label, setLabel] = useState("");
  const [expiryPreset, setExpiryPreset] = useState<(typeof EXPIRY_PRESETS)[number]["value"]>("180d");
  const [customExpiresAt, setCustomExpiresAt] = useState(() =>
    toDateTimeLocalValue(Date.now() + 180 * 24 * 60 * 60 * 1000)
  );
  const { copiedKey: copiedValue, copy: handleCopy } = useCopyFeedback();
  const {
    tokens,
    createdSecret,
    loading,
    creating,
    deletingId,
    error,
    setError,
    create,
    remove
  } = useAccessTokens<AccountLabeledAccessTokenMetadata>({
    accountId,
    enabled: isActive && isExistingAccount,
    request,
    // Listed across all the user's accounts; created for this account only.
    listPath: buildMcpTokensPath,
    createPath: buildAccountMcpTokensPath,
    itemPath: buildListedMcpTokenPath,
    noun: MCP_TOKEN_NOUN
  });
  const serverUrl = useMemo(() => {
    if (typeof window === "undefined") return "/api/mcp";
    return `${window.location.origin}/api/mcp`;
  }, []);

  const handleCreate = useCallback(async () => {
    const expiresAt = expiryFromPreset(expiryPreset, customExpiresAt);
    if (Number.isNaN(expiresAt)) {
      setError("Choose a valid token expiry.");
      return;
    }
    const created = await create({ label, expiresAt });
    if (!created) return;
    setLabel("");
    setExpiryPreset("180d");
    setCustomExpiresAt(toDateTimeLocalValue(Date.now() + 180 * 24 * 60 * 60 * 1000));
  }, [create, customExpiresAt, expiryPreset, label, setError]);

  if (!isExistingAccount) {
    return null;
  }

  return (
    <Flex direction="column" gap="4" style={{ height: "100%", minHeight: 0 }}>
      <div style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto", padding: "var(--space-2)" }}>
        <Card>
          <Flex direction="column" gap="3">
            <Text size="3" weight="medium">MCP server</Text>
            <Text size="2" color="gray">
              Use the MCP endpoint below with an <code>Authorization: Bearer &lt;token&gt;</code> header.
            </Text>
            <Flex align="center" gap="2" wrap="wrap">
              <Text size="2" style={{ fontFamily: "var(--default-mono-font-family)" }}>
                {serverUrl}
              </Text>
              <TooltipIconButton
                size="1"
                variant="soft"
                onClick={() => void handleCopy(serverUrl)}
                tooltip={copiedValue === serverUrl ? "Copied server URL" : "Copy server URL"}
              >
                {copiedValue === serverUrl ? <Check size={14} /> : <Copy size={14} />}
              </TooltipIconButton>
            </Flex>
          </Flex>
        </Card>

        <Card style={{ marginTop: "var(--space-4)" }}>
          <Flex direction="column" gap="3">
            <Text size="3" weight="medium">Create token</Text>
            <Flex direction="column" gap="2">
              <Text size="2" color="gray">Label</Text>
              <TextField.Root
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="My MCP client"
              />
            </Flex>
            <Flex direction="column" gap="2">
              <Text size="2" color="gray">Expiry</Text>
              <Select.Root value={expiryPreset} onValueChange={(value) => setExpiryPreset(value as typeof expiryPreset)}>
                <Select.Trigger />
                <Select.Content position="popper">
                  {EXPIRY_PRESETS.map((preset) => (
                    <Select.Item key={preset.value} value={preset.value}>
                      {preset.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </Flex>
            {expiryPreset === "custom" && (
              <Flex direction="column" gap="2">
                <Text size="2" color="gray">Custom expiry</Text>
                <TextField.Root
                  type="datetime-local"
                  value={customExpiresAt}
                  onChange={(event) => setCustomExpiresAt(event.target.value)}
                />
              </Flex>
            )}
            <Flex align="center" gap="2" wrap="wrap">
              <Button
                onClick={() => void handleCreate()}
                disabled={!accountId || !label.trim() || creating}
              >
                {creating ? "Creating..." : "Create token"}
              </Button>
              <Text size="1" color="gray">
                The token secret is shown once and cannot be retrieved later.
              </Text>
            </Flex>
            {createdSecret && (
              <Card variant="surface">
                <Flex direction="column" gap="2">
                  <Text size="2" weight="medium">New token</Text>
                  <Text size="1" color="gray">
                    Copy this now. It will not be shown again.
                  </Text>
                  <Text
                    size="1"
                    style={{
                      fontFamily: "var(--default-mono-font-family)",
                      overflowWrap: "anywhere"
                    }}
                  >
                    {createdSecret}
                  </Text>
                  <Flex>
                    <TooltipIconButton
                      size="1"
                      variant="soft"
                      onClick={() => void handleCopy(createdSecret)}
                      tooltip={copiedValue === createdSecret ? "Copied token" : "Copy token"}
                    >
                      {copiedValue === createdSecret ? <Check size={14} /> : <Copy size={14} />}
                    </TooltipIconButton>
                  </Flex>
                </Flex>
              </Card>
            )}
          </Flex>
        </Card>

        <Box mt="4">
          <McpClientSetup serverUrl={serverUrl} token={createdSecret || null} />
        </Box>

        <Box mt="4">
          <AccessTokenList
            title="Active tokens"
            loadingText="Loading MCP tokens..."
            emptyText="No active MCP tokens."
            suffixLabel="Token ending in"
            tokens={tokens}
            loading={loading}
            deletingId={deletingId}
            accountDateFormat={accountDateFormat}
            onDelete={(token) => void remove(token)}
          />
        </Box>

        {error && (
          <Text size="2" color="red" style={{ marginTop: "var(--space-3)", display: "block" }}>
            {error}
          </Text>
        )}
      </div>

      <Flex
        justify="end"
        style={{ paddingTop: "var(--space-3)", borderTop: "1px solid var(--gray-a5)", flexShrink: 0 }}
      >
        <Button size="2" variant="soft" color="gray" onClick={onClose}>
          Close
        </Button>
      </Flex>
    </Flex>
  );
}
