import {
  getSettings,
  subscribeToSettings,
  Theme,
} from "../../shared/settings-logic";
import { converters, ensureConverter } from "../../shared/converter-logic";
import { openOptionsWindow } from "../../shared/utils";
import {
  createSearchInputController,
  type SearchInputController,
} from "../../shared/search-input";
import { addSearchHistory } from "../../shared/search-history";
import { createRecentSearches } from "../../shared/recent-searches";
import "../../shared/ui/search-bar.css";
import "../../shared/ui/recent-searches.css";
import "./style.css";
import { watchSearchBarLayout } from "../../shared/ui/search-bar-layout";
import { createResultItem } from "../sidepanel/result-item";
import type { SearchResultsPayload } from "../../types/messaging";
import { describeUnsupportedPage } from "./page-support";

watchSearchBarLayout();

// ============================================================================
// State
// ============================================================================

/** The keyword that has been successfully searched. Empty = no active search. */
let lastSearchedKeyword = "";

/** Port to the content script. Used for all search/navigate communication. */
let port: ReturnType<typeof browser.tabs.connect> | null = null;

let searchInput: SearchInputController | null = null;
let lastSearchCount = 0;
/** The match the page is currently on; -1 when there is no current match. */
let lastSearchIndex = -1;
/** True when the content script stopped at a result cap before the page end. */
let lastSearchCapped = false;
/** True when the query had more terms than the search limit. */
let lastTermLimitHit = false;
/** Number of frames the search cannot reach (cross-origin or unloaded). */
let lastFrameCount = 0;
let historyTimer: number | undefined;
let historyCandidate = "";

// ============================================================================
// DOM references
// ============================================================================

const input = document.getElementById("popup-query") as HTMLInputElement | null;
const counter = document.getElementById("popup-counter");
const clearButton = document.getElementById("popup-clear");
const hint = document.querySelector<HTMLElement>(".popup-hint");
const undoConversionButton = document.getElementById("popup-convert-undo");
const sidebarButton = document.getElementById("popup-sidebar");
const resultsPreview = document.getElementById("popup-results-preview");
const resultsList = document.getElementById("popup-results-list");

/**
 * Android has no other results surface, so the popup shows the whole list
 * instead of a first screenful behind a "see all" tab. 5000 is the content
 * script's match cap (MAX_MATCHES); the scroll container keeps it usable.
 */
const RESULTS_PREVIEW_LIMIT = 5000;
/** The keyword and count the preview rows already belong to. */
let previewKeyword = "";
let previewCount = -1;

/**
 * Closing a popup tears its port down, which can drop a `navigate-to` that was
 * posted in the same task. Wait for the content script's reply (the match has
 * scrolled) and fall back to a timer if the port goes away first.
 */
let closeAfterPreviewNavigate = false;
let previewCloseTimer: number | undefined;

/**
 * Touch devices have no Enter/Shift+Enter/Esc, so the hint below has to name
 * the buttons that are actually on screen. A pointer query is more reliable
 * than sniffing the platform: a phone and a touchscreen laptop both lack a
 * hardware keyboard's reach, and Firefox Android's UA is not the only mobile
 * engine this runs in.
 */
const hasFinePointer = window.matchMedia(
  "(hover: hover) and (pointer: fine)",
).matches;
const isAndroid = /Android/i.test(navigator.userAgent);

type SidebarApis = {
  sidePanel?: { open?: (options?: { tabId?: number }) => Promise<void> };
  sidebarAction?: { open?: () => Promise<void> };
};

/**
 * Which sidebar surface this browser can open, if any. Firefox Android has
 * no sidebar at all, and Chrome's sidePanel is a desktop-only surface; the
 * namespace may still be present there, so the platform is checked too.
 */
function sidebarApi(): "sidePanel" | "sidebarAction" | null {
  if (/Android/i.test(navigator.userAgent)) return null;

  const apis = browser as unknown as SidebarApis;
  if (typeof apis.sidePanel?.open === "function") return "sidePanel";
  if (typeof apis.sidebarAction?.open === "function") return "sidebarAction";
  return null;
}

