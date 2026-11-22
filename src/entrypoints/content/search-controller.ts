/**
 * @fileoverview Headless search controller for the content script.
 *
 * This module manages the search state (matches, currentIndex, keyword),
 * coordinates the DOM search and highlighting modules, and exposes
 * functions that can be called via the messaging system from the popup.
 */

import {
  colorSettingInk,
  colorSettingToRgba,
  DEFAULT_SETTINGS,
  getSettings,
  subscribeToSettings,
  type UserSettings,
} from "../../shared/settings-logic";
import type {
  SearchResultItem,
  SearchResultsPayload,
} from "../../types/messaging";
import { debounce } from "../../shared/utils";
import {
  performSearch,
  type SearchMatch,
  type SearchOptions,
  type SearchStats,
} from "./dom-search";
import * as highlight from "./highlighting";
import {
  hideResultHud,
  initResultHud,
  updateResultHud,
} from "./result-hud";

// ============================================================================
// Module State
// ============================================================================

let highlightContainer: HTMLElement;

let matches: SearchMatch[] = [];
let currentIndex = -1;
let currentKeyword = "";
let searchGeneration = 0;
/** Set when the last search stopped at a safety cap instead of the page end. */
let lastSearchCapped = false;
/** Set when the query had more distinct terms than MAX_TERMS. */
let lastTermLimitHit = false;

/** Maximum snippets sent to preview UIs such as the side panel. */
const MAX_PREVIEW_BATCH = 200;



const searchStateListeners = new Set<() => void>();

/** Search/interaction behavior derived from user settings. */
const behavior = {
  matchVariants: true,
  matchCase: false,
  multiTerm: true,
  keepHighlights: true,
  inPageShortcuts: true,
  showHud: true,
  locatePulse: false,
  matchHighlightColors: [] as string[],
  matchHighlightInks: [] as (string | null)[],
  currentHighlightColor: "",
  currentHighlightInk: null as string | null,
};

function searchOptions(): SearchOptions {
  return {
    matchCase: behavior.matchCase,
    useRegex: false,
    exactMatch: !behavior.matchVariants,
  };
}

/**
 * Applies behavior-related settings.
 * @returns true when a field affecting match results changed.
 */
function applyBehaviorSettings(settings: UserSettings): boolean {
  const affectsResults =
    behavior.matchVariants !== settings.matchVariants ||
    behavior.matchCase !== settings.matchCase ||
    behavior.multiTerm !== settings.multiTerm;
  behavior.matchVariants = settings.matchVariants;
  behavior.matchCase = settings.matchCase;
  behavior.multiTerm = settings.multiTerm;
  behavior.keepHighlights = settings.keepHighlights;
  behavior.inPageShortcuts = settings.inPageShortcuts;
  behavior.showHud = settings.showHud;
  behavior.locatePulse = settings.locatePulse;
  behavior.matchHighlightColors = settings.matchHighlights.map(
    colorSettingToRgba,
  );
  behavior.matchHighlightInks = settings.matchHighlights.map(colorSettingInk);
  behavior.currentHighlightColor = colorSettingToRgba(settings.currentHighlight);
  behavior.currentHighlightInk = colorSettingInk(settings.currentHighlight);
  return affectsResults;
}

let domObserver: MutationObserver | null = null;
/** Set when a mutation arrives while the tab is hidden; searched on return. */
let pendingHiddenRefresh = false;
/** Non-zero while page conversion is rewriting text nodes. */
let observerSuspendedCount = 0;
const debouncedObserverSearch = debounce(() => {
  if (!currentKeyword) return;
  if (document.hidden) {
    pendingHiddenRefresh = true;
    return;
  }
  void runSearch(true);
}, 500);

/**
 * Temporarily ignores DOM mutations. Used while page conversion rewrites
 * text: the caller refreshes the search explicitly, and replaying the
 * conversion mutations would otherwise schedule a duplicate search.
 */
export function suspendDomObserver(): void {
  observerSuspendedCount++;
}

