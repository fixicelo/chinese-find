/**
 * @fileoverview A pure service module for performing DOM searches.
 *
 * Strategy: text nodes are grouped into "block runs" — consecutive text
 * nodes separated only by inline elements (`<b>`, `<span>`, ...). Each run's
 * text is concatenated so matches can span inline element boundaries
 * (e.g. searching 繁體 finds `<b>繁</b>體`), like the browser's native find.
 *
 * For variant-aware search, both the keyword and the block text are folded
 * to a canonical form (lowercase + Simplified Chinese fixed point) while a
 * source map tracks every searchable code unit back to its offset in the
 * original block text, which is then mapped to (node, offset) pairs to build
 * accurate DOM Ranges. Length-changing case folds (e.g. İ → i̇) are therefore
 * safe.
 *
 * The search is cooperative: it yields to the event loop on a time budget,
 * supports cancellation, and stops at MAX_MATCHES.
 */

import { converters, ensureConverter } from "../../shared/converter-logic";
import { getShadowRootOf } from "./shadow-dom";

/**
 * Engine-level search options. Only the variant-aware default is currently
 * exposed in the popup UI; the flags below are kept for the tested engine
 * capabilities they enable.
 */
export type SearchOptions = {
  matchCase: boolean;
  useRegex: boolean;
  exactMatch: boolean;
};

/** Hard cap on collected matches to bound memory and layout work. */
export const MAX_MATCHES = 5000;

/** Maximum number of simultaneously highlighted terms. */
export const MAX_TERMS = 5;

/**
 * A single match: the DOM Range plus the index of the search term that
 * produced it (drives per-term highlight colors).
 */
export type SearchMatch = {
  range: Range;
  term: number;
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
};

function flushBlock(state: CollectorState): void {
  if (state.text.length > 0) {
    state.blocks.push({ text: state.text, segments: state.segments });
  }
  state.text = "";
  state.segments = [];
}