// Do not offer a button that can only answer "not supported". Android has no
// sidebar at all; its popup shows the sentence list directly instead.
if (sidebarButton !== null) {
  if (isAndroid || sidebarApi() === null) sidebarButton.hidden = true;
}

/**
 * The recent-search block. The side panel renders the same component, so a
 * control added here does not have to be copied there.
 */
const recentSearches = createRecentSearches({
  host:
    document.getElementById("popup-recent") ?? document.createElement("div"),
  isIdle: () =>
    (input?.value.trim().length ?? 0) === 0 &&
    lastSearchedKeyword.length === 0,
  onSelect: (query) => {
    if (input === null) return;
    searchInput?.syncQuery(query, true);
    input.focus();
    handleSearch(true);
  },
});

const THEME_CACHE_KEY = "chineseFindTheme";

// ============================================================================
// Port helpers
// ============================================================================

function sendToContentScript(msg: Record<string, unknown>): void {
  try {
    port?.postMessage(msg);
  } catch {
    // Port may be disconnected
  }
}

function updateClearButton(): void {
  if (clearButton === null || input === null) return;
  clearButton.toggleAttribute("hidden", input.value.length === 0);
}

function clearHistoryTimer(): void {
  if (historyTimer === undefined) return;
  clearTimeout(historyTimer);
  historyTimer = undefined;
}

function scheduleHistorySave(value: string): void {
  historyCandidate = value;
  clearHistoryTimer();

  const trimmed = value.trim();
  if (trimmed.length === 0) return;

  historyTimer = window.setTimeout(() => {
    historyTimer = undefined;
    const keyword = historyCandidate.trim();
    if (keyword.length > 0 && keyword === lastSearchedKeyword) {
      void addSearchHistory(keyword).then(() => recentSearches.refresh());
    }
  }, 1000);
}

// ============================================================================
// Event Listeners
// ============================================================================

document.getElementById("popup-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
});

document.getElementById("popup-prev")?.addEventListener("click", () => {
  sendToContentScript({ type: "navigate", step: -1 });
});

document.getElementById("popup-next")?.addEventListener("click", () => {
  sendToContentScript({ type: "navigate", step: 1 });
});

document
  .getElementById("popup-input-convert-trad")
  ?.addEventListener("click", () => convertInputText("traditional"));
document
  .getElementById("popup-input-convert-simp")
  ?.addEventListener("click", () => convertInputText("simplified"));

document.getElementById("popup-convert-trad")?.addEventListener("click", () => {
  sendToContentScript({ type: "convert-page", target: "traditional" });
});

document.getElementById("popup-convert-simp")?.addEventListener("click", () => {
  sendToContentScript({ type: "convert-page", target: "simplified" });
});

undoConversionButton?.addEventListener("click", () => {
  sendToContentScript({ type: "undo-conversion" });
});

document
  .getElementById("popup-options")
  ?.addEventListener("click", openOptionsWindow);

/**
 * Android only: the popup is the whole UI on a phone, so waiting for a tap
 * before showing any sentence made it look like the search had found nothing.
 * Fetch the whole list over the same port the side panel uses; the popup's
 * list is the only results surface on Android.
 */
function requestResultsPreview(): void {
  if (!isAndroid || lastSearchCount <= 0) return;
  // Moving between matches only changes which row is current; asking the
  // content script for all 5000 sentences again on every arrow press would
  // make the popup feel slow on a phone.
  if (previewKeyword === lastSearchedKeyword && previewCount === lastSearchCount) {
    return;
  }
  previewKeyword = lastSearchedKeyword;
  previewCount = lastSearchCount;
  sendToContentScript({
    type: "get-results",
    offset: 0,
    limit: RESULTS_PREVIEW_LIMIT,
  });
}

function hideResultsPreview(): void {
  resultsPreview?.setAttribute("hidden", "");
  resultsList?.replaceChildren();
  previewKeyword = "";
  previewCount = -1;
}

