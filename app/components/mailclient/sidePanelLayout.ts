import { useSyncExternalStore } from "react";

export const SIDE_PANEL_WIDTH = 400;
/** At this window width the columns stack; see `.content-grid` in globals.css. */
const STACKED_LAYOUT_WIDTH = 900;
const MIN_LIST_WIDTH = 320;
const MIN_READING_WIDTH = 380;

function subscribeToResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/**
 * The width of the message list next to an open side panel. The list gives way
 * so that the opened mail stays readable; the chosen width returns on closing.
 */
export function fitListWidth(params: {
  listWidth: number;
  foldersWidth: number;
  windowWidth: number;
  sidePanelOpen: boolean;
}) {
  const { listWidth, foldersWidth, windowWidth, sidePanelOpen } = params;
  if (!sidePanelOpen || windowWidth <= STACKED_LAYOUT_WIDTH) return listWidth;
  const available = windowWidth - foldersWidth - SIDE_PANEL_WIDTH - MIN_READING_WIDTH;
  return Math.min(listWidth, Math.max(MIN_LIST_WIDTH, available));
}

export function useFittedListWidth(params: {
  listWidth: number;
  foldersWidth: number;
  sidePanelOpen: boolean;
}) {
  const windowWidth = useSyncExternalStore(
    subscribeToResize,
    () => window.innerWidth,
    () => 0
  );
  return fitListWidth({ ...params, windowWidth });
}
