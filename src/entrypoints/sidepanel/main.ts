import { createRecentSearches } from "../../shared/recent-searches";
import "../../shared/ui/search-bar.css";
import "../../shared/ui/recent-searches.css";
import "./style.css";
import { createSearchInputController } from "../../shared/search-input";
import { createResultItem } from "./result-item";
import type {
  SearchResultItem,
  SearchResultsPayload,
} from "../../types/messaging";
import { openOptionsWindow } from "../../shared/utils";
import { watchSearchBarLayout } from "../../shared/ui/search-bar-layout";
import type { SearchInputController } from "../../shared/search-input";
import { addSearchHistory } from "../../shared/search-history";
import { readResultsTarget } from "../../shared/results-tab";

watchSearchBarLayout();

/** A tab opened from the popup is pinned to the page it was opened for. */
const resultsTarget = readResultsTarget(window.location.search);
const targetTabId = resultsTarget.tabId;
if (targetTabId !== null) document.title = "搜尋結果 · 繁簡易搜";

let port: ReturnType<typeof browser.tabs.connect> | null = null;
let connectionGeneration = 0;

const BATCH_SIZE = 200;
const loadedItems = new Map<number, SearchResultItem>();
let totalCount = 0;
let currentIndex = -1;
let currentKeyword = "";
let hasMore = false;
let loading = false;
let pendingOffset: number | null = null;
/** Loads the next batch when the "load more" row scrolls into view. */
let loadMoreObserver: IntersectionObserver | null = null;
/** True when the content script stopped at a result cap before the page end. */
let capped = false;
/** True when the query had more terms than the search limit. */
let termLimitHit = false;
/** Number of frames the search cannot reach (cross-origin or unloaded). */
let frameCount = 0;
let searchInput: SearchInputController | null = null;
let reconnectTimer: number | undefined;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 5;

const input = document.getElementById("sidebar-query") as HTMLInputElement | null;
const clearButton = document.getElementById("sidebar-clear");
const counter = document.getElementById("sidebar-counter");
const statusEl = document.getElementById("sidebar-status");
const list = document.getElementById("sidebar-list");
const optionsButton = document.getElementById("sidebar-options");
/**
 * The recent-search block, rendered by the same component as the popup's.
 */
const recentSearches = createRecentSearches({
  host:
    document.getElementById("sidebar-recent") ?? document.createElement("div"),
  isIdle: () => (input?.value.trim().length ?? 0) === 0,
  onSelect: (query) => {
    if (input === null) return;
    searchInput?.syncQuery(query, true);
    recentSearches.render();
    void startSearch(query, true);
  },
});

function send(msg: Record<string, unknown>): void {
  try {
    port?.postMessage(msg);
  } catch {
    // Port may be disconnected.
  }
}

function updateClearButton(): void {
  if (clearButton === null || input === null) return;
  clearButton.toggleAttribute("hidden", input.value.length === 0);
}

function requestBatch(offset: number): void {
  if (offset < 0) return;
  if (loading) {
    pendingOffset = offset;
    return;
  }
  loading = true;
  send({ type: "get-results", offset, limit: BATCH_SIZE });
}

function focusCurrentItem(): void {
  if (currentIndex < 0 || list === null) return;
  const button = list.querySelector<HTMLButtonElement>(
    `[data-index="${currentIndex}"]`,
  );
  button?.scrollIntoView({ block: "nearest" });
}

function updateCounter(): void {
  if (counter === null) return;
  if (currentKeyword.length === 0) {
    counter.setAttribute("hidden", "");
    return;
  }
  counter.textContent =
    totalCount > 0
      ? `${currentIndex + 1}/${totalCount}${capped ? "+" : ""}`
      : "找不到";
  counter.removeAttribute("hidden");
}

/**
 * Moves the current marker without rebuilding the list.
 *
 * Navigation only changes which row is current, and rebuilding hundreds of
 * rows for that also tore down and re-created the load-more observer.
 */