function updatePreviewCurrent(index: number): void {
  if (resultsList === null) return;
  for (const button of resultsList.querySelectorAll<HTMLButtonElement>(
    ".result-item",
  )) {
    const isCurrent = Number(button.dataset.index) === index;
    button.classList.toggle("current", isCurrent);
    if (isCurrent) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
  resultsList
    .querySelector<HTMLElement>(".result-item.current")
    ?.scrollIntoView({ block: "nearest" });
}

function renderResultsPreview(payload: SearchResultsPayload): void {
  if (!isAndroid || resultsPreview === null || resultsList === null) return;

  // A tab can still be running a content script from before the extension
  // updated, and that build answers `get-results` without `items`.
  const items = Array.isArray(payload.items) ? payload.items : [];

  // A batch can land after the keyword has moved on; showing it would put
  // another search's sentences under the current count.
  if (payload.keyword !== lastSearchedKeyword || items.length === 0) {
    hideResultsPreview();
    return;
  }

  const rows = items.map((item) =>
    createResultItem({
      item,
      isCurrent: item.index ===
        (lastSearchIndex >= 0 ? lastSearchIndex : payload.index),
      onSelect: (index) => {
        closeAfterPreviewNavigate = true;
        sendToContentScript({ type: "navigate-to", index });
        previewCloseTimer = window.setTimeout(() => {
          previewCloseTimer = undefined;
          if (closeAfterPreviewNavigate) window.close();
        }, 300);
      },
    }),
  );
  resultsList.replaceChildren(...rows);
  resultsPreview.removeAttribute("hidden");
}

sidebarButton?.addEventListener("click", async () => {
  const support = sidebarApi();
  const apis = browser as unknown as SidebarApis;

  try {
    if (support === "sidePanel" && typeof apis.sidePanel?.open === "function") {
      const [tab] = await browser.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (tab?.id === undefined) {
        await apis.sidePanel.open();
      } else {
        await apis.sidePanel.open({ tabId: tab.id });
      }
    } else if (
      support === "sidebarAction" &&
      typeof apis.sidebarAction?.open === "function"
    ) {
      await apis.sidebarAction.open();
    } else {
      // The button is hidden where this can happen; keep the guard for
      // browsers whose API appears after the popup has already opened.
      return;
    }
    window.close();
  } catch (error) {
    console.error("[ChineseFind] Failed to open sidebar", error);
  }
});

document.getElementById("popup-reload")?.addEventListener("click", async () => {
  const [tab] = await browser.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (tab?.id) {
    await browser.tabs.reload(tab.id);
    window.close();
  }
});

// ============================================================================
// Search & Counter
// ============================================================================

function handleSearch(addToHistory: boolean): void {
  const keyword = input?.value.trim() ?? "";
  if (addToHistory || keyword.length === 0) {
    clearHistoryTimer();
  }

  if (keyword) {
    lastSearchedKeyword = keyword;
    // The previous count and sentences belong to the previous keyword; the
    // list only comes back once this search has something to show.
    lastSearchCount = 0;
    lastSearchIndex = -1;
    hideResultsPreview();
    showSearchingHint();
    sendToContentScript({ type: "search", query: keyword });
    if (addToHistory) {
      void addSearchHistory(keyword).then(() => recentSearches.refresh());
    }
  } else {
    lastSearchedKeyword = "";
    lastSearchCapped = false;
    lastTermLimitHit = false;
    lastFrameCount = 0;
    sendToContentScript({ type: "search", query: "" });
    hideCounter();
    void recentSearches.refresh();
  }
}

let searchFeedbackTimer: number | undefined;

function clearSearchFeedback(): void {
  if (searchFeedbackTimer === undefined) return;
  clearTimeout(searchFeedbackTimer);
  searchFeedbackTimer = undefined;
}

/** Shows that a search is in flight; a large mobile page can take a while. */
function showSearchingHint(): void {
  if (!hint) return;
  hint.textContent = "搜尋中…";
  clearSearchFeedback();
  // A large page on a phone can legitimately take a few seconds. Do not call
  // that a timeout and tell the user to try again: the search is still
  // running, and restarting it only makes the wait longer.
  searchFeedbackTimer = window.setTimeout(() => {
    searchFeedbackTimer = undefined;
    if (lastSearchedKeyword.length === 0) return;
    hint.textContent = "搜尋中…（頁面較大，請稍候）";
    searchFeedbackTimer = window.setTimeout(() => {
      searchFeedbackTimer = undefined;
      if (lastSearchedKeyword.length > 0) {
        hint.textContent = "搜尋仍未完成，可關閉面板返回頁面再試";
      }
    }, 12000);
  }, 8000);
}

function updateHint(count: number): void {
  if (!hint) return;
  const limits: string[] = [];
  if (lastSearchCapped && count > 0) limits.push(`僅顯示前 ${count} 個`);
  if (lastTermLimitHit) limits.push("最多同時搜尋 5 個詞");
  const prefix = limits.length > 0 ? `${limits.join(" · ")} · ` : "";

  if (count > 0) {
    hint.textContent = hasFinePointer
      ? `${prefix}Enter 下一個 · Shift+Enter 上一個 · Esc 清除`
      : `${prefix}用 ↑ ↓ 切換結果`;
  } else if (count === 0) {
    const frameNote =
      lastFrameCount > 0 ? " · 部分跨網域嵌入框未搜尋" : "";
    hint.textContent =
      limits.length > 0
        ? `${limits.join(" · ")} · 找不到結果${frameNote}`
        : `找不到結果${frameNote} · 可嘗試其他關鍵字`;
  } else {
    hint.textContent = hasFinePointer
      ? "空格分隔多詞 · Enter 搜尋"
      : "空格分隔多詞";
  }
}

function updateCounter(count: number, index: number): void {
  clearSearchFeedback();
  lastSearchCount = count;
  if (lastSearchedKeyword.length === 0) {
    hideCounter();
    return;
  }
  lastSearchIndex = count > 0 ? index : -1;
  if (count <= 0) {
    hideResultsPreview();
  } else {
    requestResultsPreview();
    updatePreviewCurrent(index);
  }
  if (!counter) return;
  counter.textContent =
    count > 0
      ? `${index + 1}/${count}${lastSearchCapped ? "+" : ""}`
      : "找不到";
  counter.removeAttribute("hidden");
  updateHint(count);
}

function hideCounter(): void {
  clearSearchFeedback();
  lastSearchCount = 0;
  lastSearchIndex = -1;
  hideResultsPreview();
  counter?.setAttribute("hidden", "");
  updateHint(-1);
}

// ============================================================================
// Input text conversion (Traditional ⇄ Simplified)
// ============================================================================

async function convertInputText(
  target: "simplified" | "traditional",
): Promise<void> {
  const key = target === "simplified" ? "s" : "t";
  await ensureConverter(key);
  const converter = converters[key];
  if (!converter || !input || !input.value) return;

  try {
    const convertedText = converter.convert(input.value);
    if (convertedText !== input.value) {
      input.value = convertedText;
      handleSearch(true);
    }
  } catch (e) {
    console.error("[ChineseFind] Failed to convert input text:", e);
  }
}

// ============================================================================
// Theme
// ============================================================================

function applyTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_CACHE_KEY, theme);
  } catch {
    // Ignore storage failures; theme still applies for this page.
  }

  document.documentElement.classList.remove("theme-light", "theme-dark");
  if (theme === Theme.Light) {
    document.documentElement.classList.add("theme-light");
  } else if (theme === Theme.Dark) {
    document.documentElement.classList.add("theme-dark");
  }
}

