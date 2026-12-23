"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { Button, Callout, Flex, Heading, Select, Spinner, Text, TextArea } from "@radix-ui/themes";
import { ArrowUp, Info, MessageSquarePlus, Square, X, XCircle } from "lucide-react";
import TooltipIconButton from "@/app/components/TooltipIconButton";
import {
  calendarAccountLabel,
  type CalendarAccount
} from "@/app/components/calendar/calendarAccounts";
import type { MailUpdates } from "@/lib/assistant/changes";
import type { AssistantUIMessage } from "@/lib/assistant/chat";
import { ASSISTANT_CHAT_PATH } from "@/lib/assistant/providers";
import { resolveDeviceCalendarTimeZone } from "@/lib/calendarTimezones";
import { useSyncedRef } from "@/lib/ui/latestRef";
import AssistantMarkdown from "./AssistantMarkdown";
import MailChangesCard from "./MailChangesCard";
import {
  collectMails,
  collectTopics,
  describeChatError,
  describeEnd,
  describeRunningStep,
  describeSources,
  getProposal,
  keepUsedCards
} from "./assistantMessages";
import { useAssistantSettings, type ApiFetch } from "./useAssistantSettings";
import styles from "./AssistantPanel.module.css";

const ALL_ACCOUNTS = "all";
const RENDER_THROTTLE_MS = 50;

const PRESETS = [
  { label: "Important", question: "What is important in my mail of the last 7 days?" },
  {
    label: "Possible spam",
    question: "Which mails of the last 14 days outside the spam folder could be spam or phishing?"
  },
  {
    label: "Sort my inbox",
    question:
      "Sort my inbox: which mails should get a topic or be moved to another folder? Propose the changes with my existing topics and folders."
  },
  {
    label: "Waiting for my reply",
    question: "Which mails of the last 14 days are still waiting for a reply from me?"
  }
];

type Props = {
  accounts: CalendarAccount[];
  /** False while the panel is hidden or covered; turning true reloads the settings. */
  active: boolean;
  apiFetch: ApiFetch;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenMail: (messageId: string, accountId: string) => void;
  /** Shows the mails with a topic. */
  onOpenTopic: (topicId: string, accountId: string) => void;
  /** Called with the Message-IDs of mails right before they are moved, in any account. */
  onBeforeMove: (messageIds: string[]) => void;
  /** Called after the user applied or undid changes, possibly in other accounts too. */
  onMailChanged: (updates: MailUpdates[]) => void;
};

