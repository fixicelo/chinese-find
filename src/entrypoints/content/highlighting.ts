/**
 * @fileoverview Highlight rendering.
 *
 * Two rendering paths with equivalent functionality:
 *
 * 1. CSS Custom Highlight API (Chrome 105+, Firefox 140+, Safari 17.2+):
 *    Ranges are registered in `CSS.highlights` and painted by the engine.
 *    No overlay elements, no scroll/resize work, no layout reads.
 *
 * 2. Overlay fallback: absolutely-positioned divs, rebuilt on viewport
 *    changes.
 *
 * All rendering is coalesced through a single requestAnimationFrame slot
 * that always paints the *latest* state, so rapid render requests can never
 * paint stale matches.
 */

import {
  colorSettingToRgba,
  type UserSettings,
} from "../../shared/settings-logic";
import type { SearchMatch } from "./dom-search";

/**
 * Registry names for per-term match colors. The first term uses the
 * user-configurable color; the rest use a fixed palette. Terms beyond the
 * palette cycle.
 */
const MATCH_HIGHLIGHT_NAMES = [
  "chinese-find-match",
  "chinese-find-match-1",
  "chinese-find-match-2",
  "chinese-find-match-3",
  "chinese-find-match-4",
];
const CURRENT_HIGHLIGHT_NAME = "chinese-find-current";

/**
 * Background colors per term slot, all driven by CSS variables set from
 * user settings in {@link applyHighlightSettings}. Fallbacks mirror
 * DEFAULT_SETTINGS. Keep in sync with style.css.
 */
const TERM_COLORS = [
  "var(--chinese-find-match-bg, rgba(255, 234, 0, 0.5))",
  "var(--chinese-find-match-bg-1, rgba(80, 190, 110, 0.45))",
  "var(--chinese-find-match-bg-2, rgba(90, 160, 255, 0.45))",
  "var(--chinese-find-match-bg-3, rgba(255, 120, 190, 0.45))",
  "var(--chinese-find-match-bg-4, rgba(180, 130, 255, 0.45))",
];

const supportsHighlightAPI =
  typeof CSS !== "undefined" && "highlights" in CSS;

/**
 * Whether highlights depend on viewport geometry (overlay fallback only).
 * When false, scroll/resize listeners are unnecessary.
 */
export const needsViewportTracking = !supportsHighlightAPI;

// ============================================================================
// Module State (latest render inputs)
// ============================================================================

let lastMatches: SearchMatch[] = [];
let lastCurrentIndex = -1;

// ============================================================================
// Container & Settings
// ============================================================================

/**
 * Creates the overlay container element (only used by the fallback path).
 * @returns The created container element.
 */
export function initHighlightContainer(): HTMLDivElement {
  const highlightContainer = document.createElement("div");
  highlightContainer.id = "chinese-find-highlight-container";
  return highlightContainer;
}

/**
 * Appends the highlight container to the document body if it's not already
 * there. With the Highlight API the engine paints directly, so no overlay
 * layer is ever mounted.
 * @param container The highlight container element.
 */
export function mountHighlightContainer(container: HTMLElement): void {
  if (supportsHighlightAPI) return;
  if (document.body && !document.body.contains(container)) {
    document.body.appendChild(container);
  }
}

/**
 * Applies highlight color settings to CSS variables. Both rendering paths
 * read colors from these variables.
 * @param settings The user settings for highlighting.
 */
export function applyHighlightSettings(settings: UserSettings): void {
  const root = document.documentElement;
  settings.matchHighlights.forEach((color, i) => {
    root.style.setProperty(
      i === 0 ? "--chinese-find-match-bg" : `--chinese-find-match-bg-${i}`,
      colorSettingToRgba(color),
    );
  });
  root.style.setProperty(
    "--chinese-find-current-bg",
    colorSettingToRgba(settings.currentHighlight),
  );
}

// ============================================================================
// Highlight API path
// ============================================================================

/**
 * `::highlight()` rules do not pierce shadow boundaries, so every shadow
 * root containing matches gets a copy of the rules via adoptedStyleSheets.
 * Keep in sync with the document-level rules in style.css. The CSS custom
 * properties themselves inherit across shadow boundaries.
 */
const SHADOW_HIGHLIGHT_RULES = [
  ...MATCH_HIGHLIGHT_NAMES.map(
    (name, i) =>
      `::highlight(${name}) { background-color: ${TERM_COLORS[i]}; }`,
  ),
  `::highlight(${CURRENT_HIGHLIGHT_NAME}) { background-color: var(--chinese-find-current-bg, rgba(255, 150, 0, 0.6)); }`,
].join("\n");

