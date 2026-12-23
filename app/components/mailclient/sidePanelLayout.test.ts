import { describe, expect, test } from "bun:test";
import { fitListWidth, fitSidePanelWidth } from "./sidePanelLayout";

const fit = (patch: Partial<Parameters<typeof fitListWidth>[0]> = {}) =>
  fitListWidth({
    listWidth: 840,
    foldersWidth: 270,
    windowWidth: 1500,
    sidePanelOpen: true,
    sidePanelWidth: 400,
    ...patch
  });

describe("fitListWidth", () => {
  test("leaves room to read a mail beside the panel", () => {
    expect(fit()).toBe(450);
    expect(fit({ windowWidth: 1200 })).toBe(320);
    expect(fit({ sidePanelWidth: 500 })).toBe(350);
  });

  test("keeps the chosen width when there is room, no panel or a stacked layout", () => {
    expect(fit({ windowWidth: 2200 })).toBe(840);
    expect(fit({ listWidth: 300 })).toBe(300);
    expect(fit({ sidePanelOpen: false })).toBe(840);
    expect(fit({ windowWidth: 800 })).toBe(840);
  });
});

describe("fitSidePanelWidth", () => {
  const fitPanel = (sidePanelWidth: number, windowWidth = 1500) =>
    fitSidePanelWidth({ sidePanelWidth, foldersWidth: 270, windowWidth });

  test("keeps the chosen width within what the window has room for", () => {
    expect(fitPanel(550)).toBe(550);
    expect(fitPanel(100)).toBe(300);
    expect(fitPanel(2000)).toBe(710);
  });

  test("falls back to the default width when there is no room to grow or the columns stack", () => {
    expect(fitPanel(600, 1000)).toBe(400);
    expect(fitPanel(600, 800)).toBe(400);
  });
});
