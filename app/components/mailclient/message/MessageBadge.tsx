import type React from "react";
import { CalendarDays, Flag, Sparkles, Square, SquareCheckBig } from "lucide-react";
import { Badge } from "@radix-ui/themes";
import { getFlagBadgeColor } from "@/lib/ui/badgeColors";
import styles from "./MessageBadge.module.css";

export type MessageBadgeKind = "flagged" | "todo" | "done" | "calendar" | "ai-modified";

export type MessageBadgeProps = {
  kind: MessageBadgeKind;
  showLabel?: boolean;
  onClick?: (event: React.MouseEvent) => void;
};

const badgeConfig: Record<
  MessageBadgeKind,
  { icon: React.ElementType; label: string; title?: string; clickTitle?: string }
> = {
  flagged: { icon: Flag, label: "Flagged", clickTitle: "Unflag message" },
  todo: { icon: Square, label: "To-Do", clickTitle: "Mark as Done" },
  done: { icon: SquareCheckBig, label: "Done", clickTitle: "Mark as To-Do" },
  calendar: { icon: CalendarDays, label: "Calendar Invite", title: "Calendar Invite" },
  "ai-modified": { icon: Sparkles, label: "AI Modified", title: "Modified over MCP" }
};

export default function MessageBadge({ kind, showLabel = false, onClick }: MessageBadgeProps) {
  const config = badgeConfig[kind];
  const Icon = config.icon;

  if (onClick) {
    const clickTitle = config.clickTitle ?? config.title;
    return (
      <Badge
        size="1"
        variant="soft"
        color={getFlagBadgeColor(kind)}
        className={styles.badge}
        asChild
      >
        <button
          type="button"
          className={styles.flagBadgeButton}
          title={clickTitle}
          aria-label={clickTitle}
          onClick={(event) => {
            event.stopPropagation();
            onClick(event);
          }}
        >
          <Icon size={12} />
          {showLabel && config.label}
        </button>
      </Badge>
    );
  }

  return (
    <Badge
      size="1"
      variant="soft"
      color={getFlagBadgeColor(kind)}
      className={styles.badge}
      title={config.title ?? config.label}
    >
      <Icon size={12} />
      {showLabel && config.label}
    </Badge>
  );
}
