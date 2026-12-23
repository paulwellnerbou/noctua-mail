import { describe, expect, test } from "bun:test";
import { fitListWidth } from "./sidePanelLayout";

const fit = (patch: Partial<Parameters<typeof fitListWidth>[0]> = {}) =>
  fitListWidth({
    listWidth: 840,
    foldersWidth: 270,
    windowWidth: 1500,
    sidePanelOpen: true,
    ...patch
  });

describe("fitListWidth", () => {
  test("leaves room to read a mail beside the panel", () => {
    expect(fit()).toBe(450);
    expect(fit({ windowWidth: 1200 })).toBe(320);
  });

  test("keeps the chosen width when there is room, no panel or a stacked layout", () => {
    expect(fit({ windowWidth: 2200 })).toBe(840);
    expect(fit({ listWidth: 300 })).toBe(300);
    expect(fit({ sidePanelOpen: false })).toBe(840);
    expect(fit({ windowWidth: 800 })).toBe(840);
  });
});
