// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useCopyFeedback } from "./useCopyFeedback";

// happy-dom defines `clipboard` on Navigator.prototype, so the stub is an own property to delete again.
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
let written: string[] = [];
let failWrites = false;

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  written = [];
  failWrites = false;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (failWrites) throw new Error("denied");
        written.push(text);
      }
    }
  });
});

afterEach(() => {
  cleanup();
  if (originalClipboard) {
    Object.defineProperty(navigator, "clipboard", originalClipboard);
  } else {
    delete (navigator as { clipboard?: Clipboard }).clipboard;
  }
});

describe("useCopyFeedback", () => {
  it("writes the text and keys the confirmation by the text by default", async () => {
    const { result } = renderHook(() => useCopyFeedback(20));
    await act(() => result.current.copy("hello"));
    expect(written).toEqual(["hello"]);
    expect(result.current.copiedKey).toBe("hello");
  });

  it("uses an explicit key and clears it after the reset delay", async () => {
    const { result } = renderHook(() => useCopyFeedback(20));
    await act(() => result.current.copy("a@example.com", "email"));
    expect(result.current.copiedKey).toBe("email");
    await act(() => wait(40));
    expect(result.current.copiedKey).toBeNull();
  });

  it("moves the confirmation to the latest copy and restarts the delay", async () => {
    // Both waits together outlast the first copy's delay; either alone stays well under it.
    const { result } = renderHook(() => useCopyFeedback(150));
    await act(() => result.current.copy("first"));
    await act(() => wait(90));
    await act(() => result.current.copy("second"));
    await act(() => wait(90));
    expect(result.current.copiedKey).toBe("second");
  });

  it("does not confirm when the clipboard rejects the write", async () => {
    failWrites = true;
    const { result } = renderHook(() => useCopyFeedback(20));
    await act(() => result.current.copy("secret"));
    expect(result.current.copiedKey).toBeNull();
  });
});
