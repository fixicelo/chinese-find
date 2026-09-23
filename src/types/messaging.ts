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
 * One search result, as the content script sends it to preview UIs like the
 * side panel. The colour travels with the result because the content script
 * owns the palette.
 */
export type SearchResultItem = {
  index: number;
  snippet: string;
  text: string;
  term: number;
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
};
