"use client";

import { useEffect, useRef, useState } from "react";
import type { ComponentPropsWithoutRef } from "react";
import { Bot, Check } from "lucide-react";
import type { Message } from "@/lib/data";
import TooltipIconButton from "@/app/components/TooltipIconButton";

type CopyMcpReferenceButtonProps = {
  message: Message;
  size: ComponentPropsWithoutRef<typeof TooltipIconButton>["size"];
  iconSize: number;
};

/** Keys match the MCP tool arguments, so a client can pass the reference through unchanged. */
export function buildMcpMessageReference(message: Pick<Message, "id" | "accountId">) {
  return JSON.stringify({ accountId: message.accountId, messageId: message.id });
}

export default function CopyMcpReferenceButton({
  message,
  size,
  iconSize
}: CopyMcpReferenceButtonProps) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  return (
    <TooltipIconButton
      size={size}
      variant="ghost"
      color={copied ? "green" : "gray"}
      tooltip={copied ? "Copied" : "Copy reference for MCP/AI clients"}
      aria-label="Copy reference for MCP/AI clients"
      onClick={async (event) => {
        event.stopPropagation();
        try {
          await navigator.clipboard.writeText(buildMcpMessageReference(message));
        } catch {
          return;
        }
        setCopied(true);
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          resetTimerRef.current = null;
        }, 1200);
      }}
    >
      {copied ? <Check size={iconSize} /> : <Bot size={iconSize} />}
    </TooltipIconButton>
  );
}