/** Resumes mutation handling and discards mutations queued while suspended. */
export function resumeDomObserver(): void {
  if (observerSuspendedCount === 0) return;
  observerSuspendedCount--;
  if (observerSuspendedCount === 0) {
    domObserver?.takeRecords();
  }
}

// ============================================================================
// Initialization
// ============================================================================

let initializationPromise: Promise<void> | null = null;
let initialized = false;

async function initSearchController(): Promise<void> {
  highlightContainer = highlight.initHighlightContainer();
  initResultHud({
    onPrevious: () => navigate(-1),
    onNext: () => navigate(1),
    onClose: () => clearSearch(),
  });

  const settings = await getSettings();
  highlight.applyHighlightSettings(settings);
  applyBehaviorSettings(settings);

  subscribeToSettings((settings) => {
    highlight.applyHighlightSettings(settings);
    const affectsResults = applyBehaviorSettings(settings);
    if (affectsResults && currentKeyword) {
      void runSearch(true);
    } else {
      highlight.renderHighlights(highlightContainer, matches, currentIndex);
      updateHud();
    }
  });

  initDomObserver();

  // In-page keyboard control while results are active, mirroring the native
  // find bar: F3 / Ctrl(Cmd)+G navigate, Esc clears. Highlights survive
  // popup close, so this is how users keep working with them.
  window.addEventListener(
    "keydown",
    (event) => {
      if (!behavior.inPageShortcuts || matches.length === 0) return;

      if (event.key === "Escape") {
        clearSearch();
        return;
      }

      const isNavKey =
        event.key === "F3" ||
        ((event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          event.key.toLowerCase() === "g");
      if (isNavKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        navigate(event.shiftKey ? -1 : 1);
      }
    },
    true,
  );

  // Catch up on mutations that were skipped while the tab was hidden.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && pendingHiddenRefresh) {
      pendingHiddenRefresh = false;
      if (currentKeyword) void runSearch(true);
    }
  });

  // Overlay fallback only: engine-painted highlights track layout natively.
  if (highlight.needsViewportTracking) {
    const refresh = () => highlight.handleViewportChange(highlightContainer);
    window.addEventListener("scroll", refresh, {
      passive: true,
      capture: true,
    });
    window.addEventListener("resize", refresh, {
      passive: true,
      capture: true,
    });
  }

  initialized = true;
}

/**
 * Initializes the search controller on first use. Content scripts are
 * injected on every page, but most pages never open the extension; deferring
 * storage reads and listeners until the first popup/context-menu interaction
 * keeps idle pages quiet.
 */
export function ensureSearchController(): Promise<void> {
  if (!initializationPromise) {
    initializationPromise = initSearchController().catch((error) => {
      initializationPromise = null;
      initialized = false;
      throw error;
    });
  }
  return initializationPromise;
}

// ============================================================================
// Public API (called via messaging from the popup)
// ============================================================================

/**
 * Applies a search keyword, performing a fresh search and highlighting results.
 * Skips re-searching if the keyword hasn't changed (the DOM observer handles
 * page-content changes separately).
 */
export async function applySearchKeyword(
  keyword: string,
): Promise<{ count: number; index: number }> {
  if (!keyword.trim()) {
    clearSearch();
    return { count: 0, index: -1 };
  }

  // Same keyword — return current state without re-searching.
  if (keyword === currentKeyword && matches.length > 0) {
    return { count: matches.length, index: currentIndex };
  }

  currentKeyword = keyword;
  await runSearch(false);
  return { count: matches.length, index: currentIndex };
}

/**
 * Navigates to the next/previous match.
 */
export function navigateMatches(
  step: number,
): { count: number; index: number } {
  navigate(step);
  return { count: matches.length, index: currentIndex };
}

/**
 * Number of frame elements in the top document. The UI reports this so a
 * search that returns nothing can explain that iframe content is out of
 * scope instead of implying the whole page was searched.
 */
