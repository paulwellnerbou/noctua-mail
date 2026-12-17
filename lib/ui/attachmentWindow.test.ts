import { describe, expect, it } from "bun:test";
import { buildAttachmentWindowPath, readAttachmentWindowTarget } from "./attachmentWindow";

const URL_PATH = "/api/accounts/acc-1/messages/msg%2F1/attachments/att-1";

function read(url: string) {
  return readAttachmentWindowTarget(`#${new URLSearchParams({ url })}`);
}

describe("the attachment window's address", () => {
  it("carries the attachment and its name in the fragment only", () => {
    const address = new URL(buildAttachmentWindowPath(URL_PATH, "Bericht & März #1.pdf"), "https://mail.example.com");

    expect(address.pathname + address.search).toBe("/attachment/window");
    expect(readAttachmentWindowTarget(address.hash)).toEqual({
      url: URL_PATH,
      fileName: "Bericht & März #1.pdf"
    });
  });

  it("leads to attachments of this server only", () => {
    expect(read(URL_PATH)).toEqual({ url: URL_PATH, fileName: "" });
    for (const url of [
      "",
      "https://other.example.com/api/accounts/a/messages/m/attachments/x",
      "//other.example.com/api/accounts/a/messages/m/attachments/x",
      "/\\other.example.com/api/accounts/a/messages/m/attachments/x",
      "javascript:alert(1)",
      "/api/accounts/a/messages/m/html",
      "/api/accounts/a/messages/m/attachments/../html"
    ]) {
      expect(read(url)).toBeNull();
    }
  });
});
