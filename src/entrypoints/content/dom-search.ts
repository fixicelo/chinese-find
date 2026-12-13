/**
 * @fileoverview A pure service module for performing DOM searches.
 *
 * Strategy: text nodes are grouped into "block runs" — consecutive text
 * nodes separated only by inline elements (`<b>`, `<span>`, ...). Each run's
 * text is concatenated so matches can span inline element boundaries
 * (e.g. searching 繁體 finds `<b>繁</b>體`), like the browser's native find.
 *
 * For variant-aware search, both the keyword and the block text are folded
 * to a canonical search form (lowercase + build-time generated variant map)
 * while a source map tracks every searchable code unit back to its offset in the
 * original block text, which is then mapped to (node, offset) pairs to build
 * accurate DOM Ranges. Length-changing case folds (e.g. İ → i̇) are therefore
 * safe.
 *
 * Pages sometimes render the same text twice: a sticky header or a pinned
 * table header repeats a title that also sits in the page flow. Both copies
 * are laid out, so a paint check alone counts one visible occurrence as two,
 * and the count then changes with the scroll position as the copy slides in
 * and out of view. Such copies are folded together (see
 * {@link dedupeDuplicateCopies}).
 *
 * The search is cooperative: it yields to the event loop on a time budget,
 * supports cancellation, and stops at MAX_MATCHES.
 */

import {
  ensureSearchMap,
  searchNormalization,
} from "../../shared/converter-logic";
import type { SnippetHighlight } from "../../types/messaging";
import { yieldToEventLoop } from "../../shared/task";
import { getShadowRootOf } from "./shadow-dom";

/**
 * Engine-level search options. Only the variant-aware default is currently
 * exposed in the popup UI; the flags below are kept for the tested engine
 * capabilities they enable.
 */
export type SearchOptions = {
  matchCase: boolean;
  exactMatch: boolean;
  /**
   * Skip the painted-geometry check. Android can report zero-sized range
   * rects while the page is occluded, even when CSS says the text is visible.
   * CSS hiding is still honoured.
   */
  ignorePaintedGeometry?: boolean;
};

/** Hard cap on collected visible matches to bound memory and layout work. */
export const MAX_MATCHES = 5000;

/** Candidate ranges examined per block while looking for visible matches. */
const MAX_CANDIDATE_HITS_PER_BLOCK = MAX_MATCHES * 4;

/** Total candidates examined before giving up on pathological hidden pages. */
const MAX_TOTAL_CANDIDATE_HITS = MAX_MATCHES * 20;

/** Maximum number of simultaneously highlighted terms. */
export const MAX_TERMS = 5;

/**
 * Why a search may not cover the whole page. Filled by {@link performSearch}
 * so the UI can say "showing the first N" instead of pretending the count is
 * exhaustive.
 */
export type SearchStats = {
  /** True when a safety cap stopped the walk before the page was exhausted. */
  capped: boolean;
  /** Number of terms actually searched. */
  terms: number;
  /** Number of distinct, non-empty terms the caller supplied. */
  requestedTerms: number;
  /** Text candidates found, before the painted-visibility filter. */
  candidateHits: number;
};

/**
 * A single match: the DOM Range plus the index of the search term that
 * produced it (drives per-term highlight colors).
 */
export type SearchMatch = {
  range: Range;
  term: number;
  /** Nearby original text used by preview UIs such as the side panel. */
  snippet: string;
  /**
   * Every match of the same term inside {@link snippet}, as offsets into it.
   * The row this snippet belongs to is only one of them; preview UIs paint all
   * of them so a snippet shows the written forms the search found.
   */
  highlights: SnippetHighlight[];
};

/** How long the search may hog the main thread before yielding. */
const YIELD_BUDGET_MS = 12;

const HIGHLIGHT_CONTAINER_ID = "chinese-find-highlight-container";

/** Subtrees that should never be searched. */
const SKIPPED_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "TEXTAREA",
]);

