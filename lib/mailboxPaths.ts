import type { Folder } from "@/lib/data";

export function folderMailboxPath(folder: Pick<Folder, "id" | "name">, accountId: string) {
  if (folder.id.startsWith(`${accountId}:`)) {
    return folder.id.slice(accountId.length + 1);
  }
  return folder.name;
}

/** The names from the top folder down to this one, for example "Travel/2026". */
export function folderPathLabel(folder: Folder, foldersById: ReadonlyMap<string, Folder>) {
  const parts = [folder.name];
  let parent = foldersById.get(folder.parentId ?? "");
  while (parent) {
    parts.unshift(parent.name);
    parent = foldersById.get(parent.parentId ?? "");
  }
  return parts.join("/");
}

export function mailboxPathFromFolderId(folderId: string, accountId: string) {
  if (folderId.startsWith(`${accountId}:`)) {
    return folderId.slice(accountId.length + 1);
  }
  return folderId;
}
