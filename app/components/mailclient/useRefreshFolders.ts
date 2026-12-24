"use client";

import type React from "react";
import { useCallback, useRef } from "react";
import { buildAccountFoldersPath } from "@/lib/accountApiPaths";
import type { Folder } from "@/lib/data";
import { useSyncedRef } from "@/lib/ui/latestRef";

type RefreshFoldersParams = {
  activeAccountId: string;
  apiFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  readErrorMessage: (res: Response) => Promise<string>;
  reportError: (message: string) => void;
  setFolders: React.Dispatch<React.SetStateAction<Folder[]>>;
};

export function useRefreshFolders({
  activeAccountId,
  apiFetch,
  readErrorMessage,
  reportError,
  setFolders
}: RefreshFoldersParams) {
  const activeAccountIdRef = useRef(activeAccountId);
  useSyncedRef(activeAccountIdRef, activeAccountId);

  return useCallback(
    async (accountIdOverride?: string): Promise<Folder[] | null> => {
      const targetAccountId = accountIdOverride?.trim() || activeAccountId;
      if (!targetAccountId) {
        setFolders([]);
        return [];
      }
      // A background sync can outlive a switch to another account, whose
      // folders are on screen by the time the answer arrives.
      const isOnScreen = () => activeAccountIdRef.current === targetAccountId;
      try {
        const foldersRes = await apiFetch(buildAccountFoldersPath(targetAccountId));
        if (foldersRes.ok) {
          const nextFolders = (await foldersRes.json()) as Folder[];
          if (isOnScreen()) setFolders(nextFolders);
          return nextFolders;
        }
        if (isOnScreen()) reportError(await readErrorMessage(foldersRes));
      } catch {
        if (isOnScreen()) reportError("Failed to refresh folders.");
      }
      return null;
    },
    [activeAccountId, apiFetch, readErrorMessage, reportError, setFolders]
  );
}
