/**
 * @fileoverview Explains why the popup could not reach a content script.
 *
 * "Reload the page" is only true for a normal http(s) page whose content
 * script has not been injected yet. PDFs live in the browser's viewer, file://
 * pages can be blocked by the "Allow access to file URLs" permission, and
 * browser-internal pages never accept content scripts at all.
 */

export type UnsupportedPage = {
  message: string;
  /** Whether a reload can plausibly make the content script available. */
  canReload: boolean;
};

/** Chrome's built-in PDF viewer extension id. */
const CHROME_PDF_VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";

export function isPdfUrl(rawUrl: string): boolean {
  const url = rawUrl.trim().toLowerCase();
  if (url.length === 0) return false;

  // The .pdf can be followed by a query/fragment, or be the path Chrome's
  // viewer was opened with.
  if (/\.pdf(?:[?#]|$)/.test(url)) return true;

  return (
    url.startsWith(CHROME_PDF_VIEWER) || url.startsWith("resource://pdf.js/")
  );
}

export function describeUnsupportedPage(rawUrl: string): UnsupportedPage {
  const url = rawUrl.trim();
  if (url.length === 0) {
    return { message: "此頁面不支援擴充功能", canReload: false };
  }

  if (isPdfUrl(url)) {
    return {
      message: "PDF 頁面無法使用擴充功能搜尋，請下載後開啟或改搜尋原始網頁",
      canReload: false,
    };
  }

  if (/^file:/i.test(url)) {
    return {
      message:
        "未允許擴充功能存取檔案網址；請在擴充功能設定中開啟「允許存取檔案網址」後重新整理",
      canReload: true,
    };
  }

  if (/^https?:/i.test(url)) {
    return { message: "請重新整理頁面以啟用擴充功能", canReload: true };
  }

  return { message: "此頁面不支援擴充功能", canReload: false };
}
