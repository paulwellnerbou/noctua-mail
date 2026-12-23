"use client";

import { useCallback, useEffect, useState } from "react";
import { ASSISTANT_SETTINGS_PATH, type AssistantSettingsView } from "@/lib/assistant/providers";

export type ApiFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type SettingsResponse = { settings?: AssistantSettingsView; message?: string };

/** Loads the user's assistant settings each time `active` turns on. */
export function useAssistantSettings(apiFetch: ApiFetch, active: boolean) {
  const [settings, setSettings] = useState<AssistantSettingsView | null>(null);
  const [error, setError] = useState("");
  /** False while the settings may have changed since they were loaded. */
  const [current, setCurrent] = useState(false);

  const request = useCallback(
    async (init: RequestInit) => {
      const response = await apiFetch(ASSISTANT_SETTINGS_PATH, { cache: "no-store", ...init });
      const body = (await response.json().catch(() => null)) as SettingsResponse | null;
      if (!response.ok || !body?.settings) {
        throw new Error(body?.message ?? `Request failed (${response.status})`);
      }
      return body.settings;
    },
    [apiFetch]
  );

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    request({ signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        setSettings(next);
        setError("");
        setCurrent(true);
      })
      .catch((reason: Error) => {
        if (!controller.signal.aborted) setError(reason.message);
      });
    return () => {
      controller.abort();
      setCurrent(false);
    };
  }, [active, request]);

  /** Sends a change; rejects with the server's message when it is refused. */
  const update = useCallback(
    async (init: RequestInit) => {
      const next = await request(init);
      setSettings(next);
      return next;
    },
    [request]
  );

  return { settings, error, current, update };
}