export default function AssistantPanel({
  accounts,
  active,
  apiFetch,
  onClose,
  onOpenSettings,
  onOpenMail,
  onOpenTopic,
  onBeforeMove,
  onMailChanged
}: Props) {
  const {
    settings,
    error: settingsError,
    current: settingsCurrent
  } = useAssistantSettings(apiFetch, active);
  const [transport] = useState(
    () =>
      new DefaultChatTransport<AssistantUIMessage>({
        api: ASSISTANT_CHAT_PATH,
        // Bun's fetch type also has `preconnect`, which the transport never calls.
        fetch: apiFetch as typeof fetch
      })
  );
  const {
    messages,
    sendMessage,
    regenerate,
    stop,
    status,
    error,
    setMessages,
    clearError,
    addToolOutput
  } = useChat<AssistantUIMessage>({ transport, throttle: RENDER_THROTTLE_MS });
  // Applying takes a while, and the user can switch accounts meanwhile.
  const onMailChangedRef = useRef(onMailChanged);
  useSyncedRef(onMailChangedRef, onMailChanged);
  const [busyCards, setBusyCards] = useState(0);
  const [input, setInput] = useState("");
  const [scope, setScope] = useState(ALL_ACCOUNTS);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const followsEndRef = useRef(true);

  const mails = useMemo(() => collectMails(messages), [messages]);
  const topics = useMemo(() => collectTopics(messages), [messages]);
  const usableAccounts = accounts.filter(
    (account) => !settings?.excludedAccountIds.includes(account.id)
  );
  const scopeAccount = usableAccounts.find((account) => account.id === scope);
  const running = status === "submitted" || status === "streaming";
  const configured = settings?.configured ?? false;

  useEffect(() => {
    if (active && configured) inputRef.current?.focus();
  }, [active, configured]);

  useEffect(() => {
    const list = listRef.current;
    if (list && followsEndRef.current) list.scrollTop = list.scrollHeight;
  }, [messages, status, error]);

  const startOver = useCallback(() => {
    void stop();
    clearError();
    setMessages([]);
  }, [stop, clearError, setMessages]);

  // Every question sends the earlier mails along, so a conversation must not
  // outlive a change of who receives them or of the accounts they may come from.
  const dataFlow =
    settings &&
    JSON.stringify([settings.provider, settings.baseUrl, settings.excludedAccountIds]);
  const dataFlowRef = useRef(dataFlow);
  useEffect(() => {
    if (dataFlowRef.current && dataFlowRef.current !== dataFlow) startOver();
    dataFlowRef.current = dataFlow;
  }, [dataFlow, startOver]);

  const requestOptions = () => ({
    body: { accountId: scopeAccount?.id, timeZone: resolveDeviceCalendarTimeZone() }
  });

  const ask = (question: string) => {
    const text = question.trim();
    if (!text || running || !settingsCurrent) return;
    followsEndRef.current = true;
    setInput("");
    void sendMessage({ text }, requestOptions());
  };

  const tryAgain = () => {
    const kept = keepUsedCards(messages.at(-1));
    if (!kept) return void regenerate(requestOptions());
    setMessages([...messages.slice(0, -1), kept]);
    void sendMessage(undefined, requestOptions());
  };

  const accountLabel = (accountId: string) => {
    const account = accounts.find((entry) => entry.id === accountId);
    return account && accounts.length > 1 ? calendarAccountLabel(account) : "";
  };

  const renderMessage = (message: AssistantUIMessage, isLast: boolean) => {
    if (message.role === "user") {
      return (
        <div key={message.id} className={styles.question}>
          {message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")}
        </div>
      );
    }
    const finished = !isLast || !running;
    const sources = finished ? describeSources(message) : "";
    // A failed answer has its own error message below.
    const end = finished && !(isLast && error) ? describeEnd(message) : "";
    return (
      <div key={message.id} className={styles.answer}>
        {message.parts.map((part, index) => {
          if (part.type === "text" && part.text) {
            return (
              <AssistantMarkdown
                key={index}
                text={part.text}
                mails={mails}
                topics={topics}
                accountLabel={accountLabel}
                onOpenMail={onOpenMail}
                onOpenTopic={onOpenTopic}
              />
            );
          }
          const proposal = getProposal(part);
          if (!proposal || part.type !== "tool-propose_changes") return null;
          return (
            <MailChangesCard
              key={part.toolCallId}
              proposal={proposal}
              disabled={!finished}
              apiFetch={apiFetch}
              accountLabel={accountLabel}
              onOpenMail={onOpenMail}
              onBusyChange={(busy) => setBusyCards((count) => count + (busy ? 1 : -1))}
              onBeforeMove={onBeforeMove}
              // Kept in the conversation, so that the assistant learns the outcome.
              onRecorded={(output) =>
                void addToolOutput({
                  tool: "propose_changes",
                  toolCallId: part.toolCallId,
                  output
                })
              }
              onMailChanged={(updates) => onMailChangedRef.current(updates)}
            />
          );
        })}
        {end && (
          <Text as="p" size="1" color="amber">
            {end}
          </Text>
        )}
        {sources && (
          <Text as="p" size="1" color="gray">
            {sources}
          </Text>
        )}
      </div>
    );
  };

  const runningStep = running ? describeRunningStep(messages.at(-1)) : "";

  const renderBody = () => {
    if (!settings || settingsError) {
      return (
        <Flex direction="column" gap="3" p="4">
          <Text size="2" color={settingsError ? "red" : "gray"}>
            {settingsError || "Loading…"}
          </Text>
        </Flex>
      );
    }
    if (!configured) {
      return (
        <Flex direction="column" gap="3" p="4" align="start">
          <Text size="2">
            Ask questions about your mail in all of your accounts. The assistant works with your own
            AI account, which you set up once.
          </Text>
          <Button size="2" onClick={onOpenSettings}>
            Set up assistant
          </Button>
        </Flex>
      );
    }
    return (
      <>
        <div
          ref={listRef}
          className={styles.messages}
          aria-live="polite"
          onScroll={({ currentTarget: list }) => {
            followsEndRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
          }}
        >
          {messages.length === 0 && (
            <Flex direction="column" gap="2" align="start">
              <Text size="2" color="gray">
                What would you like to know about your mail?
              </Text>
              {PRESETS.map((preset) => (
                <Button
                  key={preset.label}
                  size="2"
                  variant="soft"
                  title={preset.question}
                  onClick={() => ask(preset.question)}
                >
                  {preset.label}
                </Button>
              ))}
            </Flex>
          )}
          {messages.map((message, index) => renderMessage(message, index === messages.length - 1))}
          {runningStep && (
            <Flex align="center" gap="2">
              <Spinner size="1" />
              <Text size="1" color="gray">
                {runningStep}
              </Text>
            </Flex>
          )}
          {error && (
            <Callout.Root color="red" size="1">
              <Callout.Icon>
                <XCircle size={14} />
              </Callout.Icon>
              <Callout.Text>{describeChatError(error)}</Callout.Text>
              <Flex>
                <Button
                  size="1"
                  variant="soft"
                  color="red"
                  // Until a card is done, the answer does not tell what became of it.
                  disabled={!settingsCurrent || busyCards > 0}
                  onClick={tryAgain}
                >
                  Try again
                </Button>
              </Flex>
            </Callout.Root>
          )}
        </div>
        <form
          className={styles.composer}
          onSubmit={(event) => {
            event.preventDefault();
            ask(input);
          }}
        >
          <TextArea
            ref={inputRef}
            aria-label="Question about your mail"
            placeholder="Ask about your mail"
            value={input}
            rows={2}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              ask(input);
            }}
          />
          <Flex align="center" justify="between" gap="2">
            {usableAccounts.length > 1 ? (
              <Select.Root size="1" value={scopeAccount?.id ?? ALL_ACCOUNTS} onValueChange={setScope}>
                <Select.Trigger
                  variant="soft"
                  color="gray"
                  aria-label="Accounts to ask about"
                  className={styles.scope}
                />
                <Select.Content position="popper">
                  <Select.Item value={ALL_ACCOUNTS}>All accounts</Select.Item>
                  {usableAccounts.map((account) => (
                    <Select.Item key={account.id} value={account.id}>
                      {calendarAccountLabel(account)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            ) : (
              <span />
            )}
            {running ? (
              <TooltipIconButton
                key="stop"
                type="button"
                size="1"
                variant="soft"
                tooltip="Stop"
                onClick={() => void stop()}
              >
                <Square size={12} />
              </TooltipIconButton>
            ) : (
              <TooltipIconButton
                key="send"
                type="submit"
                size="1"
                tooltip="Ask"
                disabled={!input.trim()}
              >
                <ArrowUp size={14} />
              </TooltipIconButton>
            )}
          </Flex>
          <Flex align="center" gap="1">
            <Info size={11} />
            <Text size="1" color="gray">
              Can make mistakes. It changes mail only when you click Apply.
            </Text>
          </Flex>
        </form>
      </>
    );
  };

  return (
    <aside className={styles.panel} aria-label="Assistant">
      <Flex align="center" justify="between" className={styles.header}>
        <Heading size="2">Assistant</Heading>
        <Flex gap="2" align="center">
          {messages.length > 0 && (
            <TooltipIconButton
              size="1"
              variant="ghost"
              color="gray"
              tooltip="New conversation"
              onClick={() => {
                startOver();
                inputRef.current?.focus();
              }}
            >
              <MessageSquarePlus size={14} />
            </TooltipIconButton>
          )}
          <TooltipIconButton
            size="1"
            variant="ghost"
            color="gray"
            tooltip="Close assistant"
            onClick={onClose}
          >
            <X size={15} />
          </TooltipIconButton>
        </Flex>
      </Flex>
      {renderBody()}
    </aside>
  );
}