function walkRoot(root: Node, state: CollectorState): void {
  const walker = document.createTreeWalker(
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
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (!isInlineElement(el)) {
        state.pendingBreak = true;
      }
      const shadow = getShadowRootOf(el);
      if (shadow) {
        state.onShadowRoot?.(shadow);
        state.pendingBreak = true;
        walkRoot(shadow, state);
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
  }
}

function collectBlocks(
  root: HTMLElement,
  onShadowRoot?: (shadowRoot: ShadowRoot) => void,
): Block[] {
  const state: CollectorState = {
    blocks: [],
    text: "",
    segments: [],
    pendingBreak: false,
    prevText: null,
    onShadowRoot,
  };
  walkRoot(root, state);
  flushBlock(state);
  return state.blocks;
}

// ============================================================================
// Text folding (case + variant normalization) with source mapping
// ============================================================================

/** Fixed-point normalization cache: folded char -> canonical form. */
const charNormCache = new Map<string, string>();

/**
 * Normalizes a character to its Simplified Chinese fixed point. The converter
 * data has non-idempotent chains (e.g. 機→机→几), so the conversion is
 * repeated until stable.
 */
function normalizeChar(char: string): string {
  const cached = charNormCache.get(char);
  if (cached !== undefined) return cached;

  // Without tables, fall back to identity but do NOT cache it, so a later
  // successful table load isn't shadowed by stale identity entries.
  if (!converters.s) return char;

  let result = char;
  for (let i = 0; i < 3; i++) {
    const next = converters.s.convert(result);
    if (next === result) break;
    result = next;
  }
  charNormCache.set(char, result);
  return result;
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
 * Builds the searchable form of a string, tracking a source map so matches
 * can be located in the original text even when folding changes lengths.
 */
function buildSearchable(
  original: string,
  options: { matchCase: boolean; normalize: boolean },
): Searchable {
  if (options.matchCase && !options.normalize) {
    return { text: original, map: null };
  }

  let text = "";
  const map: number[] = [];
  let offset = 0;

  for (const char of original) {
    let chunk = options.matchCase ? char : char.toLowerCase();
    if (options.normalize) {
      chunk = normalizeChar(chunk);
    }
    for (let i = 0; i < chunk.length; i++) {
      map.push(offset);
    }
    text += chunk;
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
const foldCache = new Map<string, Searchable>();

function getSearchable(
  original: string,
  options: { matchCase: boolean; normalize: boolean },
): Searchable {
  const cacheable =
    original.length <= MAX_FOLD_CACHE_TEXT_LENGTH &&
    // Results produced without tables must not be cached under a
    // "normalized" key (see normalizeChar).
    (!options.normalize || converters.s !== null);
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
  if (foldCache.size > MAX_FOLD_CACHE_ENTRIES) {
    const oldest = foldCache.keys().next().value;
    if (oldest !== undefined) foldCache.delete(oldest);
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
  if (map[end] > lastChunkStart) return map[end];

  let j = end;
  while (j < map.length && map[j] === lastChunkStart) j++;
  return j < map.length ? map[j] : originalLength;
}

// ============================================================================
// Range construction
// ============================================================================

/** Binary search for the segment containing the given block offset. */
function findSegment(segments: Segment[], offset: number): Segment {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segments[mid].start <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return segments[lo];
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
    const range = document.createRange();
    range.setStart(startSeg.node, start - startSeg.start);
    range.setEnd(endSeg.node, end - endSeg.start);
    return range;
  } catch {
    return null;
  }
}

// ============================================================================
// Per-block search strategies
// ============================================================================

/** A match located in block-text coordinates, before Range creation. */
type BlockHit = { start: number; end: number; term: number };

function searchBlockWithRegex(
  block: Block,
  regex: RegExp,
  hits: BlockHit[],
): void {
  regex.lastIndex = 0;
  let match = regex.exec(block.text);
  while (match !== null && hits.length < MAX_MATCHES) {
    if (!match[0]) {
      regex.lastIndex++;
    } else {
      hits.push({
        start: match.index,
        end: match.index + match[0].length,
        term: 0,
      });
    }
    match = regex.exec(block.text);
  }
}

function searchBlockWithKeywords(
  block: Block,
  keywords: string[],
  options: { matchCase: boolean; normalize: boolean },
  hits: BlockHit[],
): void {
  const { text, map } = getSearchable(block.text, options);

  for (let term = 0; term < keywords.length; term++) {
    const keyword = keywords[term];
    if (text.length < keyword.length) continue;

    let index = text.indexOf(keyword);
    while (index !== -1 && hits.length < MAX_MATCHES) {
      const start = map === null ? index : map[index];
      const end = toOriginalEnd(map, index + keyword.length, block.text.length);
      if (end > start) hits.push({ start, end, term });
      index = text.indexOf(keyword, index + keyword.length);
    }
  }
}

// ============================================================================
// Public API
// ============================================================================

const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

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
): Promise<SearchMatch[]> {
  const terms = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))]
    .slice(0, MAX_TERMS);
  if (terms.length === 0 || !document.body) return [];

  const normalize = !options.useRegex && !options.exactMatch;
  if (normalize) {
    await ensureConverter("s");
    if (isCancelled()) return [];
  }

  let regex: RegExp | null = null;
  let searchableKeywords: string[] = [];
  if (options.useRegex) {
    try {
      regex = new RegExp(terms[0], options.matchCase ? "g" : "gi");
    } catch (e) {
      console.error("[ChineseFind] Invalid Regex:", e);
      return [];
    }
  } else {
    searchableKeywords = terms
      .map(
        (term) =>
          buildSearchable(term, { matchCase: options.matchCase, normalize })
            .text,
      )
      .filter(Boolean);
    if (searchableKeywords.length === 0) return [];
  }

  const blocks = collectBlocks(document.body, onShadowRoot);
  const matches: SearchMatch[] = [];
  let lastYield = performance.now();

  for (const block of blocks) {
    if (matches.length >= MAX_MATCHES) break;

    if (performance.now() - lastYield > YIELD_BUDGET_MS) {
      await yieldToEventLoop();
      if (isCancelled()) return matches;
      lastYield = performance.now();
    }

    const hits: BlockHit[] = [];
    if (regex) {
      searchBlockWithRegex(block, regex, hits);
    } else {
      searchBlockWithKeywords(
        block,
        searchableKeywords,
        { matchCase: options.matchCase, normalize },
        hits,
      );
    }

    // Document order within the block, regardless of which term matched.
    hits.sort((a, b) => a.start - b.start || a.end - b.end || a.term - b.term);

    for (const hit of hits) {
      if (matches.length >= MAX_MATCHES) break;
      const range = createBlockRange(block, hit.start, hit.end);
      if (range) matches.push({ range, term: hit.term });
    }
  }

  // Drop matches that are not visible (display:none, empty layout, ...).
  // Pure layout reads, so this triggers at most one reflow.
  return matches.filter((match) => match.range.getClientRects().length > 0);
}
