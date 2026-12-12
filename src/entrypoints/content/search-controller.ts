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
import * as frameHighlight from "./frame-highlighting";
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
/**
 * Unreachable-frame count for the last search. Walking every document's
 * frames is only worth doing once per search, not on every state broadcast
 * (each navigation and each observer refresh asks for it).
 */
let lastFrameCount = 0;
/** Full settings, kept for regenerating frame highlight styles. */
let currentSettings: UserSettings = DEFAULT_SETTINGS;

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
    exactMatch: !behavior.matchVariants,
  };
}

/**
 * Applies behavior-related settings.
 * @returns true when a field affecting match results changed.
 */
function applyBehaviorSettings(settings: UserSettings): boolean {
  currentSettings = settings;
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

/**
 * Partition of the current matches into top-document and per-frame lists.
 * Reused while `matches` is the same array: the highlighters detect "only the
 * current index moved" by array identity and then update just the two affected
 * ranges instead of rebuilding thousands of registry entries per navigation.
 */
let partition: {
  matches: SearchMatch[];
  topMatches: SearchMatch[];
  frames: Map<Document, frameHighlight.FrameHighlightState>;
} | null = null;

/**
 * Paints the current matches. Ranges from same-origin frames belong to a
 * different document with its own `CSS.highlights` registry, so they go to
 * the frame layer instead of the top-document highlighter.
 */
function renderHighlightViews(): void {
  if (partition === null || partition.matches !== matches) {
    const topMatches: SearchMatch[] = [];
    const frames = new Map<Document, frameHighlight.FrameHighlightState>();

    for (const match of matches) {
      const doc = match.range.startContainer.ownerDocument ?? document;
      if (doc === document) {
        topMatches.push(match);
        continue;
      }
      let state = frames.get(doc);
      if (!state) {
        state = { matches: [], currentIndex: -1 };
        frames.set(doc, state);
      }
      state.matches.push(match);
    }
    partition = { matches, topMatches, frames };
  }

  // Locate the current match inside its own list without reallocating them.
  let topCurrentIndex = -1;
  for (const state of partition.frames.values()) state.currentIndex = -1;
  const current =
    currentIndex >= 0 ? matches[currentIndex] : undefined;
  if (current !== undefined) {
    const doc = current.range.startContainer.ownerDocument ?? document;
    if (doc === document) {
      topCurrentIndex = partition.topMatches.indexOf(current);
    } else {
      const state = partition.frames.get(doc);
      if (state) state.currentIndex = state.matches.indexOf(current);
    }
  }

  highlight.renderHighlights(
    highlightContainer,
    partition.topMatches,
    topCurrentIndex,
  );
  frameHighlight.renderFrameHighlights(partition.frames, currentSettings);
}

/** Clears top-document and frame highlights and resets the match state. */
function clearHighlightViews(): void {
  partition = null;
  highlight.clearAllHighlights(highlightContainer, () => {
    matches = [];
    currentIndex = -1;
  });
  frameHighlight.clearFrameHighlights();
}

let domObserver: MutationObserver | null = null;
/** Set when a mutation arrives while the tab is hidden; searched on return. */
let pendingHiddenRefresh = false;
/** Keeps watching for late content after a search found nothing. */
let zeroResultWatchTimer: number | undefined;
/** Throttles full re-searches while waiting for that late content. */
let lastLateSearch = 0;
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
    // Frame observers queue their own records; left alone they would deliver
    // the conversion's mutations after the resume and schedule a duplicate
    // search on top of the explicit refresh.
    for (const observer of frameObservers.values()) observer.takeRecords();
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
      renderHighlightViews();
      updateHud();
    }
  });

  initDomObserver();

  // In-page keyboard control while results are active: Enter / Shift+Enter
  // navigate, Esc clears. Highlights survive the popup closing, so this is
  // how users keep working with them. Enter is also how pages activate the
  // control the user is standing on, so anything editable or interactive —
  // fields, buttons, links, menus, editable regions — keeps its own Enter.
  const ownsEnter = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return (
      target.closest(
        'input, textarea, select, button, a[href], summary, [contenteditable=""], [contenteditable="true"], [role="button"], [role="link"], [role="textbox"], [role="combobox"], [role="menuitem"]',
      ) !== null
    );
  };

  window.addEventListener(
    "keydown",
    (event) => {
      if (!behavior.inPageShortcuts || matches.length === 0) return;

      if (event.key === "Escape") {
        clearSearch();
        return;
      }

      if (event.key !== "Enter") return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
        return;
      }
      if (ownsEnter(event.target)) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      navigate(event.shiftKey ? -1 : 1);
    },
    true,
  );

  // Catch up on mutations that were skipped while the tab was hidden, and
  // re-filter once real geometry exists again: the hidden-document search
  // above deliberately trusts CSS alone.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    pendingHiddenRefresh = false;
    if (currentKeyword) {
      stopZeroResultWatch();
      void runSearch(true);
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
 * Number of frames whose content the search cannot reach: cross-origin
 * frames (no `contentDocument`) and frames that have not loaded yet.
 * Same-origin frames are walked by the search and are not counted.
 */
function countFrames(): number {
  let count = 0;
  const visit = (doc: Document): void => {
    for (const el of Array.from(doc.querySelectorAll("iframe, frame"))) {
      let child: Document | null = null;
      try {
        child = (el as HTMLIFrameElement).contentDocument;
      } catch {
        child = null;
      }
      if (!child?.body) {
        count++;
        continue;
      }
      visit(child);
    }
  };
  visit(document);
  return count;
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
    frameCount: lastFrameCount,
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
    frameCount: lastFrameCount,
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
  lastFrameCount = 0;
  clearHighlightViews();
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
    lastFrameCount = 0;
    clearHighlightViews();
    stopDomObserver();
    hideResultHud();
    notifySearchState();
    return;
  }

  if (!isAutomatic) stopZeroResultWatch();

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
    candidateHits: 0,
  };
  const terms = behavior.multiTerm
    ? parseSearchTerms(keyword)
    : [keyword.trim()];
  const options = searchOptions();
  let newMatches = await performSearch(
    terms,
    options,
    () => generation !== searchGeneration,
    observeShadowRoot,
    stats,
  );

  // Android may render the page without usable range geometry while the
  // extension panel is open. If text candidates existed but every one was
  // filtered as unpainted, retry by CSS visibility alone rather than telling
  // the user the page has no match.
  if (
    newMatches.length === 0 &&
    stats.candidateHits > 0 &&
    /Android/i.test(navigator.userAgent) &&
    generation === searchGeneration
  ) {
    newMatches = await performSearch(
      terms,
      { ...options, ignorePaintedGeometry: true },
      () => generation !== searchGeneration,
      observeShadowRoot,
      stats,
    );
  }

  if (generation !== searchGeneration) return;

  lastSearchCapped = stats.capped;
  lastTermLimitHit = stats.requestedTerms > stats.terms;
  lastFrameCount = countFrames();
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
      renderHighlightViews();
      updateHud();
    } else {
      navigate(0);
    }
    stopZeroResultWatch();
    startDomObserver();
  } else {
    clearHighlightViews();
    hideResultHud();
    notifySearchState();
    // Keep watching for lazy content (comments, infinite lists) instead of
    // giving up the moment the first pass sees an incomplete page.
    watchForLateContent();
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

function handleMutations(mutations: MutationRecord[]): void {
  if (observerSuspendedCount > 0) return;

  // Pages such as YouTube mutate constantly (timers, counters). While a
  // zero-result search is waiting for lazy content, a full re-search on every
  // one of those would be worse than the wait. One pass every few seconds is
  // enough to catch the comments when they arrive.
  if (zeroResultWatchTimer !== undefined && matches.length === 0) {
    const now = performance.now();
    if (now - lastLateSearch < 3000) return;
    lastLateSearch = now;
  }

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
}

function initDomObserver(): void {
  domObserver = new MutationObserver(handleMutations);
}

/** Per-document observers: a frame's nodes are not covered by the top one. */
const frameObservers = new Map<Document, MutationObserver>();
/** Frames already given a load listener, and the listeners to remove. */
const observedFrames = new Set<HTMLIFrameElement>();
const frameLoadCleanups: Array<() => void> = [];

function observerFor(doc: Document): MutationObserver | null {
  if (doc === document) return domObserver;
  const win = doc.defaultView;
  if (!win) return null;
  let observer = frameObservers.get(doc);
  if (!observer) {
    observer = new win.MutationObserver(handleMutations);
    frameObservers.set(doc, observer);
  }
  return observer;
}

function observeBody(doc: Document): void {
  if (!doc.body) return;
  observerFor(doc)?.observe(doc.body, {
    childList: true,
    characterData: true,
    subtree: true,
  });
}

/**
 * Subscribes to same-origin frames that are currently part of the page.
 * Iframe content changes do not bubble to the top document, so each frame
 * body (and shadow roots found there) needs its own observer. A load
 * listener catches frames that navigate and replace their document.
 */
function observeFrameDocuments(): void {
  const visit = (doc: Document): void => {
    for (const el of Array.from(doc.querySelectorAll("iframe, frame"))) {
      let child: Document | null = null;
      try {
        child = (el as HTMLIFrameElement).contentDocument;
      } catch {
        child = null;
      }
      if (!child?.body) continue;
      observeBody(child);
      visit(child);

      const frame = el as HTMLIFrameElement;
      if (!observedFrames.has(frame)) {
        observedFrames.add(frame);
        const win = child.defaultView;
        if (win) {
          const onLoad = () => {
            if (!currentKeyword) return;
            observeFrameDocuments();
            debouncedObserverSearch();
          };
          win.addEventListener("load", onLoad);
          frameLoadCleanups.push(() => win.removeEventListener("load", onLoad));
        }
      }
    }
  };
  visit(document);
}

function stopZeroResultWatch(): void {
  lastLateSearch = 0;
  if (zeroResultWatchTimer === undefined) return;
  clearTimeout(zeroResultWatchTimer);
  zeroResultWatchTimer = undefined;
}

/**
 * After a zero-result search, watch the page for a short while longer.
 * Comments and other lazy sections often arrive after the popup has already
 * searched, and without an observer the page could never recover on its own.
 */
function watchForLateContent(): void {
  startDomObserver();
  if (zeroResultWatchTimer !== undefined) return;
  lastLateSearch = 0;
  zeroResultWatchTimer = window.setTimeout(() => {
    zeroResultWatchTimer = undefined;
    if (currentKeyword.length > 0 && matches.length === 0) stopDomObserver();
  }, 15000);
}

function startDomObserver(): void {
  if (document.body) {
    domObserver?.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
  observeFrameDocuments();
}

/**
 * Observes a shadow root discovered during a search. The body observer does
 * not see into shadow trees, so each one needs its own subscription.
 * Re-observing the same root is a cheap no-op (options are replaced).
 */
function observeShadowRoot(root: ShadowRoot): void {
  observerFor(root.ownerDocument ?? document)?.observe(root, {
    childList: true,
    characterData: true,
    subtree: true,
  });
}

function stopDomObserver(): void {
  stopZeroResultWatch();
  domObserver?.disconnect();
  for (const observer of frameObservers.values()) observer.disconnect();
  frameObservers.clear();
  for (const cleanup of frameLoadCleanups) cleanup();
  frameLoadCleanups.length = 0;
  observedFrames.clear();
}

// ============================================================================
// Navigation
// ============================================================================

/** Walks up the tree, crossing shadow boundaries via the host element. */
function parentOf(el: Element): HTMLElement | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root && "host" in root ? ((root as ShadowRoot).host as HTMLElement) : null;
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
function scrollRangeWithin(range: Range, doc: Document): void {
  const win = doc.defaultView ?? window;
  let el =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;

  while (el && el !== doc.body && el !== doc.documentElement) {
    const style = win.getComputedStyle(el);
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
  const top = win.scrollY + rect.top - (win.innerHeight - rect.height) / 2;
  let left = win.scrollX;
  if (rect.left < 0) {
    left = win.scrollX + rect.left - 16;
  } else if (rect.right > win.innerWidth) {
    left = win.scrollX + rect.right - win.innerWidth + 16;
  }
  win.scrollTo({ top: Math.max(0, top), left: Math.max(0, left) });
}

/**
 * Scrolls a range into view. Frame ranges scroll inside their own document
 * first (its scrollbars are separate), then each host frame is brought into
 * its parent viewport — with the same overflow-safe scrolling, because
 * `scrollIntoView()` on the frame would re-center hidden-overflow ancestors
 * of the parent document just the same.
 */
function scrollRangeIntoView(range: Range): void {
  const doc = range.startContainer.ownerDocument ?? document;
  scrollRangeWithin(range, doc);

  let current = doc;
  for (let depth = 0; current !== document && depth < 20; depth++) {
    const frame = current.defaultView?.frameElement;
    if (!frame) return;
    const parentDoc = frame.ownerDocument;
    try {
      const frameRange = parentDoc.createRange();
      frameRange.selectNode(frame);
      scrollRangeWithin(frameRange, parentDoc);
    } catch {
      /* Frame may have navigated away. */
      return;
    }
    current = parentDoc;
  }
}

function goToIndex(index: number, pulse: boolean): void {
  if (matches.length === 0) return;

  currentIndex = ((index % matches.length) + matches.length) % matches.length;
  renderHighlightViews();
  updateHud();

  const current = matches[currentIndex]?.range;
  if (current === undefined) return;

  // Skip scrolling entirely when the match is already fully visible.
  // Frame matches always scroll: the top document's viewport check cannot
  // tell whether the frame's own viewport is on screen.
  if (
    (current.startContainer.ownerDocument ?? document) !== document ||
    highlight.isRangeFullyVisible(current) === false
  ) {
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
