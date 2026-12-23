"use client";

import { useState } from "react";
import { Button, Callout, Flex, Link, Select, Switch, Text, TextField } from "@radix-ui/themes";
import { Bot, CheckCircle, Info, XCircle } from "lucide-react";
import Field from "@/app/components/account-settings/Field";
import PasswordField from "@/app/components/PasswordField";
import {
  useAssistantSettings,
  type ApiFetch
} from "@/app/components/assistant/useAssistantSettings";
import AccountLabel from "@/app/components/mailclient/AccountLabel";
import {
  ASSISTANT_MODELS_PATH,
  ASSISTANT_PROVIDERS,
  getAssistantProviderInfo,
  type AssistantProvider,
  type AssistantSettingsView
} from "@/lib/assistant/providers";
import type { Account } from "@/lib/data";

type Props = {
  accounts: Account[];
  apiFetch: ApiFetch;
  onClose: () => void;
  onNotifySuccess?: (title: string, description: string) => void;
};

type Draft = Pick<
  AssistantSettingsView,
  "provider" | "model" | "baseUrl" | "excludedAccountIds"
> & { apiKey: string };

type Result = { ok: boolean; message: string };

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "The request failed.";

export default function AssistantTabContent({
  accounts,
  apiFetch,
  onClose,
  onNotifySuccess
}: Props) {
  const { settings, error, update } = useAssistantSettings(apiFetch, true);
  const [changes, setChanges] = useState<Partial<Draft>>({});
  const [models, setModels] = useState<string[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | "remove" | null>(null);

  if (!settings) {
    return (
      <Text size="2" color={error ? "red" : "gray"}>
        {error || "Loading…"}
      </Text>
    );
  }

  const draft: Draft = {
    provider: settings.provider,
    model: settings.model,
    baseUrl: settings.baseUrl,
    excludedAccountIds: settings.excludedAccountIds,
    apiKey: "",
    ...changes
  };
  const provider = getAssistantProviderInfo(draft.provider);
  const needsServerUrl = draft.provider === "openai-compatible";
  // The server keeps a saved key only for the provider and server it belongs to.
  const savedKeyApplies =
    settings.hasApiKey &&
    draft.provider === settings.provider &&
    draft.baseUrl.trim() === settings.baseUrl;
  const canConnect = needsServerUrl
    ? Boolean(draft.baseUrl.trim())
    : Boolean(draft.apiKey.trim()) || savedKeyApplies;
  const modelOptions =
    draft.model && !models.includes(draft.model) ? [draft.model, ...models] : models;

  const change = (patch: Partial<Draft>) => {
    setChanges((current) => ({ ...current, ...patch }));
    setResult(null);
  };

  const changeProvider = (next: AssistantProvider) => {
    setModels([]);
    change({
      provider: next,
      model:
        next === settings.provider ? settings.model : getAssistantProviderInfo(next).defaultModel,
      baseUrl: next === settings.provider ? settings.baseUrl : "",
      apiKey: ""
    });
  };

  const run = async (kind: NonNullable<typeof busy>, action: () => Promise<void>) => {
    setBusy(kind);
    setResult(null);
    try {
      await action();
    } catch (reason) {
      setResult({ ok: false, message: errorText(reason) });
    } finally {
      setBusy(null);
    }
  };

  const testKey = () =>
    run("test", async () => {
      const response = await apiFetch(ASSISTANT_MODELS_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft)
      });
      const body = (await response.json().catch(() => null)) as {
        models?: string[];
        message?: string;
      } | null;
      if (!response.ok || !body?.models) {
        throw new Error(body?.message ?? `The test failed (HTTP ${response.status}).`);
      }
      setModels(body.models);
      setResult({
        ok: true,
        message:
          draft.model && !body.models.includes(draft.model)
            ? `Connected, but “${draft.model}” is not among the available models. Choose another one.`
            : `Connected. ${body.models.length} models available.`
      });
    });

  const save = () =>
    run("save", async () => {
      await update({
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft)
      });
      onNotifySuccess?.("Assistant saved", "Your assistant settings have been saved.");
      onClose();
    });

  const remove = () =>
    run("remove", async () => {
      await update({ method: "DELETE" });
      setChanges({});
      setModels([]);
    });

  const toggleAccount = (accountId: string, included: boolean) =>
    change({
      excludedAccountIds: included
        ? draft.excludedAccountIds.filter((id) => id !== accountId)
        : [...draft.excludedAccountIds, accountId]
    });

  return (
    <Flex direction="column" gap="4" style={{ height: "100%", minHeight: 0 }}>
      <Flex direction="column" gap="4" style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto" }}>
        <Flex align="center" gap="2">
          <Bot size={18} />
          <Text size="3" weight="medium">
            Assistant
          </Text>
        </Flex>
        <Text size="2" color="gray">
          Ask questions about your mail with your own AI account. These settings are yours and cover
          all of your mail accounts.
        </Text>

        <Field label="Provider">
          <Select.Root
            value={draft.provider}
            onValueChange={(value) => changeProvider(value as AssistantProvider)}
          >
            <Select.Trigger aria-label="Provider" style={{ width: "100%" }} />
            <Select.Content position="popper">
              {ASSISTANT_PROVIDERS.map((entry) => (
                <Select.Item key={entry.id} value={entry.id}>
                  {entry.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Field>

        {needsServerUrl && (
          <Field
            label="Server URL"
            hint="The base address of the API, usually ending in /v1. The Noctua server must be able to reach it."
          >
            <TextField.Root
              aria-label="Server URL"
              value={draft.baseUrl}
              onChange={(event) => change({ baseUrl: event.target.value })}
              placeholder="https://ai.example.com/v1"
            />
          </Field>
        )}

        <Field
          label="API key"
          hint={
            <>
              {provider.keyUrl ? (
                <Link href={provider.keyUrl} target="_blank" rel="noreferrer">
                  {provider.keyHint}
                </Link>
              ) : (
                provider.keyHint
              )}
              . Stored encrypted and never sent back to the browser.
            </>
          }
        >
          <PasswordField
            aria-label="API key"
            value={draft.apiKey}
            onChange={(event) => change({ apiKey: event.target.value })}
            placeholder={
              savedKeyApplies ? "A key is saved — leave blank to keep it" : "Paste your API key"
            }
            autoComplete="off"
            style={{ width: "100%" }}
          />
        </Field>

        <Field
          label="Model"
          hint={models.length === 0 ? "Test the key to choose from the available models." : undefined}
        >
          {models.length > 0 ? (
            <Select.Root value={draft.model} onValueChange={(model) => change({ model })}>
              <Select.Trigger
                aria-label="Model"
                placeholder="Choose a model"
                style={{ width: "100%" }}
              />
              <Select.Content position="popper">
                {modelOptions.map((model) => (
                  <Select.Item key={model} value={model}>
                    {model}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          ) : (
            <TextField.Root
              aria-label="Model"
              value={draft.model}
              onChange={(event) => change({ model: event.target.value })}
              placeholder="Model name"
            />
          )}
        </Field>

        <Field label="Mail accounts" hint="The assistant never sees mail of an account that is off.">
          <Flex direction="column" gap="2">
            {accounts.map((account) => (
              <Flex key={account.id} asChild align="center" gap="2">
                <label>
                  <Switch
                    size="1"
                    checked={!draft.excludedAccountIds.includes(account.id)}
                    onCheckedChange={(included) => toggleAccount(account.id, included)}
                  />
                  <AccountLabel name={account.name} email={account.email} />
                </label>
              </Flex>
            ))}
          </Flex>
        </Field>

        <Flex gap="2" align="center" wrap="wrap">
          <Button
            size="2"
            variant="soft"
            onClick={testKey}
            disabled={busy !== null || !canConnect}
          >
            {busy === "test" ? "Testing…" : "Test key"}
          </Button>
          {settings.configured && (
            <Button size="2" variant="soft" color="red" onClick={remove} disabled={busy !== null}>
              Remove assistant
            </Button>
          )}
        </Flex>

        {result && (
          <Callout.Root color={result.ok ? "green" : "red"} size="1">
            <Callout.Icon>
              {result.ok ? <CheckCircle size={14} /> : <XCircle size={14} />}
            </Callout.Icon>
            <Callout.Text>{result.message}</Callout.Text>
          </Callout.Root>
        )}

        <Callout.Root color="gray" size="1" variant="soft">
          <Callout.Icon>
            <Info size={14} />
          </Callout.Icon>
          <Callout.Text>
            When you ask a question, the mails needed to answer it are sent to this provider, which
            bills your account for the usage. The assistant changes mail only when you apply what
            it proposes, and it cannot send mail.
          </Callout.Text>
          {provider.dataNote && <Callout.Text>{provider.dataNote}</Callout.Text>}
        </Callout.Root>
      </Flex>

      <Flex
        justify="end"
        align="center"
        gap="3"
        wrap="wrap"
        style={{ paddingTop: "var(--space-3)", borderTop: "1px solid var(--gray-a5)" }}
      >
        <Button size="2" variant="soft" color="gray" onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="2"
          onClick={save}
          disabled={busy !== null || !canConnect || !draft.model.trim()}
        >
          {busy === "save" ? "Saving…" : "Save"}
        </Button>
      </Flex>
    </Flex>
  );
}