function countFrames(): number {
  return document.querySelectorAll("iframe, frame").length;
}

/**
 * Returns the current search state for the popup to restore on open.
 */
export function getSearchState(): {
  keyword: string;
  count: number;
  index: number;
  capped: boolean;
  termLimitHit: boolean;
  frameCount: number;
} {
  return {
    keyword: currentKeyword,
    count: matches.length,
    index: currentIndex,
    capped: lastSearchCapped,
    termLimitHit: lastTermLimitHit,
    frameCount: countFrames(),
  };
}

/** Subscribes to search-state changes for live previews such as the sidebar. */
export function subscribeToSearchState(listener: () => void): () => void {
  searchStateListeners.add(listener);
  return () => {
    searchStateListeners.delete(listener);
  };
}

function notifySearchState(): void {
  for (const listener of searchStateListeners) {
    listener();
  }
}

/** Returns the current results (with snippets) for preview UIs. */
export function getSearchResults(
  offset = 0,
  limit = MAX_PREVIEW_BATCH,
): SearchResultsPayload {
  const start = Math.max(0, offset);
  const end = Math.min(matches.length, start + Math.max(1, limit));
  return {
    keyword: currentKeyword,
    count: matches.length,
    index: currentIndex,
    items: matches.slice(start, end).map((match, index) => ({
      index: start + index,
      snippet: match.snippet,
      text: match.range.toString(),
      term: match.term,
      highlights: match.highlights,
      color:
        behavior.matchHighlightColors[
          match.term % behavior.matchHighlightColors.length
        ] ??
          colorSettingToRgba(
            DEFAULT_SETTINGS.matchHighlights[0] ?? { hex: "#ffff00", alpha: 1 },
          ),
      ink:
        behavior.matchHighlightInks[
          match.term % behavior.matchHighlightInks.length
        ] ?? null,
    })),
    truncated: end < matches.length,
    capped: lastSearchCapped,
    termLimitHit: lastTermLimitHit,
    frameCount: countFrames(),
  };
}

/**
 * Re-runs the current search against the updated DOM. Used after operations
 * that rewrite text nodes in place (e.g. page conversion), which collapse the
 * previously stored Ranges and would otherwise leave stale, invisible
 * highlights.
 */
export async function refreshSearch(): Promise<{
  count: number;
  index: number;
}> {
  // A direct refresh supersedes any mutation-triggered search queued before
  // or during the page rewrite.
  debouncedObserverSearch.cancel();
  if (currentKeyword) {
    await runSearch(true);
  }
  return { count: matches.length, index: currentIndex };
}

/**
 * Clears all highlights and resets search state.
 */
export function clearSearch(): void {
  // Invalidate in-flight searches. Without this bump, a search that resolves
  // after clearing would pass the generation check in runSearch() and render
  // stale matches back onto the page.
  searchGeneration++;
  currentKeyword = "";
  pendingHiddenRefresh = false;
  lastSearchCapped = false;
  lastTermLimitHit = false;
  highlight.clearAllHighlights(highlightContainer, () => {
    matches = [];
    currentIndex = -1;
  });
  stopDomObserver();
  hideResultHud();
  notifySearchState();
}

/**
 * Called when the popup port disconnects. Highlights persist by default so
 * users can browse results; the setting restores the old clear-on-close.
 */
export function handlePopupDisconnect(): void {
  // A popup may connect and disconnect before lazy initialization completes.
  if (!initialized) return;
  if (!behavior.keepHighlights) {
    clearSearch();
  }
}

// ============================================================================
// Search Logic
// ============================================================================

/**
 * Splits the raw query into search terms. Whitespace separates terms (each
 * gets its own highlight color); wrapping the whole query in quotes —
 * straight "..." , curly “...” or CJK 「...」/『...』 — searches it as a
 * single phrase, spaces included.
 */
