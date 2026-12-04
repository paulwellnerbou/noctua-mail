"use client";

import { Badge, Button, Card, Flex, Text } from "@radix-ui/themes";
import type { AccessTokenMetadata, AccountDateFormat } from "@/lib/data";
import { formatAccountTimestampLabel } from "@/lib/dateFormatting";

type ListedToken = AccessTokenMetadata & { accountEmail?: string };

type Props<Token extends ListedToken> = {
  title: string;
  loadingText: string;
  emptyText: string;
  /** Leads into the visible end of the secret, e.g. "Token ending in". */
  suffixLabel: string;
  tokens: Token[];
  loading: boolean;
  deletingId: string;
  showExpiry?: boolean;
  accountDateFormat?: AccountDateFormat;
  onDelete: (token: Token) => void;
};

export default function AccessTokenList<Token extends ListedToken>({
  title,
  loadingText,
  emptyText,
  suffixLabel,
  tokens,
  loading,
  deletingId,
  showExpiry = true,
  accountDateFormat,
  onDelete
}: Props<Token>) {
  return (
    <Flex direction="column" gap="3">
      <Flex align="center" justify="between">
        <Text size="3" weight="medium">{title}</Text>
        <Badge color="gray" variant="soft">
          {tokens.length}
        </Badge>
      </Flex>
      {loading ? (
        <Text size="2" color="gray">{loadingText}</Text>
      ) : tokens.length === 0 ? (
        <Text size="2" color="gray">{emptyText}</Text>
      ) : (
        tokens.map((token) => (
          <Card key={token.id}>
            <Flex direction="column" gap="2">
              <Flex align="center" justify="between" gap="3">
                <Flex direction="column" gap="1">
                  <Text size="2" weight="medium">{token.label}</Text>
                  <Text size="1" color="gray">
                    {suffixLabel} <code>{token.tokenSuffix}</code>
                  </Text>
                </Flex>
                <Button
                  size="1"
                  color="red"
                  variant="soft"
                  disabled={deletingId === token.id}
                  onClick={() => onDelete(token)}
                >
                  {deletingId === token.id ? "Deleting..." : "Delete"}
                </Button>
              </Flex>
              {token.accountEmail && (
                <Text size="1" color="gray">
                  Account: {token.accountEmail}
                </Text>
              )}
              <Text size="1" color="gray">
                Created: {formatAccountTimestampLabel(token.createdAt, accountDateFormat)}
              </Text>
              {showExpiry && (
                <Text size="1" color="gray">
                  Expires: {formatAccountTimestampLabel(token.expiresAt, accountDateFormat)}
                </Text>
              )}
              <Text size="1" color="gray">
                Last used: {formatAccountTimestampLabel(token.lastUsedAt, accountDateFormat)}
              </Text>
            </Flex>
          </Card>
        ))
      )}
    </Flex>
  );
}
