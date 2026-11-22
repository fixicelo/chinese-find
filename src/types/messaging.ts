export enum Menu {
  ConvertPage,
  SearchSelection,
}

export type MenuId =
  | "convert-page-to-traditional"
  | "convert-page-to-simplified"
  | "search-selection";

export enum Target {
  Traditional = "traditional",
  Simplified = "simplified",
}

/**
 * A run of a result's snippet that the search matched, as UTF-16 offsets into
 * {@link SearchResultItem.snippet}.
 *
 * A snippet is a window around one hit, so it can hold the same word in other
 * written forms — 線, 綫 and 线 all answer the query 線. Preview UIs paint every
 * one of them, the way the page highlights them: marking only the hit this row
 * is about leaves the other forms bare, which reads as if the search had missed
 * them.
 */
export type SnippetHighlight = {
  start: number;
  end: number;
};

/**
 * One search result, as the content script sends it to preview UIs like the
 * side panel. The colour travels with the result because the content script
 * owns the palette.
 */
export type SearchResultItem = {
  index: number;
  snippet: string;
  text: string;
  term: number;
  /** Matched runs inside {@link snippet}, in document order. */
  highlights: SnippetHighlight[];
  /** Background for this result's mark. */
  color: string;
  /**
   * Text colour to paint on that background, or null to keep the surface's
   * own. An opaque highlight needs one: the side panel's rows turn light in
   * dark mode, and light text on opaque yellow is invisible.
   */
  ink: string | null;
};

export type SearchResultsPayload = {
  keyword: string;
  count: number;
  index: number;
  items: SearchResultItem[];
  truncated: boolean;
  /** True when a safety cap stopped the search before the page end. */
  capped: boolean;
  /** True when the query had more terms than the search limit. */
  termLimitHit: boolean;
  /** Number of iframe/frame elements in the searched document. */
  frameCount: number;
};
