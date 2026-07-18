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

const MATCH_HIGHLIGHT_NAME = "chinese-find-match";
const CURRENT_HIGHLIGHT_NAME = "chinese-find-current";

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

let lastMatches: Range[] = [];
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
  root.style.setProperty(
    "--chinese-find-match-bg",
    colorSettingToRgba(settings.matchHighlight),
  );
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
const SHADOW_HIGHLIGHT_RULES = `
::highlight(${MATCH_HIGHLIGHT_NAME}) {
  background-color: var(--chinese-find-match-bg, rgba(255, 240, 0, 0.4));
}
::highlight(${CURRENT_HIGHLIGHT_NAME}) {
  background-color: var(--chinese-find-current-bg, rgba(255, 150, 0, 0.6));
}
`;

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

/** Registers all matches with the CSS Custom Highlight API. */
function updateHighlightRegistry(): void {
  if (lastMatches.length === 0) {
    CSS.highlights.delete(MATCH_HIGHLIGHT_NAME);
    CSS.highlights.delete(CURRENT_HIGHLIGHT_NAME);
    return;
  }

  const matchHighlight = new Highlight();
  const currentHighlight = new Highlight();
  matchHighlight.priority = 1;
  currentHighlight.priority = 2;

  for (let i = 0; i < lastMatches.length; i++) {
    ensureShadowHighlightStyles(lastMatches[i]);
    if (i === lastCurrentIndex) {
      currentHighlight.add(lastMatches[i]);
    } else {
      matchHighlight.add(lastMatches[i]);
    }
  }

  CSS.highlights.set(MATCH_HIGHLIGHT_NAME, matchHighlight);
  CSS.highlights.set(CURRENT_HIGHLIGHT_NAME, currentHighlight);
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
  lastMatches.forEach((range, i) => {
    appendRangeOverlays(
      range,
      `chinese-find-highlight${i === lastCurrentIndex ? " current" : ""}`,
      container,
    );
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
  matches: Range[],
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
    CSS.highlights.delete(MATCH_HIGHLIGHT_NAME);
    CSS.highlights.delete(CURRENT_HIGHLIGHT_NAME);
  }
  container.innerHTML = "";
  resetState();
}
