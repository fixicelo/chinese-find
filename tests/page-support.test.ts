import { describe, expect, it } from "vitest";
import {
  describeUnsupportedPage,
  isPdfUrl,
} from "../src/entrypoints/popup/page-support";

describe("isPdfUrl", () => {
  it("recognises PDF paths with queries and fragments", () => {
    expect(isPdfUrl("https://example.com/paper.pdf")).toBe(true);
    expect(isPdfUrl("https://example.com/paper.PDF?download=1")).toBe(true);
    expect(isPdfUrl("https://example.com/paper.pdf#page=3")).toBe(true);
  });

  it("recognises the browser PDF viewers", () => {
    expect(
      isPdfUrl(
        "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html?file=a.pdf",
      ),
    ).toBe(true);
    expect(isPdfUrl("resource://pdf.js/web/viewer.html?file=a.pdf")).toBe(true);
  });

  it("does not treat ordinary pages as PDFs", () => {
    expect(isPdfUrl("https://example.com/pdf")).toBe(false);
    expect(isPdfUrl("https://example.com/article?id=pdf")).toBe(false);
    expect(isPdfUrl("")).toBe(false);
  });
});

describe("describeUnsupportedPage", () => {
  it("offers a reload for an http(s) page", () => {
    expect(describeUnsupportedPage("https://example.com/article")).toEqual({
      message: "請重新整理頁面以啟用擴充功能",
      canReload: true,
    });
  });

  it("explains that a PDF cannot be searched and does not suggest reloading", () => {
    const result = describeUnsupportedPage("https://example.com/paper.pdf");
    expect(result.canReload).toBe(false);
    expect(result.message).toContain("PDF");
  });

  it("explains the file URL permission", () => {
    const result = describeUnsupportedPage("file:///Users/me/notes.html");
    expect(result.canReload).toBe(true);
    expect(result.message).toContain("允許存取檔案網址");
  });

  it("does not suggest reloading browser-internal pages", () => {
    expect(describeUnsupportedPage("chrome://extensions")).toEqual({
      message: "此頁面不支援擴充功能",
      canReload: false,
    });
    expect(describeUnsupportedPage("about:blank")).toEqual({
      message: "此頁面不支援擴充功能",
      canReload: false,
    });
  });
});
