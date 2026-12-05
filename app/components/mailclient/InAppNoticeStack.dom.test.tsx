// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import InAppNoticeStack, { type InAppNotice } from "./InAppNoticeStack";

afterEach(() => cleanup());

const failed: InAppNotice = {
  id: "n1",
  type: "error",
  title: "Operation failed",
  description: "Download failed: report.pdf",
  expiresAt: null
};

function shownNotice() {
  const notice = screen.getByText("Operation failed").closest(".inapp-notice");
  if (!notice) throw new Error("the notice is not shown");
  return notice;
}

describe("InAppNoticeStack", () => {
  it("makes an error notice a button in a window that can open it", () => {
    const opened: string[] = [];
    render(
      <InAppNoticeStack
        state={{ inAppNotices: [failed] }}
        actions={{ onOpenNotice: (notice) => opened.push(notice.id), onDismissNotice: () => {} }}
      />
    );

    const notice = shownNotice();
    expect(notice.getAttribute("role")).toBe("button");
    fireEvent.click(notice);
    expect(opened).toEqual(["n1"]);
  });

  it("shows the same notice as plain text in a window with nowhere to lead", () => {
    render(
      <InAppNoticeStack state={{ inAppNotices: [failed] }} actions={{ onDismissNotice: () => {} }} />
    );

    const notice = shownNotice();
    expect(notice.getAttribute("role")).toBeNull();
    expect(notice.classList.contains("openable")).toBe(false);
  });
});
