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
import { resultsTabUrl } from "../../shared/results-tab";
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
/** True when the content script stopped at a result cap before the page end. */
let lastSearchCapped = false;
/** True when the query had more terms than the search limit. */
let lastTermLimitHit = false;
/** Number of frames the search cannot reach (cross-origin or unloaded). */
let lastFrameCount = 0;
let historyTimer: number | undefined;
let historyCandidate = "";
/** The page tab the result list will search; Android opens it in a new tab. */
let pageTabId: number | undefined;

// ============================================================================
// DOM references
// ============================================================================

const input = document.getElementById("popup-query") as HTMLInputElement | null;
const counter = document.getElementById("popup-counter");
const clearButton = document.getElementById("popup-clear");
const hint = document.querySelector<HTMLElement>(".popup-hint");
const undoConversionButton = document.getElementById("popup-convert-undo");
const sidebarButton = document.getElementById("popup-sidebar");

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

// Do not offer a button that can only answer "not supported". On Android
// the same control opens the results page in a tab, once a page tab is known.
if (sidebarButton !== null) {
  if (isAndroid) sidebarButton.hidden = true;
  else if (sidebarApi() === null) sidebarButton.hidden = true;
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

function openResultsTab(): void {
  if (pageTabId === undefined) return;

  const url = resultsTabUrl({
    baseUrl: browser.runtime.getURL(
      "/sidepanel.html" as Parameters<typeof browser.runtime.getURL>[0],
    ),
    tabId: pageTabId,
    query: input?.value.trim() || lastSearchedKeyword,
  });
  void browser.tabs.create({ url, active: true }).catch((error) => {
    console.error("[ChineseFind] Failed to open the result list", error);
  });
}

sidebarButton?.addEventListener("click", async () => {
  if (isAndroid) {
    openResultsTab();
    return;
  }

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
  searchFeedbackTimer = window.setTimeout(() => {
    searchFeedbackTimer = undefined;
    if (lastSearchedKeyword.length > 0) {
      hint.textContent = "搜尋逾時，可再試一次";
    }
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

    // Pages without a URL (or with a browser-internal one) cannot host a
    // content script, so the result list would have nothing to search.
    const listablePage =
      !/^(about|view-source|moz-extension|chrome-extension):/i.test(
        activeTabUrl,
      );
    if (isAndroid && listablePage && sidebarButton) {
      pageTabId = tabId;
      sidebarButton.hidden = false;
      sidebarButton.title = "搜尋結果";
      sidebarButton.setAttribute("aria-label", "開啟搜尋結果列表");
    }

    let receivedContentMessage = false;
    port = browser.tabs.connect(tabId, { name: "chinese-find-popup" });

    port.onMessage.addListener((msg: any) => {
      receivedContentMessage = true;

      if (msg.type === "search-result") {
        updateCounter(msg.count, msg.index);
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
