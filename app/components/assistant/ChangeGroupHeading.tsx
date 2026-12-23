import { Badge } from "@radix-ui/themes";
import { Folder } from "lucide-react";
import TopicBadge from "@/app/components/mailclient/TopicBadge";
import MessageBadge, {
  type MessageBadgeKind
} from "@/app/components/mailclient/message/MessageBadge";
import type { MailChangeAction } from "@/lib/assistant/changes";
import { badgeColors } from "@/lib/ui/badgeColors";
import type { ChangeGroup } from "./mailChangeGroups";
import styles from "./AssistantPanel.module.css";

const ACTIONS: Record<MailChangeAction, { text: string; badge?: MessageBadgeKind }> = {
  move: { text: "Move to" },
  add_topic: { text: "Add topic" },
  remove_topic: { text: "Remove topic" },
  mark_read: { text: "Mark as read" },
  mark_unread: { text: "Mark as unread" },
  flag: { text: "Mark as", badge: "flagged" },
  unflag: { text: "Remove", badge: "flagged" },
  mark_todo: { text: "Mark as", badge: "todo" },
  mark_done: { text: "Mark as", badge: "done" },
  clear_todo: { text: "Clear", badge: "todo" }
};

/** Says what the changes of a group do, for example "Move to" and the folder. */
export default function ChangeGroupHeading({ group }: { group: ChangeGroup }) {
  const { text, badge } = ACTIONS[group.action];
  return (
    <>
      {text}{" "}
      {badge && <MessageBadge kind={badge} showLabel />}
      {group.targetTopic && <TopicBadge topic={group.targetTopic} />}
      {group.action === "move" && (
        <Badge size="1" variant="soft" color={badgeColors.folder} title={group.targetName}>
          <Folder size={12} className={styles.folderIcon} />
          <span className={styles.changeText}>{group.targetName}</span>
        </Badge>
      )}
    </>
  );
}