let shadowSheet: CSSStyleSheet | null = null;
const styledShadowRoots = new WeakSet<ShadowRoot>();

/** Injects ::highlight styles into the shadow root owning a range, once. */
function ensureShadowHighlightStyles(range: Range): void {
  const root = range.startContainer.getRootNode();
  if (!(root instanceof ShadowRoot) || styledShadowRoots.has(root)) return;
  try {
    if (!shadowSheet) {
      shadowSheet = new CSSStyleSheet();
      shadowSheet.replaceSync(SHADOW_HIGHLIGHT_RULES);
    }
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, shadowSheet];
    styledShadowRoots.add(root);
  } catch {
    // Constructable stylesheets unavailable; shadow matches stay unstyled.
  }
}

/** Removes every extension entry from the highlight registry. */
function clearHighlightRegistry(): void {
  for (const name of MATCH_HIGHLIGHT_NAMES) {
    CSS.highlights.delete(name);
  }
  CSS.highlights.delete(CURRENT_HIGHLIGHT_NAME);
}

/** Registers all matches with the CSS Custom Highlight API. */
function updateHighlightRegistry(): void {
  if (lastMatches.length === 0) {
    clearHighlightRegistry();
    return;
  }

  const buckets = MATCH_HIGHLIGHT_NAMES.map(() => {
    const highlight = new Highlight();
    highlight.priority = 1;
    return highlight;
  });
  const currentHighlight = new Highlight();
  currentHighlight.priority = 2;

  for (let i = 0; i < lastMatches.length; i++) {
    const match = lastMatches[i];
    ensureShadowHighlightStyles(match.range);
    if (i === lastCurrentIndex) {
      currentHighlight.add(match.range);
    } else {
      buckets[match.term % MATCH_HIGHLIGHT_NAMES.length].add(match.range);
    }
  }

  MATCH_HIGHLIGHT_NAMES.forEach((name, i) => {
    if (buckets[i].size > 0) {
      CSS.highlights.set(name, buckets[i]);
    } else {
      CSS.highlights.delete(name);
    }
  });
  if (currentHighlight.size > 0) {
    CSS.highlights.set(CURRENT_HIGHLIGHT_NAME, currentHighlight);
  } else {
    CSS.highlights.delete(CURRENT_HIGHLIGHT_NAME);
  }
}

// ============================================================================
// Overlay fallback path
// ============================================================================

/**
 * Calculates the visible part of a rect by checking ancestors for clipping.
 */
function getClippedRect(rect: DOMRect, containerNode: Node): DOMRect | null {
  let left = rect.left;
  let top = rect.top;
  let right = rect.right;
  let bottom = rect.bottom;

  let el: HTMLElement | null =
    containerNode.nodeType === Node.ELEMENT_NODE
      ? (containerNode as HTMLElement)
      : containerNode.parentElement;

  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    if (
      style.overflow !== "visible" ||
      style.overflowX !== "visible" ||
      style.overflowY !== "visible"
    ) {
      const parentRect = el.getBoundingClientRect();
      const clipLeft = parentRect.left + el.clientLeft;
      const clipTop = parentRect.top + el.clientTop;
      const clipRight = clipLeft + el.clientWidth;
      const clipBottom = clipTop + el.clientHeight;

      left = Math.max(left, clipLeft);
      top = Math.max(top, clipTop);
      right = Math.min(right, clipRight);
      bottom = Math.min(bottom, clipBottom);

      if (left >= right || top >= bottom) {
        return null;
      }
    }
    el = el.parentElement;
  }

  return new DOMRect(left, top, right - left, bottom - top);
}

/**
 * Returns true when every rendered rect of the range is fully visible:
 * inside the viewport and not clipped by scrollable/overflow ancestors.
 * Used to decide whether navigating to a match needs to scroll at all —
 * scrolling already-visible matches would re-center overflow containers
 * (e.g. nav bars) and permanently shift their content.
 */
export function isRangeFullyVisible(range: Range): boolean {
  try {
    let sawRect = false;
    for (const rect of range.getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue;
      sawRect = true;

      const clipped = getClippedRect(rect, range.commonAncestorContainer);
      if (!clipped) return false;
      if (
        clipped.width < rect.width - 1 ||
        clipped.height < rect.height - 1
      ) {
        return false;
      }
      if (
        clipped.top < 0 ||
        clipped.left < 0 ||
        clipped.bottom > window.innerHeight ||
        clipped.right > window.innerWidth
      ) {
        return false;
      }
    }
    return sawRect;
  } catch {
    return false;
  }
}