/**
 * Elements that do not interrupt an inline text run. Anything else (block
 * containers, <br>, replaced elements like <img>, ...) ends the current run,
 * mirroring native find-in-page behaviour.
 */
const INLINE_TAGS = new Set([
  "A",
  "ABBR",
  "B",
  "BDI",
  "BDO",
  "BIG",
  "CITE",
  "CODE",
  "DATA",
  "DEL",
  "DFN",
  "EM",
  "FONT",
  "I",
  "INS",
  "KBD",
  "MARK",
  "NOBR",
  "Q",
  "RUBY",
  "S",
  "SAMP",
  "SMALL",
  "SPAN",
  "STRONG",
  "SUB",
  "SUP",
  "TIME",
  "TT",
  "U",
  "VAR",
]);

// ============================================================================
// Block collection
// ============================================================================

type Segment = {
  node: Text;
  /** Offset of this node's text within the concatenated block text. */
  start: number;
};

type Block = {
  text: string;
  segments: Segment[];
};

function isInlineElement(el: Element): boolean {
  return INLINE_TAGS.has(el.tagName);
}

/**
 * Returns true if a block boundary lies between the previous and current
 * text node because the walk *exited* a non-inline ancestor of `prev`.
 * (Boundaries introduced by elements *visited* between the two nodes are
 * detected by the walker loop itself.)
 */
function exitsBlockAncestor(prev: Text, curr: Text): boolean {
  let el = prev.parentElement;
  while (el && !el.contains(curr)) {
    if (!isInlineElement(el)) return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * Walks the DOM (including shadow roots) and groups text nodes into block
 * runs. Entering or leaving a shadow tree always starts a new block, so
 * Ranges never span tree scopes.
 */
type CollectorState = {
  blocks: Block[];
  text: string;
  segments: Segment[];
  pendingBreak: boolean;
  prevText: Text | null;
  onShadowRoot: ((root: ShadowRoot) => void) | undefined;
  /** Documents whose frames were already walked, to break reference cycles. */
  visitedDocuments: WeakSet<Document>;
};

/** Returns the document of a same-origin iframe/frame, or null. */
function frameDocumentOf(el: Element): Document | null {
  if (el.tagName !== "IFRAME" && el.tagName !== "FRAME") return null;
  try {
    const doc = (el as HTMLIFrameElement).contentDocument;
    if (!doc || !doc.body) return null;
    return doc;
  } catch {
    return null;
  }
}

function flushBlock(state: CollectorState): void {
  if (state.text.length > 0) {
    state.blocks.push({ text: state.text, segments: state.segments });
  }
  state.text = "";
  state.segments = [];
}

async function walkRoot(
  root: Node,
  state: CollectorState,
  isCancelled: () => boolean,
): Promise<boolean> {
  const ownerDocument = root.ownerDocument ?? document;
  const walker = ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          if (SKIPPED_TAGS.has(el.tagName) || el.id === HIGHLIGHT_CONTAINER_ID) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
        return (node as Text).data.length > 0
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    },
  );

  let node = walker.nextNode();
  let lastYield = performance.now();
  let processed = 0;

  while (node) {
    if (isCancelled()) return false;

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (isInlineElement(el) === false) {
        state.pendingBreak = true;
      }
      const shadow = getShadowRootOf(el);
      if (shadow) {
        state.onShadowRoot?.(shadow);
        state.pendingBreak = true;
        const completed = await walkRoot(shadow, state, isCancelled);
        if (completed === false) return false;
        state.pendingBreak = true;
      }

      // Same-origin frames are part of the visible page: walk their bodies
      // in document order. Cross-origin frames expose no contentDocument.
      const frameDocument = frameDocumentOf(el);
      if (frameDocument && !state.visitedDocuments.has(frameDocument)) {
        state.visitedDocuments.add(frameDocument);
        state.pendingBreak = true;
        const completed = await walkRoot(frameDocument.body, state, isCancelled);
        if (completed === false) return false;
        state.pendingBreak = true;
      }
    } else {
      const textNode = node as Text;
      if (
        state.pendingBreak ||
        (state.prevText && exitsBlockAncestor(state.prevText, textNode))
      ) {
        flushBlock(state);
      }
      state.segments.push({ node: textNode, start: state.text.length });
      state.text += textNode.data;
      state.prevText = textNode;
      state.pendingBreak = false;
    }

    node = walker.nextNode();
    processed++;
    if (
      (processed & 255) === 0 &&
      performance.now() - lastYield > yieldBudget()
    ) {
      await yieldToEventLoop();
      lastYield = performance.now();
    }
  }

  return true;
}

