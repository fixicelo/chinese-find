/**
 * @fileoverview Headless search controller for the content script.
 *
 * This module manages the search state (matches, currentIndex, keyword),
 * coordinates the DOM search and highlighting modules, and exposes
 * functions that can be called via the messaging system from the popup.
 */

import {
  getSettings,
  subscribeToSettings,
  type UserSettings,
} from "../../shared/settings-logic";
import { debounce } from "../../shared/utils";
import {
  performSearch,
  type SearchMatch,
  type SearchOptions,
} from "./dom-search";
import * as highlight from "./highlighting";
import { mountHighlightContainer } from "./highlighting";

// ============================================================================
// Module State
// ============================================================================

let highlightContainer: HTMLElement;

let matches: SearchMatch[] = [];
let currentIndex = -1;
let currentKeyword = "";
let searchGeneration = 0;

/** Search/interaction behavior derived from user settings. */
const behavior = {
  matchVariants: true,
  matchCase: false,
  multiTerm: true,
  keepHighlights: true,
  inPageShortcuts: true,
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
  return affectsResults;
}

let domObserver: MutationObserver | null = null;
/** Set when a mutation arrives while the tab is hidden; searched on return. */
let pendingHiddenRefresh = false;
const debouncedObserverSearch = debounce(() => {
  if (!currentKeyword) return;
  if (document.hidden) {
    pendingHiddenRefresh = true;
    return;
  }
  void runSearch(true);
}, 500);

// ============================================================================
// Initialization
// ============================================================================

export function initSearchController(): void {
  highlightContainer = highlight.initHighlightContainer();

  void getSettings().then((settings) => {
    highlight.applyHighlightSettings(settings);
    applyBehaviorSettings(settings);
  });

  subscribeToSettings((settings) => {
    highlight.applyHighlightSettings(settings);
    const affectsResults = applyBehaviorSettings(settings);
    if (affectsResults && currentKeyword) {
      void runSearch(true);
    } else {
      highlight.renderHighlights(highlightContainer, matches, currentIndex);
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
 * Returns the current search state for the popup to restore on open.
 */
export function getSearchState(): {
  keyword: string;
  count: number;
  index: number;
} {
  return {
    keyword: currentKeyword,
    count: matches.length,
    index: currentIndex,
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
  if (currentKeyword) {
    await runSearch(true);
  }
  return { count: matches.length, index: currentIndex };
}

/**
 * Clears all highlights and resets search state.
 */
export function clearSearch(): void {
  currentKeyword = "";
  highlight.clearAllHighlights(highlightContainer, () => {
    matches = [];
    currentIndex = -1;
  });
  stopDomObserver();
}

/**
 * Called when the popup port disconnects. Highlights persist by default so
 * users can browse results; the setting restores the old clear-on-close.
 */
export function handlePopupDisconnect(): void {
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
  if (quoted) return [quoted[1]];
  return trimmed.split(/\s+/);
}

async function runSearch(isAutomatic = false): Promise<void> {
  if (!document.body) return;

  mountHighlightContainer(highlightContainer);

  const keyword = currentKeyword;
  if (!keyword.trim()) {
    highlight.clearAllHighlights(highlightContainer, () => {
      matches = [];
      currentIndex = -1;
    });
    return;
  }

  const oldCurrentRange =
    currentIndex >= 0 && currentIndex < matches.length
      ? matches[currentIndex].range
      : null;
  const oldCurrentIndex = currentIndex;

  // Keep existing highlights on screen while the new search runs; results
  // replace them atomically below, avoiding a flicker on every keystroke.
  const generation = ++searchGeneration;
  const newMatches = await performSearch(
    behavior.multiTerm ? parseSearchTerms(keyword) : [keyword.trim()],
    searchOptions(),
    () => generation !== searchGeneration,
    observeShadowRoot,
  );

  if (generation !== searchGeneration) return;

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
  }
}

// ============================================================================
// DOM Mutation Observation
// ============================================================================

function initDomObserver(): void {
  domObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (highlightContainer.contains(mutation.target as Node)) {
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

function navigate(step: number): void {
  if (matches.length === 0) return;

  currentIndex =
    step === 0 ? 0 : (currentIndex + step + matches.length) % matches.length;

  highlight.renderHighlights(highlightContainer, matches, currentIndex);

  try {
    matches[currentIndex]?.range.startContainer.parentElement?.scrollIntoView({
      block: "center",
      behavior: "auto",
    });
  } catch {
    /* Range may be invalid */
  }
}