function parseSearchTerms(raw: string): string[] {
  const trimmed = raw.trim();
  const quoted =
    /^"(.+)"$/s.exec(trimmed) ??
    /^“(.+)”$/s.exec(trimmed) ??
    /^「(.+)」$/s.exec(trimmed) ??
    /^『(.+)』$/s.exec(trimmed);
  const inner = quoted?.[1];
  return inner === undefined ? trimmed.split(/\s+/) : [inner];
}

function updateHud(): void {
  if (behavior.showHud) {
    updateResultHud({
      keyword: currentKeyword,
      count: matches.length,
      index: currentIndex,
    });
  } else {
    hideResultHud();
  }
  notifySearchState();
}

async function runSearch(isAutomatic = false): Promise<void> {
  if (!document.body) return;

  highlight.mountHighlightContainer(highlightContainer);

  const keyword = currentKeyword;
  if (!keyword.trim()) {
    // A keyword may become empty while an earlier search is still pending.
    // Invalidate it before clearing so it cannot render late.
    searchGeneration++;
    lastSearchCapped = false;
    lastTermLimitHit = false;
    highlight.clearAllHighlights(highlightContainer, () => {
      matches = [];
      currentIndex = -1;
    });
    stopDomObserver();
    hideResultHud();
    notifySearchState();
    return;
  }

  const oldCurrentRange =
    currentIndex >= 0 && currentIndex < matches.length
      ? (matches[currentIndex]?.range ?? null)
      : null;
  const oldCurrentIndex = currentIndex;

  // Keep existing highlights on screen while the new search runs; results
  // replace them atomically below, avoiding a flicker on every keystroke.
  const generation = ++searchGeneration;
  const stats: SearchStats = {
    capped: false,
    terms: 0,
    requestedTerms: 0,
  };
  const newMatches = await performSearch(
    behavior.multiTerm ? parseSearchTerms(keyword) : [keyword.trim()],
    searchOptions(),
    () => generation !== searchGeneration,
    observeShadowRoot,
    stats,
  );

  if (generation !== searchGeneration) return;

  lastSearchCapped = stats.capped;
  lastTermLimitHit = stats.requestedTerms > stats.terms;
  matches = newMatches;
  if (matches.length > 0) {
    if (isAutomatic) {
      let newIndex = -1;
      if (oldCurrentRange) {
        newIndex = matches.findIndex(
          (match) =>
            match.range.startContainer === oldCurrentRange.startContainer &&
            match.range.endContainer === oldCurrentRange.endContainer &&
            match.range.startOffset === oldCurrentRange.startOffset &&
            match.range.endOffset === oldCurrentRange.endOffset,
        );
      }
      // Fall back to the previous numeric position (e.g. after a page
      // conversion the old Ranges are gone but the match order is preserved).
      if (
        newIndex === -1 &&
        oldCurrentIndex > 0 &&
        oldCurrentIndex < matches.length
      ) {
        newIndex = oldCurrentIndex;
      }
      currentIndex = newIndex !== -1 ? newIndex : 0;
      highlight.renderHighlights(highlightContainer, matches, currentIndex);
      updateHud();
    } else {
      navigate(0);
    }
    startDomObserver();
  } else {
    highlight.clearAllHighlights(highlightContainer, () => {
      matches = [];
      currentIndex = -1;
    });
    stopDomObserver();
    hideResultHud();
    notifySearchState();
  }
}

// ============================================================================
// DOM Mutation Observation
// ============================================================================

function isExtensionOverlayNode(node: Node): boolean {
  return (
    node instanceof Element &&
    node.classList.contains("chinese-find-pulse")
  );
}

function isIgnoredMutation(mutation: MutationRecord): boolean {
  if (highlightContainer.contains(mutation.target as Node)) return true;

  if (mutation.type === "childList") {
    const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return (
      changedNodes.length > 0 &&
      changedNodes.every(
        (node) =>
          isExtensionOverlayNode(node) || highlightContainer.contains(node),
      )
    );
  }

  return false;
}