function updateCurrentRow(): void {
  updateCounter();
  if (list === null) return;
  for (const button of list.querySelectorAll<HTMLButtonElement>(
    "button.result-item[data-index]",
  )) {
    const isCurrent = Number(button.dataset.index) === currentIndex;
    button.classList.toggle("current", isCurrent);
    if (isCurrent) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
}

function renderItems(): void {
  updateCounter();
  if (list === null || statusEl === null) return;

  list.replaceChildren();
  if (currentKeyword.length === 0) {
    statusEl.textContent =
      targetTabId !== null
        ? "輸入關鍵字以搜尋這個頁面"
        : "在頁面上開啟搜尋，或在此輸入關鍵字";
    return;
  }
  if (totalCount === 0) {
    statusEl.textContent =
      frameCount > 0 ? "找不到結果（部分跨網域嵌入框未搜尋）" : "找不到結果";
    return;
  }

  const items = Array.from(loadedItems.values()).sort(
    (a, b) => a.index - b.index,
  );
  const notices: string[] = [];
  if (capped) notices.push(`僅顯示前 ${totalCount} 個`);
  if (termLimitHit) notices.push("最多 5 個詞");
  const notice = notices.length > 0 ? `（${notices.join(" · ")}）` : "";
  statusEl.textContent =
    (hasMore
      ? `已載入 ${items.length} / ${totalCount}`
      : `共 ${totalCount} 個結果`) + notice;

  const fragment = document.createDocumentFragment();
  items.forEach((item) => {
    fragment.append(
      createResultItem({
        item,
        isCurrent: item.index === currentIndex,
        onSelect: (index) => {
          send({ type: "navigate-to", index });
          // On a phone the list lives in its own tab; the point of tapping a
          // result is to land on the page. A real side panel stays put.
          if (targetTabId !== null) {
            void browser.tabs.update(targetTabId, { active: true }).catch(() => {});
          }
        },
      }),
    );
  });

  loadMoreObserver?.disconnect();
  loadMoreObserver = null;

  if (hasMore && items.length > 0) {
    const last = items[items.length - 1];
    const nextOffset = last === undefined ? 0 : last.index + 1;
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "result-item load-more";
    button.textContent = "載入更多";
    button.addEventListener("click", () => requestBatch(nextOffset));
    li.appendChild(button);
    fragment.appendChild(li);

    if (typeof IntersectionObserver !== "undefined") {
      loadMoreObserver = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          loadMoreObserver?.disconnect();
          loadMoreObserver = null;
          requestBatch(nextOffset);
        },
        { rootMargin: "200px" },
      );
      loadMoreObserver.observe(button);
    }
  }

  list.replaceChildren(fragment);
}

function handleMessage(msg: any): void {
  if (msg.type === "results-meta") {
    reconnectAttempts = 0;
    clearReconnectTimer();
    const keyword = String(msg.keyword ?? "");
    if (keyword !== currentKeyword) {
      currentKeyword = keyword;
      loadedItems.clear();
      hasMore = false;
    }
    totalCount = Number(msg.count) || 0;
    currentIndex = Number(msg.index);
    capped = msg.capped === true;
    termLimitHit = msg.termLimitHit === true;
    frameCount = Number(msg.frameCount) || 0;

    searchInput?.syncQuery(keyword);

    if (
      currentIndex >= 0 &&
      loadedItems.has(currentIndex) === false &&
      totalCount > 0
    ) {
      requestBatch(Math.floor(currentIndex / BATCH_SIZE) * BATCH_SIZE);
      return;
    }
    renderItems();
    return;
  }

  if (msg.type === "results") {
    reconnectAttempts = 0;
    clearReconnectTimer();
    const payload = msg as SearchResultsPayload;
    if (payload.keyword !== currentKeyword) {
      currentKeyword = payload.keyword;
      loadedItems.clear();
    }
    totalCount = payload.count;
    currentIndex = payload.index;
    capped = payload.capped === true;
    termLimitHit = payload.termLimitHit === true;
    frameCount = Number(payload.frameCount) || 0;
    searchInput?.syncQuery(payload.keyword);
    for (const item of payload.items) {
      loadedItems.set(item.index, item);
    }
    hasMore = payload.truncated;
    loading = false;

    if (pendingOffset !== null) {
      const next = pendingOffset;
      pendingOffset = null;
      requestBatch(next);
      return;
    }
    renderItems();
    return;
  }

  if (msg.type === "search-result") {
    totalCount = Number(msg.count) || 0;
    currentIndex = Number(msg.index);

    if (msg.reason === "search") {
      loadedItems.clear();
      currentKeyword = "";
      hasMore = false;
      loading = false;
      pendingOffset = null;
      renderItems();
      requestBatch(0);
      return;
    }

    // Navigation leaves the rows themselves untouched, so move the marker
    // instead of rebuilding the list. With no rows on screen yet (the panel
    // reconnected, or the current item is in another batch) a full render is
    // still the right thing.
    if (list?.querySelector("button.result-item[data-index]")) {
      updateCurrentRow();
    } else {
      renderItems();
    }
    if (loadedItems.has(currentIndex) === false) {
      requestBatch(Math.floor(Math.max(0, currentIndex) / BATCH_SIZE) * BATCH_SIZE);
    } else {
      focusCurrentItem();
    }
    return;
  }

  if (msg.type === "state") {
    currentKeyword = String(msg.keyword ?? "");
    totalCount = Number(msg.count) || 0;
    currentIndex = Number(msg.index);
    capped = msg.capped === true;
    termLimitHit = msg.termLimitHit === true;
    frameCount = Number(msg.frameCount) || 0;
    loadedItems.clear();
    hasMore = false;
    loading = false;
    pendingOffset = null;
    searchInput?.syncQuery(currentKeyword, true);
    requestBatch(0);
  }
}

function clearReconnectTimer(): void {
  if (reconnectTimer === undefined) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
}