/**
 * Appends absolutely-positioned divs covering a Range's client rects.
 */
function appendRangeOverlays(
  range: Range,
  className: string,
  container: HTMLElement,
): void {
  try {
    const commonAncestor = range.commonAncestorContainer;
    for (const rect of range.getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue;

      const clippedRect = getClippedRect(rect, commonAncestor);
      if (!clippedRect) continue;

      const div = document.createElement("div");
      div.className = className;
      div.style.cssText = `
        position: absolute;
        top: ${clippedRect.top + window.scrollY}px;
        left: ${clippedRect.left + window.scrollX}px;
        width: ${clippedRect.width}px;
        height: ${clippedRect.height}px;
        z-index: 99998;
        pointer-events: none;
      `;
      container.appendChild(div);
    }
  } catch {
    // Range might have become invalid due to DOM changes
  }
}

/** Full overlay rendering (fallback path). */
function renderOverlays(container: HTMLElement): void {
  container.innerHTML = "";
  lastMatches.forEach((match, i) => {
    const termSlot = match.term % MATCH_HIGHLIGHT_NAMES.length;
    const classes = [
      "chinese-find-highlight",
      termSlot > 0 ? `k${termSlot}` : "",
      i === lastCurrentIndex ? "current" : "",
    ]
      .filter(Boolean)
      .join(" ");
    appendRangeOverlays(match.range, classes, container);
  });
}

// ============================================================================
// Scheduling (single rAF slot, always paints the latest state)
// ============================================================================

let rafScheduled = false;
let pendingContainer: HTMLElement | null = null;

function scheduleRender(container: HTMLElement): void {
  pendingContainer = container;

  if (rafScheduled) return;
  rafScheduled = true;

  requestAnimationFrame(() => {
    rafScheduled = false;
    const target = pendingContainer;
    pendingContainer = null;
    if (!target) return;

    if (supportsHighlightAPI) {
      updateHighlightRegistry();
    } else {
      renderOverlays(target);
    }
  });
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Renders all highlights for the given matches.
 */
export function renderHighlights(
  container: HTMLElement,
  matches: SearchMatch[],
  currentIndex: number,
): void {
  lastMatches = matches;
  lastCurrentIndex = currentIndex;
  scheduleRender(container);
}

/**
 * Repositions overlays after scroll/resize (fallback path only; the engine
 * repaints Highlight API ranges automatically).
 */
export function handleViewportChange(container: HTMLElement): void {
  if (supportsHighlightAPI) return;
  scheduleRender(container);
}

/**
 * Clears all visual highlights.
 * @param container The container element holding the overlays.
 * @param resetState A callback to reset the caller's state (matches and currentIndex).
 */
export function clearAllHighlights(
  container: HTMLElement,
  resetState: () => void,
): void {
  lastMatches = [];
  lastCurrentIndex = -1;
  if (supportsHighlightAPI) {
    clearHighlightRegistry();
  }
  container.innerHTML = "";
  removePulse();
  resetState();
}

// ============================================================================
// Locate pulse
// ============================================================================

let pulseElement: HTMLDivElement | null = null;
let pulseCleanupTimer: number | undefined;

function removePulse(): void {
  clearTimeout(pulseCleanupTimer);
  pulseElement?.remove();
  pulseElement = null;
}

/**
 * Plays a brief shrinking-ring animation converging on the range, guiding
 * the eye to the current match. The transient element is pointer-inert and
 * removes itself when the animation finishes. Skipped when the user prefers
 * reduced motion.
 */
export function pulseAtRange(range: Range): void {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

  let rect: DOMRect;
  try {
    rect = range.getBoundingClientRect();
  } catch {
    return;
  }
  if (rect.width === 0 && rect.height === 0) return;

  removePulse();

  const pad = 6;
  const el = document.createElement("div");
  el.className = "chinese-find-pulse";
  el.style.cssText = `
    position: fixed;
    top: ${rect.top - pad}px;
    left: ${rect.left - pad}px;
    width: ${rect.width + pad * 2}px;
    height: ${rect.height + pad * 2}px;
    z-index: 2147483646;
    pointer-events: none;
  `;
  el.addEventListener("animationend", removePulse);
  // Safety net if the page disables animations.
  pulseCleanupTimer = window.setTimeout(removePulse, 1500);

  (document.body ?? document.documentElement).appendChild(el);
  pulseElement = el;
}
