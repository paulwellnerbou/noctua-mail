import { useSyncExternalStore } from "react";

export const DEFAULT_SIDE_PANEL_WIDTH = 400;
const MIN_SIDE_PANEL_WIDTH = 300;
/** At this window width the columns stack; see `.content-grid` in globals.css. */
const STACKED_LAYOUT_WIDTH = 900;
const MIN_LIST_WIDTH = 320;
const MIN_READING_WIDTH = 380;
/** What stays of the opened mail when the user makes the side panel as wide as possible. */
const MIN_READING_WIDTH_BESIDE_WIDE_PANEL = 200;

function subscribeToResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/** The chosen width of the side panel, kept within what the window has room for. */
export function fitSidePanelWidth(params: {
  sidePanelWidth: number;
  foldersWidth: number;
  windowWidth: number;
}) {
  const { sidePanelWidth, foldersWidth, windowWidth } = params;
  if (windowWidth <= STACKED_LAYOUT_WIDTH) return DEFAULT_SIDE_PANEL_WIDTH;
  const available =
    windowWidth - foldersWidth - MIN_LIST_WIDTH - MIN_READING_WIDTH_BESIDE_WIDE_PANEL;
  const max = Math.max(DEFAULT_SIDE_PANEL_WIDTH, available);
  return Math.min(max, Math.max(MIN_SIDE_PANEL_WIDTH, sidePanelWidth));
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
  sidePanelWidth: number;
}) {
  const { listWidth, foldersWidth, windowWidth, sidePanelOpen, sidePanelWidth } = params;
  if (!sidePanelOpen || windowWidth <= STACKED_LAYOUT_WIDTH) return listWidth;
  const available = windowWidth - foldersWidth - sidePanelWidth - MIN_READING_WIDTH;
  return Math.min(listWidth, Math.max(MIN_LIST_WIDTH, available));
}

/** The widths to show, fitted to the window. */
export function useFittedColumns(params: {
  listWidth: number;
  foldersWidth: number;
  sidePanelOpen: boolean;
  sidePanelWidth: number;
}) {
  const windowWidth = useSyncExternalStore(
    subscribeToResize,
    () => window.innerWidth,
    () => 0
  );
  const sidePanelWidth = fitSidePanelWidth({ ...params, windowWidth });
  return { sidePanelWidth, listWidth: fitListWidth({ ...params, sidePanelWidth, windowWidth }) };
}
