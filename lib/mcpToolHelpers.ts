import type { EmbeddedResource } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export const ACCOUNT_ID_ARG = {
  accountId: z.string().trim().optional()
};

export function buildToolResult(
  summary: string,
  structuredContent: Record<string, unknown>,
  resources: EmbeddedResource[] = []
) {
  return {
    content: [{ type: "text" as const, text: summary }, ...resources],
    structuredContent
  };
}