async function collectBlocks(
  root: HTMLElement,
  onShadowRoot: ((shadowRoot: ShadowRoot) => void) | undefined,
  isCancelled: () => boolean,
): Promise<Block[] | null> {
  const state: CollectorState = {
    blocks: [],
    text: "",
    segments: [],
    pendingBreak: false,
    prevText: null,
    onShadowRoot,
    visitedDocuments: new WeakSet<Document>([
      root.ownerDocument ?? document,
    ]),
  };
  const completed = await walkRoot(root, state, isCancelled);
  if (completed === false) return null;
  flushBlock(state);
  return state.blocks;
}

// ============================================================================
// Text folding (case + variant normalization) with source mapping
// ============================================================================

/**
 * Normalizes a character through the conservative build-time search map.
 * This is symmetric for cycles such as 悖 ↔ 誖 and covers common Traditional
 * variants that are only present in the Traditional conversion table.
 */
function normalizeChar(char: string): string {
  return searchNormalization.map?.get(char) ?? char;
}

type Searchable = {
  text: string;
  /**
   * For each code unit of `text`, the offset (in code units) of the source
   * character in the original string. `null` means the transform was the
   * identity, i.e. searchable offsets equal original offsets.
   */
  map: number[] | null;
};

/**
 * Maps full-width ASCII (Ａ-Ｚ, ０-９, punctuation) and the ideographic space
 * to their half-width forms, so a page typeset with full-width Latin still
 * answers a half-width query and vice versa.
 */
function normalizeWidth(char: string): string {
  const code = char.charCodeAt(0);
  if (code === 0x3000) return " ";
  if (code >= 0xff01 && code <= 0xff5e) {
    return String.fromCharCode(code - 0xfee0);
  }
  return char;
}

/** Whitespace a browser's own find collapses, minus the already-canonical. */
const ASCII_WHITESPACE = /^[\t\n\v\f\r ]$/;
/** Text that folding would change even without case/variant normalization. */
const FOLDABLE_WHITESPACE = /[\t\n\v\f\r]| {2,}/;

/**
 * Builds the searchable form of a string, tracking a source map so matches
 * can be located in the original text even when folding changes lengths.
 *
 * Runs of whitespace fold to one space, like a browser's own find: a page
 * that wraps `hello world` over a line break still answers the phrase
 * "hello world". The map makes the folded offsets translate back.
 */
function buildSearchable(
  original: string,
  options: { matchCase: boolean; normalize: boolean },
): Searchable {
  if (
    options.matchCase &&
    !options.normalize &&
    !FOLDABLE_WHITESPACE.test(original)
  ) {
    return { text: original, map: null };
  }

  let text = "";
  const map: number[] = [];
  let offset = 0;
  let inWhitespaceRun = false;

  for (const char of original) {
    let chunk = char;
    if (options.normalize) {
      chunk = normalizeWidth(chunk);
    }
    if (options.matchCase === false) {
      chunk = chunk.toLowerCase();
    }
    if (options.normalize) {
      chunk = normalizeChar(chunk);
    }
    for (const folded of chunk) {
      if (ASCII_WHITESPACE.test(folded)) {
        if (inWhitespaceRun) continue;
        inWhitespaceRun = true;
        map.push(offset);
        text += " ";
        continue;
      }
      inWhitespaceRun = false;
      map.push(offset);
      text += folded;
    }
    offset += char.length;
  }

  return { text, map };
}

