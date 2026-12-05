import { describe, expect, test } from "bun:test";
import { NOTICE_TIMEOUTS, NOTICE_TIMEOUTS_NO_ACTION } from "./constants";
import { resolveInAppNoticeTimeoutMs } from "./useInAppNotices";

describe("resolveInAppNoticeTimeoutMs", () => {
  test("keeps the full timeout for a notice with an action", () => {
    for (const actionLabel of ["UNDO", "Undo", "Show in Finder"]) {
      const timeoutMs = resolveInAppNoticeTimeoutMs({
        type: "success",
        title: "Event deleted.",
        actionLabel,
        onAction: () => undefined
      });

      expect(timeoutMs).toBe(NOTICE_TIMEOUTS.success);
    }
  });

  test("caps a notice without an action to the shorter timeout", () => {
    const withoutAction = resolveInAppNoticeTimeoutMs({
      type: "success",
      title: "Event restored."
    });
    const labelOnly = resolveInAppNoticeTimeoutMs({
      type: "success",
      title: "Event restored.",
      actionLabel: "Undo"
    });

    expect(withoutAction).toBe(NOTICE_TIMEOUTS_NO_ACTION.success);
    expect(labelOnly).toBe(NOTICE_TIMEOUTS_NO_ACTION.success);
  });
});