// ============================================================================
// Lifecycle
// ============================================================================

async function main(): Promise<void> {
  // The markup ships the keyboard wording; touch devices need the pointer
  // variant before the first search, not after it is cleared.
  updateHint(-1);

  // Keep the popup interactive immediately; browser API latency should not
  // delay input focus or first use.
  if (input) {
    input.focus();
    input.select();
  }
  updateClearButton();
  void recentSearches.refresh();

  const settingsPromise = getSettings();
  const tabPromise = browser.tabs.query({
    active: true,
    currentWindow: true,
  });

  void settingsPromise.then((settings) => {
    applyTheme(settings.theme);
    subscribeToSettings((s) => applyTheme(s.theme));
  });

  let activeTabUrl = "";

  try {
    const [tab] = await tabPromise;
    activeTabUrl = tab?.url ?? "";
    const tabId = tab?.id;
    if (tabId === undefined) {
      showWarningBanner("此頁面不支援擴充功能", false);
      return;
    }


    let receivedContentMessage = false;
    port = browser.tabs.connect(tabId, { name: "chinese-find-popup" });

    port.onMessage.addListener((msg: any) => {
      receivedContentMessage = true;

      if (msg.type === "search-result") {
        if (msg.reason === "navigate" && closeAfterPreviewNavigate) {
          closeAfterPreviewNavigate = false;
          if (previewCloseTimer !== undefined) {
            clearTimeout(previewCloseTimer);
            previewCloseTimer = undefined;
          }
          window.close();
        } else {
          updateCounter(msg.count, msg.index);
        }
      } else if (msg.type === "results") {
        renderResultsPreview(msg as SearchResultsPayload);
      } else if (msg.type === "state") {
        // Push updates also arrive for searches started elsewhere (the
        // selection context menu, a re-search after page changes), so the
        // popup can open before the search finishes and still catch up.
        lastSearchCapped = msg.capped === true;
        lastTermLimitHit = msg.termLimitHit === true;
        lastFrameCount = Number(msg.frameCount) || 0;
        if (typeof msg.keyword === "string" && msg.keyword !== lastSearchedKeyword) {
          if (msg.keyword) {
            searchInput?.syncQuery(msg.keyword, true);
          }
          lastSearchedKeyword = msg.keyword;
          recentSearches.render();
        }
        updateCounter(msg.count, msg.index);
      } else if (msg.type === "selection" && typeof msg.text === "string") {
        const selection = msg.text.trim();
        const inputEmpty = (input?.value.trim().length ?? 0) === 0;
        if (selection && input && inputEmpty && lastSearchedKeyword.length === 0) {
          searchInput?.syncQuery(selection, true);
          recentSearches.render();
          input.select();
        }
      } else if (msg.type === "conversion") {
        undoConversionButton?.toggleAttribute(
          "hidden",
          msg.canUndo !== true,
        );
      }
    });

    port.onDisconnect.addListener(() => {
      if (receivedContentMessage) return;

      const support = describeUnsupportedPage(activeTabUrl);
      showWarningBanner(support.message, support.canReload);
    });

    sendToContentScript({ type: "get-state" });
    sendToContentScript({ type: "get-selection" });
    sendToContentScript({ type: "get-conversion" });
  } catch {
    const support = describeUnsupportedPage(activeTabUrl);
    showWarningBanner(support.message, support.canReload);
  }
}