/**
 * Memoized fold results keyed by mode + source text. Typing re-searches an
 * unchanged DOM on every keystroke; with this cache each keystroke only pays
 * for `indexOf`, not for re-folding the whole page. Entries are pure
 * functions of their key, so no invalidation is needed; LRU bounds memory.
 */
const MAX_FOLD_CACHE_ENTRIES = 1000;
/** Very large blocks are folded on the fly instead of cached. */
const MAX_FOLD_CACHE_TEXT_LENGTH = 20000;
/** Total key text allowed in the cache, bounding worst-case memory. */
const MAX_FOLD_CACHE_TOTAL_TEXT_LENGTH = 2_000_000;
const foldCache = new Map<string, Searchable>();
let foldCacheTextLength = 0;

function getSearchable(
  original: string,
  options: { matchCase: boolean; normalize: boolean },
): Searchable {
  const cacheable =
    original.length <= MAX_FOLD_CACHE_TEXT_LENGTH &&
    // Results produced without tables must not be cached under a
    // "normalized" key (see normalizeChar).
    (!options.normalize || searchNormalization.map !== null);
  if (!cacheable) return buildSearchable(original, options);

  const key = `${options.matchCase ? "c" : "-"}${options.normalize ? "n" : "-"}:${original}`;
  const hit = foldCache.get(key);
  if (hit !== undefined) {
    // Refresh LRU position.
    foldCache.delete(key);
    foldCache.set(key, hit);
    return hit;
  }

  const result = buildSearchable(original, options);
  foldCache.set(key, result);
  foldCacheTextLength += key.length;

  while (
    foldCache.size > MAX_FOLD_CACHE_ENTRIES ||
    foldCacheTextLength > MAX_FOLD_CACHE_TOTAL_TEXT_LENGTH
  ) {
    const oldest = foldCache.keys().next().value;
    if (oldest === undefined) break;
    foldCache.delete(oldest);
    foldCacheTextLength -= oldest.length;
  }

  return result;
}

/**
 * Maps an exclusive match end index in searchable space back to an exclusive
 * end offset in the original text. If the match ends mid-chunk, the range is
 * extended to the end of that source character.
 */
function toOriginalEnd(
  map: number[] | null,
  end: number,
  originalLength: number,
): number {
  if (map === null) return end;
  if (end >= map.length) return originalLength;

  const lastChunkStart = map[end - 1];
  const next = map[end];
  if (lastChunkStart === undefined || next === undefined) return originalLength;
  if (next > lastChunkStart) return next;

  let j = end;
  while (j < map.length && map[j] === lastChunkStart) j++;
  return map[j] ?? originalLength;
}

// ============================================================================
// Range construction
// ============================================================================

/** Binary search for the segment containing the given block offset. */
function findSegment(segments: Segment[], offset: number): Segment {
  const first = segments[0];
  if (first === undefined) throw new Error("findSegment needs a segment");

  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const segment = segments[mid];
    if (segment !== undefined && segment.start <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return segments[lo] ?? first;
}

/**
 * Creates a Range for [start, end) in block-text coordinates. Returns null if
 * the underlying nodes changed while the search was yielding.
 */
function createBlockRange(
  block: Block,
  start: number,
  end: number,
): Range | null {
  if (end <= start) return null;
  try {
    const startSeg = findSegment(block.segments, start);
    const endSeg = findSegment(block.segments, end - 1);
    const ownerDocument = startSeg.node.ownerDocument ?? document;
    const range = ownerDocument.createRange();
    range.setStart(startSeg.node, start - startSeg.start);
    range.setEnd(endSeg.node, end - endSeg.start);
    return range;
  } catch {
    return null;
  }
}

function parentElementOf(el: Element): HTMLElement | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? (root.host as HTMLElement) : null;
}

