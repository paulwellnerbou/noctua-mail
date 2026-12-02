"use client";

import { useCallback, useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Badge, Button, Card, Flex, Link, Text, TextField } from "@radix-ui/themes";
import {
  buildAccountCalendarFeedTokenPath,
  buildAccountCalendarFeedTokensPath,
  buildCalendarFeedUrls
} from "@/lib/accountApiPaths";
import type { AccessTokenMetadata, AccountDateFormat } from "@/lib/data";
import TooltipIconButton from "@/app/components/TooltipIconButton";
import AccessTokenList from "@/app/components/account-settings/AccessTokenList";
import Field from "@/app/components/account-settings/Field";
import { useAccessTokens } from "@/app/components/account-settings/useAccessTokens";
import { useCopyFeedback } from "@/app/components/useCopyFeedback";

type Props = {
  accountId: string;
  isActive: boolean;
  accountDateFormat?: AccountDateFormat;
  apiFetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

const FEED_LINK_NOUN = { singular: "calendar feed link", plural: "calendar feed links" };

const buildFeedLinkPath = (token: AccessTokenMetadata) =>
  buildAccountCalendarFeedTokenPath(token.accountId, token.id);

export default function CalendarFeedSection({
  accountId,
  isActive,
  accountDateFormat,
  apiFetch
}: Props) {
  const request = apiFetch ?? fetch;
  const [label, setLabel] = useState("");
  const { copiedKey: copiedValue, copy } = useCopyFeedback();
  const { tokens, createdSecret, loading, creating, deletingId, error, create, remove } =
    useAccessTokens({
      accountId,
      enabled: isActive,
      request,
      listPath: buildAccountCalendarFeedTokensPath,
      createPath: buildAccountCalendarFeedTokensPath,
      itemPath: buildFeedLinkPath,
      noun: FEED_LINK_NOUN
    });
  const createdFeed = useMemo(
    () => (createdSecret ? buildCalendarFeedUrls(window.location.origin, createdSecret) : null),
    [createdSecret]
  );

  const handleCreate = useCallback(async () => {
    const created = await create({ label });
    if (created) setLabel("");
  }, [create, label]);

  return (
    <Flex direction="column" gap="3">
      <Flex align="center" gap="2">
        <Text size="3" weight="medium">
          Calendar feed
        </Text>
        <Badge size="1" color="gray" variant="soft">
          Read-only
        </Badge>
      </Flex>
      <Text size="2" color="gray">
        Subscribe to this account&apos;s calendar from another calendar app. Each link is a secret
        address: anyone who has it can read all events, so create one per app or device and delete
        it to revoke access.
      </Text>

      <Field label="Label">
        <Flex gap="2" align="center" wrap="wrap">
          <TextField.Root
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="My phone"
            style={{ flex: "1 1 220px" }}
          />
          <Button
            size="2"
            variant="soft"
            onClick={() => void handleCreate()}
            disabled={!label.trim() || creating}
          >
            {creating ? "Creating..." : "Create feed link"}
          </Button>
        </Flex>
      </Field>

      {createdFeed && (
        <Card variant="surface">
          <Flex direction="column" gap="2">
            <Text size="2" weight="medium">New feed link</Text>
            <Text size="1" color="gray">
              Copy this now. It will not be shown again.
            </Text>
            {[
              { caption: "Subscribe in a calendar app", value: createdFeed.webcalUrl, isLink: true },
              { caption: "Address to paste, e.g. into Google Calendar", value: createdFeed.url }
            ].map((entry) => (
              <Flex key={entry.value} direction="column" gap="1">
                <Text size="1" color="gray">{entry.caption}</Text>
                <Flex align="center" gap="2">
                  <Text
                    size="1"
                    style={{
                      fontFamily: "var(--default-mono-font-family)",
                      overflowWrap: "anywhere"
                    }}
                  >
                    {entry.isLink ? <Link href={entry.value}>{entry.value}</Link> : entry.value}
                  </Text>
                  <TooltipIconButton
                    size="1"
                    variant="soft"
                    onClick={() => void copy(entry.value)}
                    tooltip={copiedValue === entry.value ? "Copied" : "Copy"}
                  >
                    {copiedValue === entry.value ? <Check size={14} /> : <Copy size={14} />}
                  </TooltipIconButton>
                </Flex>
              </Flex>
            ))}
          </Flex>
        </Card>
      )}

      <AccessTokenList
        title="Active feed links"
        loadingText="Loading calendar feed links..."
        emptyText="No calendar feed links created for this account."
        suffixLabel="Link token ending in"
        tokens={tokens}
        loading={loading}
        deletingId={deletingId}
        showExpiry={false}
        accountDateFormat={accountDateFormat}
        onDelete={(token) => void remove(token)}
      />

      {error && (
        <Text size="2" color="red">
          {error}
        </Text>
      )}
    </Flex>
  );
}