function showWarningBanner(message: string, showReload: boolean): void {
  const banner = document.getElementById("warning-banner");
  const text = document.getElementById("warning-text");
  const reload = document.getElementById("popup-reload");
  if (text) text.textContent = message;
  if (reload) reload.toggleAttribute("hidden", !showReload);
  if (banner) {
    banner.style.display = "flex";
  }
}

if (input) {
  searchInput = createSearchInputController({
    input,
    clearButton,
    getActiveQuery: () => lastSearchedKeyword,
    hasResults: () => lastSearchCount > 0,
    onSearch: (query, explicit) => {
      if (query.length === 0) {
        handleSearch(false);
        return;
      }
      handleSearch(explicit);
    },
    onNavigate: (step) => {
      sendToContentScript({ type: "navigate", step });
    },
    onClear: () => {
      handleSearch(false);
    },
    onInput: (value) => {
      recentSearches.render();
      scheduleHistorySave(value);
    },
  });
}

try {
  const cachedTheme = localStorage.getItem(THEME_CACHE_KEY);
  if (
    cachedTheme === Theme.Light ||
    cachedTheme === Theme.Dark ||
    cachedTheme === Theme.System
  ) {
    applyTheme(cachedTheme);
  }
} catch {
  // Ignore storage failures.
}

void main();