function initDomObserver(): void {
  domObserver = new MutationObserver((mutations) => {
    if (observerSuspendedCount > 0) return;

    for (const mutation of mutations) {
      if (isIgnoredMutation(mutation)) {
        continue;
      }
      if (
        mutation.type === "childList" ||
        mutation.type === "characterData"
      ) {
        debouncedObserverSearch();
        return;
      }
    }
  });
}

function startDomObserver(): void {
  if (document.body) {
    domObserver?.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
}

/**
 * Observes a shadow root discovered during a search. The body observer does
 * not see into shadow trees, so each one needs its own subscription.
 * Re-observing the same root is a cheap no-op (options are replaced).
 */
function observeShadowRoot(root: ShadowRoot): void {
  domObserver?.observe(root, {
    childList: true,
    characterData: true,
    subtree: true,
  });
}

function stopDomObserver(): void {
  domObserver?.disconnect();
}

// ============================================================================
// Navigation
// ============================================================================

/** Walks up the tree, crossing shadow boundaries via the host element. */
function parentOf(el: Element): HTMLElement | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? (root.host as HTMLElement) : null;
}

/**
 * Scrolls a range into view without ever touching `overflow: hidden`
 * ancestors. `scrollIntoView()` re-centers every scrollable ancestor —
 * including hidden-overflow containers like tab bars — and since those have
 * no scrollbar, the shifted content looks permanently broken to the user.
 *
 * Only user-scrollable containers (`overflow: auto|scroll`) are adjusted,
 * then the window scroller centers the match vertically.
 */
function scrollRangeIntoView(range: Range): void {
  let el =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;

  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    const scrollableY =
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      el.scrollHeight > el.clientHeight;
    const scrollableX =
      (style.overflowX === "auto" || style.overflowX === "scroll") &&
      el.scrollWidth > el.clientWidth;

    if (scrollableY || scrollableX) {
      const target = range.getBoundingClientRect();
      const container = el.getBoundingClientRect();
      if (
        scrollableY &&
        (target.top < container.top || target.bottom > container.bottom)
      ) {
        el.scrollTop +=
          target.top -
          container.top -
          (el.clientHeight - target.height) / 2;
      }
      if (
        scrollableX &&
        (target.left < container.left || target.right > container.right)
      ) {
        el.scrollLeft +=
          target.left -
          container.left -
          (el.clientWidth - target.width) / 2;
      }
    }
    el = parentOf(el);
  }

  const rect = range.getBoundingClientRect();
  const top =
    window.scrollY + rect.top - (window.innerHeight - rect.height) / 2;
  let left = window.scrollX;
  if (rect.left < 0) {
    left = window.scrollX + rect.left - 16;
  } else if (rect.right > window.innerWidth) {
    left = window.scrollX + rect.right - window.innerWidth + 16;
  }
  window.scrollTo({ top: Math.max(0, top), left: Math.max(0, left) });
}

function goToIndex(index: number, pulse: boolean): void {
  if (matches.length === 0) return;

  currentIndex = ((index % matches.length) + matches.length) % matches.length;
  highlight.renderHighlights(highlightContainer, matches, currentIndex);
  updateHud();

  const current = matches[currentIndex]?.range;
  if (current === undefined) return;

  // Skip scrolling entirely when the match is already fully visible.
  if (highlight.isRangeFullyVisible(current) === false) {
    try {
      scrollRangeIntoView(current);
    } catch {
      /* Range may be invalid */
    }
  }

  // Guide the eye on explicit navigation only; pulsing on every keystroke
  // (step 0 lands on the first match of each new search) would be noisy.
  if (pulse && behavior.locatePulse) {
    highlight.pulseAtRange(current);
  }
}

function navigate(step: number): void {
  if (matches.length === 0) return;
  goToIndex(step === 0 ? 0 : currentIndex + step, step !== 0);
}

/** Navigates directly to a result index (used by preview/sidebar UIs). */
export function navigateTo(
  index: number,
  pulse = true,
): { count: number; index: number } {
  goToIndex(index, pulse);
  return { count: matches.length, index: currentIndex };
}