function isFullyClipped(style: CSSStyleDeclaration): boolean {
  const clip = style.clip;
  if (clip && clip !== "auto") {
    const numbers = clip.match(/-?\d*\.?\d+/g);
    if (numbers && numbers.length >= 4) {
      const [top, right, bottom, left] = numbers.map(Number);
      if (top === undefined || right === undefined) return false;
      if (bottom === undefined || left === undefined) return false;
      if (bottom <= top || right <= left) return true;
    }
  }

  const clipPath = style.clipPath;
  if (clipPath && clipPath !== "none") {
    if (clipPath === "inset(50%)" || clipPath === "inset(50% 50%)") {
      return true;
    }
    if (clipPath.startsWith("circle(0")) return true;
  }

  return false;
}

/**
 * Computed styles seen during the current search pass.
 *
 * Visibility is checked per candidate match, and a page with thousands of
 * matches shares the same ancestors over and over. Resetting the cache at the
 * start of every search keeps it from serving styles the page has changed.
 */
let styleCache = new WeakMap<Element, CSSStyleDeclaration>();

function computedStyleOf(view: Window, el: Element): CSSStyleDeclaration {
  const cached = styleCache.get(el);
  if (cached !== undefined) return cached;
  const style = view.getComputedStyle(el);
  styleCache.set(el, style);
  return style;
}

function isCssHidden(container: Node): boolean {
  const ownerDocument = container.ownerDocument ?? document;
  const view = ownerDocument.defaultView ?? window;
  let el: Element | null =
    container.nodeType === Node.ELEMENT_NODE
      ? (container as Element)
      : container.parentElement;
  let nearest = true;
  while (el && el !== ownerDocument.documentElement) {
    const style = computedStyleOf(view, el);
    if (
      style.display === "none" ||
      parseFloat(style.opacity) === 0 ||
      style.contentVisibility === "hidden" ||
      isFullyClipped(style)
    ) {
      return true;
    }
    if (
      nearest &&
      (style.visibility === "hidden" || style.visibility === "collapse")
    ) {
      return true;
    }
    nearest = false;
    el = parentElementOf(el);
  }
  return false;
}

function getPaintedClippedRect(
  rect: DOMRect,
  containerNode: Node,
): DOMRect | null {
  let left = rect.left;
  let top = rect.top;
  let right = rect.right;
  let bottom = rect.bottom;

  const ownerDocument = containerNode.ownerDocument ?? document;
  const view = ownerDocument.defaultView ?? window;
  let el: HTMLElement | null =
    containerNode.nodeType === Node.ELEMENT_NODE
      ? (containerNode as HTMLElement)
      : containerNode.parentElement;

  while (el && el !== ownerDocument.body && el !== ownerDocument.documentElement) {
    const style = computedStyleOf(view, el);
    const clips =
      (style.overflow && style.overflow !== "visible") ||
      (style.overflowX && style.overflowX !== "visible") ||
      (style.overflowY && style.overflowY !== "visible");
    if (clips) {
      const parentRect = el.getBoundingClientRect();
      const clipLeft = parentRect.left + el.clientLeft;
      const clipTop = parentRect.top + el.clientTop;
      const clipRight = clipLeft + el.clientWidth;
      const clipBottom = clipTop + el.clientHeight;

      left = Math.max(left, clipLeft);
      top = Math.max(top, clipTop);
      right = Math.min(right, clipRight);
      bottom = Math.min(bottom, clipBottom);
      if (left >= right || top >= bottom) return null;
    }
    el = parentElementOf(el);
  }

  return new DOMRect(left, top, right - left, bottom - top);
}

/**
 * Returns true when the document itself is hidden because one of its host
 * frames (and that frame's ancestors) is display:none / clipped away.
 */
function isInsideHiddenFrame(doc: Document): boolean {
  let current = doc;
  for (let depth = 0; depth < 20; depth++) {
    const frame = current.defaultView?.frameElement;
    if (!frame) return false;
    if (isCssHidden(frame)) return true;
    current = frame.ownerDocument;
    if (current === document) return false;
  }
  return false;
}