function scheduleReconnect(): void {
  clearReconnectTimer();
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    if (statusEl) statusEl.textContent = "已中斷連線，請重新整理頁面";
    return;
  }

  reconnectAttempts++;
  if (statusEl) statusEl.textContent = "連線中斷，正在重試…";
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = undefined;
    void connectToTargetTab();
  }, 1200);
}

async function connectToTargetTab(): Promise<void> {
  clearReconnectTimer();
  const generation = ++connectionGeneration;

  if (port) {
    try {
      port.disconnect();
    } catch {
      // Ignore stale ports.
    }
    port = null;
  }
  if (list) list.replaceChildren();
  loadedItems.clear();
  totalCount = 0;
  currentIndex = -1;
  currentKeyword = "";
  frameCount = 0;
  hasMore = false;
  loading = false;
  pendingOffset = null;
  searchInput?.setUserEdited(false);

  try {
    let tabId = targetTabId ?? undefined;
    if (tabId === undefined) {
      const [tab] = await browser.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (generation !== connectionGeneration) return;
      tabId = tab?.id;
    }
    if (tabId === undefined) {
      if (statusEl) statusEl.textContent = "沒有可用頁面";
      return;
    }

    const nextPort = browser.tabs.connect(tabId, {
      name: "chinese-find-sidebar",
    });
    if (generation !== connectionGeneration) {
      nextPort.disconnect();
      return;
    }

    port = nextPort;
    nextPort.onMessage.addListener((msg) => {
      if (port !== nextPort) return;
      handleMessage(msg);
    });
    nextPort.onDisconnect.addListener(() => {
      if (port !== nextPort) return;
      port = null;
      scheduleReconnect();
    });
    send({ type: "get-results", offset: 0, limit: BATCH_SIZE });
  } catch {
    if (generation === connectionGeneration && statusEl) {
      statusEl.textContent =
        targetTabId !== null
          ? "頁面已關閉，請重新開啟搜尋"
          : "此頁面不支援擴充功能";
    }
  }
}

async function startSearch(
  query: string,
  addToHistory = false,
): Promise<void> {
  loadedItems.clear();
  currentKeyword = query.trim();
  totalCount = 0;
  currentIndex = -1;
  hasMore = false;
  loading = false;
  pendingOffset = null;
  renderItems();
  recentSearches.render();

  if (port === null) {
    await connectToTargetTab();
  }
  if (port === null) {
    if (statusEl) statusEl.textContent = "尚未連線，請切換到支援的頁面";
    return;
  }
  if (statusEl) statusEl.textContent = "搜尋中…";
  send({ type: "search", query });

  if (addToHistory && query.trim().length > 0) {
    void addSearchHistory(query).then(() => recentSearches.refresh());
  }
}

async function convertInputText(
  target: "simplified" | "traditional",
): Promise<void> {
  const { converters, ensureConverter } = await import(
    "../../shared/converter-logic"
  );
  const key = target === "simplified" ? "s" : "t";
  await ensureConverter(key);

  const converter = converters[key];
  if (converter === null || input === null || input.value.length === 0) {
    return;
  }

  const converted = converter.convert(input.value);
  if (converted !== input.value) {
    searchInput?.syncQuery(converted, true);
    void startSearch(converted, true);
  }
}

if (input) {
  searchInput = createSearchInputController({
    input,
    clearButton,
    debounceMs: 250,
    getActiveQuery: () => currentKeyword,
    hasResults: () => totalCount > 0,
    onSearch: (query, explicit) => {
      void startSearch(query, explicit);
    },
    onNavigate: (step) => {
      send({ type: "navigate", step });
    },
    onClear: () => {
      void startSearch("", false);
      input.focus();
    },
    onInput: () => {
      recentSearches.render();
    },
  });
}

document
  .getElementById("sidebar-input-convert-trad")
  ?.addEventListener("click", () => {
    void convertInputText("traditional");
  });

document
  .getElementById("sidebar-input-convert-simp")
  ?.addEventListener("click", () => {
    void convertInputText("simplified");
  });

document.getElementById("sidebar-prev")?.addEventListener("click", () => {
  send({ type: "navigate", step: -1 });
});

document.getElementById("sidebar-next")?.addEventListener("click", () => {
  send({ type: "navigate", step: 1 });
});

optionsButton?.addEventListener("click", openOptionsWindow);

browser.tabs.onActivated.addListener(() => {
  // A results tab is pinned to one page; following the active tab would make
  // it connect to itself as soon as it opens.
  if (targetTabId !== null) return;
  reconnectAttempts = 0;
  clearReconnectTimer();
  void connectToTargetTab();
});

async function init(): Promise<void> {
  await connectToTargetTab();
  if (targetTabId !== null && resultsTarget.query.length > 0) {
    searchInput?.syncQuery(resultsTarget.query, true);
    await startSearch(resultsTarget.query, false);
  }
}

updateClearButton();
void recentSearches.refresh();
void init();
