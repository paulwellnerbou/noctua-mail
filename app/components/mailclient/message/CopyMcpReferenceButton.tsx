"use client";

import type { ComponentPropsWithoutRef } from "react";
import { Bot, Check } from "lucide-react";
import type { Message } from "@/lib/data";
import TooltipIconButton from "@/app/components/TooltipIconButton";
import { useCopyFeedback } from "@/app/components/useCopyFeedback";

type CopyMcpReferenceButtonProps = {
  message: Message;
  size: ComponentPropsWithoutRef<typeof TooltipIconButton>["size"];
  iconSize: number;
};

/** Keys match the single-message MCP tool arguments (`flag_message`, `create_draft_message`, …). */
function buildMcpMessageReference(message: Pick<Message, "id" | "accountId">) {
  return JSON.stringify({ accountId: message.accountId, messageId: message.id });
}

export default function CopyMcpReferenceButton({
  message,
  size,
  iconSize
}: CopyMcpReferenceButtonProps) {
  const { copiedKey, copy } = useCopyFeedback();
  const copied = copiedKey !== null;

  return (
    <TooltipIconButton
      size={size}
      variant="ghost"
      color={copied ? "green" : "gray"}
      tooltip={copied ? "Copied" : "Copy reference for MCP/AI clients"}
      aria-label="Copy reference for MCP/AI clients"
      onClick={(event) => {
        event.stopPropagation();
        void copy(buildMcpMessageReference(message));
      }}
    >
      {copied ? <Check size={iconSize} /> : <Bot size={iconSize} />}
    </TooltipIconButton>
  );
}