function isRangePainted(
  range: Range,
  ignoreGeometry = false,
): boolean {
  try {
    const container = range.commonAncestorContainer;
    if (isCssHidden(container)) return false;
    if (container.ownerDocument !== document && isInsideHiddenFrame(container.ownerDocument ?? document)) {
      return false;
    }

    if (ignoreGeometry) return true;

    // A backgrounded or occluded document has no reliable painted geometry.
    // Firefox Android reports zero-sized (not missing) range rects while the
    // extension popup covers the page, which made every match look unpainted;
    // the CSS checks above are still trustworthy, so do not drop the text.
    if (
      document.hidden ||
      window.innerWidth === 0 ||
      window.innerHeight === 0
    ) {
      return true;
    }

    let sawRect = false;
    for (const rect of range.getClientRects()) {
      sawRect = true;
      if (rect.width <= 1 && rect.height <= 1) continue;

      const clipped = getPaintedClippedRect(rect, container);
      if (clipped && clipped.width > 1 && clipped.height > 1) {
        return true;
      }
    }

    // Off-screen content (for example content-visibility: auto) can report no
    // boxes until it is scrolled into view. Treat it as searchable unless CSS
    // visibility checks above proved it hidden.
    return sawRect === false;
  } catch {
    return false;
  }
}

// ============================================================================
// Duplicate copies (sticky headers, pinned table headers, docked bars)
// ============================================================================

/**
 * A duplicate copy is only recognised when the whole block is short enough to
 * be a title, a label or a cell. A paragraph-sized block is never treated as a
 * copy of another block: two long identical paragraphs are separate content.
 */
const MAX_COPY_BLOCK_LENGTH = 512;

/**
 * Returns true when the node is rendered inside a fixed or sticky subtree.
 * Such subtrees stay on screen while the page scrolls and are the usual place
 * for a second copy of text that also lives in the page flow.
 */
function isViewportAnchored(node: Node): boolean {
  const ownerDocument = node.ownerDocument ?? document;
  const view = ownerDocument.defaultView ?? window;
  let el: Element | null =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;
  while (el && el !== ownerDocument.documentElement) {
    const position = computedStyleOf(view, el).position;
    if (position === "fixed" || position === "sticky") return true;
    el = parentElementOf(el);
  }
  return false;
}

/**
 * A painted match plus the context needed to decide whether it is a copy of
 * another painted match.
 */
type PendingMatch = {
  match: SearchMatch;
  /** Document-order index of the block, used to keep the earlier copy. */
  blockIndex: number;
  /** Folded block text; identical for a copy and its original. Null when the
   * block is too long to be a copy. */
  copyKey: string | null;
  /** True when the match is rendered inside a fixed or sticky subtree. */
  anchored: boolean;
};

/** True when some part of the rendered range lies inside the frame viewport. */
function isRangeInViewport(range: Range): boolean {
  const ownerDocument = range.startContainer.ownerDocument ?? document;
  const view = ownerDocument.defaultView ?? window;
  let rect: DOMRect;
  try {
    rect = range.getBoundingClientRect();
  } catch {
    return false;
  }
  if (rect.width === 0 && rect.height === 0) return false;
  return (
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < view.innerHeight &&
    rect.left < view.innerWidth
  );
}

/**
 * Folds fixed/sticky copies of the same text into the occurrence they repeat.
 *
 * A sticky header usually repeats a heading that is still part of the page:
 * at any scroll position the user sees that text once, so it should count
 * once. Copies are paired one-to-one with in-flow occurrences of the same
 * folded block text, and the pair keeps the copy the user can currently see —
 * usually the sticky one, because the original has scrolled away. Falling back
 * to the earlier copy keeps the choice stable for duplicates that are both on
 * screen. Text that only appears once, or several genuinely separate
 * occurrences, is left untouched.
 */
