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
 *
 * Styling never touches the page's DOM. A single constructable stylesheet
 * (with the user's colors baked into the rules) is lazily adopted into
 * `document.adoptedStyleSheets` when highlights are first painted and
 * removed again on clear. There are no CSS custom properties, no injected
 * <style> elements, and no markup on <html>. Only browsers old enough to
 * lack both the Highlight API and adoptedStyleSheets get a real <style>
 * element as a last resort, and even that is removed on clear.
 */

import {
  colorSettingInk,
  colorSettingToRgba,
  type ColorSetting,
  DEFAULT_SETTINGS,
  type UserSettings,
} from "../../shared/settings-logic";
import { scheduleTask } from "../../shared/task";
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

const supportsHighlightAPI =
  typeof CSS !== "undefined" &&
  "highlights" in CSS &&
  typeof Highlight !== "undefined";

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

// Persistent registry objects for the Highlight API path.
let registryBuckets: Highlight[] | null = null;
let registryCurrent: Highlight | null = null;
let registryMatches: SearchMatch[] | null = null;
let registryCurrentIndex = -1;

// ============================================================================
// Overlay Container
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

// ============================================================================
// Stylesheet
// ============================================================================

const supportsConstructableSheets =
  typeof CSSStyleSheet !== "undefined" && "replaceSync" in CSSStyleSheet.prototype;
const supportsDocumentAdoption =
  typeof document !== "undefined" && Array.isArray(document.adoptedStyleSheets);

let settingsSheet: CSSStyleSheet | null = null;
let fallbackStyleElement: HTMLStyleElement | null = null;
let currentRulesText = buildHighlightRules(DEFAULT_SETTINGS);

/**
 * Builds the full rule text for both rendering paths plus the locate
 * pulse, with the user's colors baked in. No CSS custom properties, so
 * nothing needs to be set on any element for colors to apply.
 */
export function buildHighlightRules(settings: UserSettings): string {
  const termColors = settings.matchHighlights.map(colorSettingToRgba);
  const currentColor = colorSettingToRgba(settings.currentHighlight);
  // An opaque highlight covers the page, so the text color is ours to pick;
  // that is what makes it read like the browser's own find bar.
  const ink = (setting: ColorSetting): string => {
    const color = colorSettingInk(setting);
    return color ? ` color: ${color};` : "";
  };
  const termInks = settings.matchHighlights.map(ink);
  const currentInk = ink(settings.currentHighlight);

  const rules = MATCH_HIGHLIGHT_NAMES.map(
    (name, i) =>
      `::highlight(${name}) { background-color: ${
        termColors[i % termColors.length]
      };${termInks[i % termInks.length]} }`,
  );
  rules.push(
    `::highlight(${CURRENT_HIGHLIGHT_NAME}) { background-color: ${currentColor};${currentInk} }`,
  );

  // Overlay fallback path. `::highlight` repaints the text along with the
  // background; an overlay only paints a rectangle on top of the words, so an
  // opaque colour would hide them. Multiplying with the page keeps dark text
  // dark under a full-strength highlight, which is what a highlighter pen does
  // and the closest the fallback gets to the native look.
  rules.push(
    `.chinese-find-highlight { background: ${termColors[0]}; mix-blend-mode: multiply; pointer-events: none; position: relative; z-index: 9999; }`,
  );
  termColors.slice(1).forEach((color, i) => {
    rules.push(`.chinese-find-highlight.k${i + 1} { background: ${color}; }`);
  });
  rules.push(`.chinese-find-highlight.current { background: ${currentColor}; }`);

  // Locate pulse: a ring that shrinks onto the current match.
  rules.push(
    `.chinese-find-pulse { border: 3px solid ${currentColor}; border-radius: 6px; box-shadow: 0 0 12px ${currentColor}; opacity: 0; animation: chinese-find-pulse 620ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }`,
    `@keyframes chinese-find-pulse { 0% { transform: scale(3.5); opacity: 0; } 25% { opacity: 1; } 80% { opacity: 1; } 100% { transform: scale(1); opacity: 0; } }`,
  );

  return rules.join("\n");
}

/** Creates (once) and returns the constructable stylesheet. */
function getSettingsSheet(): CSSStyleSheet | null {
  if (!supportsConstructableSheets) return null;
  if (settingsSheet) return settingsSheet;
  try {
    settingsSheet = new CSSStyleSheet();
    settingsSheet.replaceSync(currentRulesText);
  } catch {
    settingsSheet = null;
  }
  return settingsSheet;
}

/**
 * Makes the highlight styles active on the page. With constructable
 * stylesheets the document adopts the shared sheet (no DOM nodes involved);
 * otherwise a real <style> element is used, created only on demand.
 */
function adoptSettingsSheet(): void {
  const sheet = getSettingsSheet();
  if (sheet && supportsDocumentAdoption) {
    if (!document.adoptedStyleSheets.includes(sheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    return;
  }
  // Either there is no constructable sheet, or the document cannot adopt one.
  // Both need a real <style> element, or the highlights would go unstyled.
  if (!fallbackStyleElement) {
    fallbackStyleElement = document.createElement("style");
    fallbackStyleElement.id = "chinese-find-styles";
    (document.head ?? document.documentElement).appendChild(
      fallbackStyleElement,
    );
  }
  fallbackStyleElement.textContent = currentRulesText;
}

/** Removes all extension styles from the page (document and DOM). */
function removeSettingsSheet(): void {
  if (
    settingsSheet &&
    supportsDocumentAdoption &&
    document.adoptedStyleSheets.includes(settingsSheet)
  ) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (sheet) => sheet !== settingsSheet,
    );
  }
  fallbackStyleElement?.remove();
  fallbackStyleElement = null;
}

/**
 * Applies highlight color settings by regenerating the rules with the new
 * colors baked in. The sheet is inert until adopted (see
 * {@link adoptSettingsSheet}), so this can run at any time without leaving
 * a footprint.
 * @param settings The user settings for highlighting.
 */
export function applyHighlightSettings(settings: UserSettings): void {
  currentRulesText = buildHighlightRules(settings);
  settingsSheet?.replaceSync(currentRulesText);
  if (fallbackStyleElement) fallbackStyleElement.textContent = currentRulesText;
}

// ============================================================================
// Highlight API path
// ============================================================================

/**
 * `::highlight()` rules do not pierce shadow boundaries, so every shadow
 * root containing matches gets the shared settings sheet via
 * adoptedStyleSheets. The sheet already carries the current user colors;
 * applyHighlightSettings keeps it in sync.
 */

const styledShadowRoots = new WeakSet<ShadowRoot>();

/** Adopts the shared settings sheet into the shadow root owning a range, once. */
function ensureShadowHighlightStyles(range: Range): void {
  const root = range.startContainer.getRootNode();
  if (!(root instanceof ShadowRoot) || styledShadowRoots.has(root)) return;
  const sheet = getSettingsSheet();
  if (!sheet) return;
  try {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    styledShadowRoots.add(root);
  } catch {
    // Constructable stylesheets unavailable; shadow matches stay unstyled.
  }
}

function resetRegistryState(): void {
  registryBuckets = null;
  registryCurrent = null;
  registryMatches = null;
  registryCurrentIndex = -1;
}

/** Removes every extension entry from the highlight registry. */
function clearHighlightRegistry(): void {
  for (const name of MATCH_HIGHLIGHT_NAMES) {
    CSS.highlights.delete(name);
  }
  CSS.highlights.delete(CURRENT_HIGHLIGHT_NAME);
  resetRegistryState();
}

function setRegistryEntry(name: string, highlight: Highlight): void {
  if (highlight.size > 0) {
    CSS.highlights.set(name, highlight);
  } else {
    CSS.highlights.delete(name);
  }
}

function syncHighlightRegistry(): void {
  if (registryBuckets === null || registryCurrent === null) return;
  registryBuckets.forEach((bucket, i) => {
    const name = MATCH_HIGHLIGHT_NAMES[i];
    if (name !== undefined) setRegistryEntry(name, bucket);
  });
  setRegistryEntry(CURRENT_HIGHLIGHT_NAME, registryCurrent);
}

function rebuildHighlightRegistry(): void {
  const buckets = MATCH_HIGHLIGHT_NAMES.map(() => {
    const highlight = new Highlight();
    highlight.priority = 1;
    return highlight;
  });
  const current = new Highlight();
  current.priority = 2;

  for (let i = 0; i < lastMatches.length; i++) {
    const match = lastMatches[i];
    if (match === undefined) continue;
    ensureShadowHighlightStyles(match.range);
    if (i === lastCurrentIndex) {
      current.add(match.range);
    } else {
      buckets[match.term % MATCH_HIGHLIGHT_NAMES.length]?.add(match.range);
    }
  }

  registryBuckets = buckets;
  registryCurrent = current;
  registryMatches = lastMatches;
  registryCurrentIndex = lastCurrentIndex;
  syncHighlightRegistry();
}

function updateHighlightRegistryIncrementally(
  previousIndex: number,
  nextIndex: number,
): void {
  if (registryBuckets === null || registryCurrent === null) return;

  const previous =
    previousIndex >= 0 && previousIndex < lastMatches.length
      ? lastMatches[previousIndex]
      : undefined;
  const next =
    nextIndex >= 0 && nextIndex < lastMatches.length
      ? lastMatches[nextIndex]
      : undefined;

  if (previous) {
    registryCurrent.delete(previous.range);
    registryBuckets[
      previous.term % MATCH_HIGHLIGHT_NAMES.length
    ]?.add(previous.range);
  }

  if (next) {
    registryBuckets[next.term % MATCH_HIGHLIGHT_NAMES.length]?.delete(
      next.range,
    );
    registryCurrent.add(next.range);
  }

  registryCurrentIndex = nextIndex;
  syncHighlightRegistry();
}

/** Registers or updates matches with the CSS Custom Highlight API. */
function updateHighlightRegistry(): void {
  if (lastMatches.length === 0) {
    clearHighlightRegistry();
    return;
  }

  if (registryMatches !== lastMatches) {
    rebuildHighlightRegistry();
    return;
  }

  if (registryCurrentIndex === lastCurrentIndex) {
    syncHighlightRegistry();
    return;
  }

  updateHighlightRegistryIncrementally(
    registryCurrentIndex,
    lastCurrentIndex,
  );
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

  const paint = (): void => {
    rafScheduled = false;
    const target = pendingContainer;
    pendingContainer = null;
    if (!target) return;

    if (supportsHighlightAPI) {
      updateHighlightRegistry();
    } else {
      renderOverlays(target);
    }
  };

  // A hidden tab (the extension panel is open on Android) does not run
  // animation frames. Paint on a task instead so the highlights exist before
  // the page is shown again, rather than only after the user navigates back.
  // A timer here would be clamped to about a second in a background tab.
  if (document.hidden) scheduleTask(paint);
  else requestAnimationFrame(paint);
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
  adoptSettingsSheet();
  scheduleRender(container);
}

/**
 * Repositions overlays after scroll/resize (fallback path only; the engine
 * repaints Highlight API ranges automatically).
 */
export function handleViewportChange(container: HTMLElement): void {
  if (supportsHighlightAPI) return;
  adoptSettingsSheet();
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
  removeSettingsSheet();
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
  // A frame range's rect is in the frame's coordinate space; a fixed-position
  // ring in the top document would land somewhere else entirely.
  if ((range.startContainer.ownerDocument ?? document) !== document) return;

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