function dedupeDuplicateCopies(pending: PendingMatch[]): SearchMatch[] {
  // Most pages have no fixed/sticky copy at all; skip the grouping entirely.
  if (!pending.some((entry) => entry.anchored)) {
    return pending.map((entry) => entry.match);
  }

  const groups = new Map<string, PendingMatch[]>();
  for (const entry of pending) {
    if (entry.copyKey === null) continue;
    const key = `${entry.match.term}\u0000${entry.copyKey}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [entry]);
    else group.push(entry);
  }

  let dropped: Set<PendingMatch> | null = null;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const anchored: PendingMatch[] = [];
    const inFlow: PendingMatch[] = [];
    for (const entry of group) {
      (entry.anchored ? anchored : inFlow).push(entry);
    }
    if (anchored.length === 0 || inFlow.length === 0) continue;

    const pairs = Math.min(anchored.length, inFlow.length);
    for (let i = 0; i < pairs; i += 1) {
      const copy = anchored[i];
      const original = inFlow[i];
      if (copy === undefined || original === undefined) continue;
      // Two occurrences inside one block are separate matches, not a copy.
      if (copy.blockIndex === original.blockIndex) continue;

      const copyVisible = isRangeInViewport(copy.match.range);
      const originalVisible = isRangeInViewport(original.match.range);
      const keepCopy =
        copyVisible === originalVisible
          ? copy.blockIndex <= original.blockIndex
          : copyVisible;
      (dropped ??= new Set()).add(keepCopy ? original : copy);
    }
  }

  if (dropped === null) return pending.map((entry) => entry.match);
  return pending
    .filter((entry) => !dropped.has(entry))
    .map((entry) => entry.match);
}

// ============================================================================
// Per-block search strategies
// ============================================================================

/** A match located in block-text coordinates, before Range creation. */
type BlockHit = { start: number; end: number; term: number };

function searchBlockWithKeywords(
  block: Block,
  keywords: string[],
  options: { matchCase: boolean; normalize: boolean },
  hits: BlockHit[],
  maxHits: number,
): void {
  const { text, map } = getSearchable(block.text, options);

  for (let term = 0; term < keywords.length; term++) {
    const keyword = keywords[term];
    if (keyword === undefined || text.length < keyword.length) continue;

    let index = text.indexOf(keyword);
    while (index !== -1 && hits.length < maxHits) {
      const start = map === null ? index : map[index];
      const end = toOriginalEnd(map, index + keyword.length, block.text.length);
      if (start !== undefined && end > start) hits.push({ start, end, term });
      index = text.indexOf(keyword, index + keyword.length);
    }
  }
}

/**
 * The hits of one term that fall inside a snippet window, rewritten as offsets
 * into that snippet.
 *
 * The lists in `byTerm` are in document order, so a binary search skips every
 * hit that ends before the window instead of walking a long block from the
 * beginning for each of its matches.
 */
function snippetHighlightsFor(
  byTerm: Map<number, BlockHit[]>,
  term: number,
  start: number,
  end: number,
): SnippetHighlight[] {
  const highlights: SnippetHighlight[] = [];
  const list = byTerm.get(term);
  if (list === undefined) return highlights;

  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const hit = list[mid];
    if (hit !== undefined && hit.end <= start) low = mid + 1;
    else high = mid;
  }

  for (let i = low; i < list.length; i += 1) {
    const hit = list[i];
    if (hit === undefined || hit.start >= end) break;
    // A hit that straddles the window edge is not part of the snippet.
    if (hit.end <= end) {
      highlights.push({ start: hit.start - start, end: hit.end - start });
    }
  }
  return highlights;
}

// ============================================================================
// Public API
// ============================================================================

/**
 * A hidden page has nothing to keep responsive, and background tabs clamp
 * timers anyway, so a hidden search can take longer slices between yields.
 */
function yieldBudget(): number {
  return document.hidden ? 100 : YIELD_BUDGET_MS;
}

/**
 * Performs a search on the page content for one or more terms.
 *
 * @param keywords The search terms. Each term is matched independently and
 *   tagged with its index for per-term coloring; results are returned in
 *   document order. In regex mode only the first entry is used.
 * @param options The search options.
 * @param isCancelled Cooperative cancellation probe; checked whenever the
 *   search yields. A cancelled search returns early with partial results
 *   (the caller is expected to discard them).
 * @param onShadowRoot Invoked for every shadow root the walk descends into,
 *   letting the caller observe it for mutations.
 * @returns A promise resolving to the visible matches, capped at
 *   {@link MAX_MATCHES}.
 */
export async function performSearch(
  keywords: string[],
  options: SearchOptions,
  isCancelled: () => boolean = () => false,
  onShadowRoot?: (root: ShadowRoot) => void,
  stats?: SearchStats,
): Promise<SearchMatch[]> {
  const allTerms = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))];
  const terms = allTerms.slice(0, MAX_TERMS);
  if (stats) {
    stats.terms = terms.length;
    stats.requestedTerms = allTerms.length;
  }
  if (terms.length === 0 || !document.body) return [];

  styleCache = new WeakMap();

  const normalize = !options.exactMatch;
  if (normalize) {
    await ensureSearchMap();
    if (isCancelled()) return [];
  }

  const searchableKeywords = terms
    .map(
      (term) =>
        buildSearchable(term, { matchCase: options.matchCase, normalize })
          .text,
    )
    .filter(Boolean);
  if (searchableKeywords.length === 0) return [];

  const blocks = await collectBlocks(document.body, onShadowRoot, isCancelled);
  if (blocks === null) return [];
  const pending: PendingMatch[] = [];
  let candidateHitCount = 0;
  let capped = false;
  let lastYield = performance.now();

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    if (block === undefined) continue;

    if (candidateHitCount >= MAX_TOTAL_CANDIDATE_HITS) {
      capped = true;
      break;
    }

    if (performance.now() - lastYield > yieldBudget()) {
      await yieldToEventLoop();
      if (isCancelled()) return dedupeDuplicateCopies(pending);
      lastYield = performance.now();
    }

    const hits: BlockHit[] = [];
    searchBlockWithKeywords(
      block,
      searchableKeywords,
      { matchCase: options.matchCase, normalize },
      hits,
      MAX_CANDIDATE_HITS_PER_BLOCK,
    );

    // Document order within the block, regardless of which term matched.
    hits.sort((a, b) => a.start - b.start || a.end - b.end || a.term - b.term);

    const hitsByTerm = new Map<number, BlockHit[]>();
    for (const hit of hits) {
      const list = hitsByTerm.get(hit.term);
      if (list === undefined) hitsByTerm.set(hit.term, [hit]);
      else list.push(hit);
    }

    // Both are computed lazily: a block only needs them once it has a painted
    // match, and most blocks have none.
    let copyKey: string | null = null;
    let copyKeyComputed = false;
    let anchored: boolean | null = null;

    for (const hit of hits) {
      if (candidateHitCount >= MAX_TOTAL_CANDIDATE_HITS) {
        capped = true;
        break;
      }
      candidateHitCount++;

      const range = createBlockRange(block, hit.start, hit.end);
      if (range && isRangePainted(range, options.ignorePaintedGeometry)) {
        // The cap only truncates when another painted match follows it. The
        // last match of a page can land exactly on the limit, and calling that
        // "capped" told the UI results were missing when none were.
        if (pending.length >= MAX_MATCHES) {
          capped = true;
          break;
        }

        if (!copyKeyComputed) {
          copyKeyComputed = true;
          if (block.text.length <= MAX_COPY_BLOCK_LENGTH) {
            copyKey = getSearchable(block.text, {
              matchCase: options.matchCase,
              normalize,
            }).text;
          }
        }
        anchored ??= isViewportAnchored(
          block.segments[0]?.node ?? range.startContainer,
        );

        const snippetStart = Math.max(0, hit.start - 24);
        const snippetEnd = Math.min(block.text.length, hit.end + 24);
        pending.push({
          match: {
            range,
            term: hit.term,
            snippet: block.text.slice(snippetStart, snippetEnd),
            highlights: snippetHighlightsFor(
              hitsByTerm,
              hit.term,
              snippetStart,
              snippetEnd,
            ),
          },
          blockIndex,
          copyKey,
          anchored,
        });
      }
    }

    if (capped) break;
  }

  if (stats) {
    stats.capped = capped;
    stats.candidateHits = candidateHitCount;
  }
  return dedupeDuplicateCopies(pending);
}
