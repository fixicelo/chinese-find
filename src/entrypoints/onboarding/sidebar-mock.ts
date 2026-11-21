/**
 * @fileoverview Static side panel mock for the first-run guide's feature tour.
 *
 * Like step 3's popup, this mounts the shipped side panel markup and
 * stylesheet instead of imitating them, and builds its rows with the panel's
 * own row builder, so the card cannot show something the panel would not.
 */

import { colorSettingInk, colorSettingToRgba, DEFAULT_SETTINGS } from "../../shared/settings-logic";
import type {
  SearchResultItem,
  SnippetHighlight,
} from "../../types/messaging";
import sidebarCss from "../sidepanel/style.css?inline";
import sidebarHtml from "../sidepanel/index.html?raw";
import { createResultItem } from "../sidepanel/result-item";
import searchBarCss from "../../shared/ui/search-bar.css?inline";
import {
  makeDecorative,
  mountEntryUi,
  type MountEntryOptions,
} from "./shadow-entry";

const SAMPLE_QUERY = "線";

/** The palette the extension ships with, so the rows look like real ones. */
const TERM = DEFAULT_SETTINGS.matchHighlights[0] ?? { hex: "#ffff00", alpha: 1 };
const TERM_COLOR = colorSettingToRgba(TERM);
const TERM_INK = colorSettingInk(TERM);

/**
 * One search, shown as the three written forms of the same word: the query is
 * 線, and the list also holds 綫 and 线.
 *
 * `matches` is what the search reports for each row: every run of the snippet
 * that answers the query. The third row is a sentence about all three forms, so
 * all three are highlighted — marking only the 线 it is listed under would leave
 * the two it is talking about bare.
 */
const SAMPLE_SNIPPETS: Array<{
  snippet: string;
  text: string;
  matches: string[];
}> = [
  { snippet: "沿著海岸線往北走，就會看到那座燈塔。", text: "線", matches: ["線"] },
  { snippet: "這條綫畫得特別直。", text: "綫", matches: ["綫"] },
  {
    snippet: "同一個字有「線」、「綫」與「线」三種寫法。",
    text: "线",
    matches: ["線", "綫", "线"],
  },
];

/** Every occurrence of `matches` in the snippet, as offsets into it. */
function snippetHighlights(
  snippet: string,
  matches: readonly string[],
): SnippetHighlight[] {
  const ranges: SnippetHighlight[] = [];
  for (const needle of matches) {
    let at = snippet.indexOf(needle);
    while (at !== -1) {
      ranges.push({ start: at, end: at + needle.length });
      at = snippet.indexOf(needle, at + needle.length);
    }
  }
  return ranges.sort((a, b) => a.start - b.start);
}

const SAMPLE_RESULTS: SearchResultItem[] = SAMPLE_SNIPPETS.map(
  ({ snippet, text, matches }, index) => ({
    index,
    snippet,
    text,
    term: 0,
    highlights: snippetHighlights(snippet, matches),
    color: TERM_COLOR,
    ink: TERM_INK,
  }),
);

const HOST_STYLES = `
:host {
  display: block;
  width: 100%;
  color: var(--text);
  /* The card's own inset panel is the surface; the panel brings no frame of
     its own, exactly like the popup mock beside it. */
  background: transparent;
}
.sidebar-shell {
  height: auto;
  min-height: 0;
}
/* Matching the popup mock beside it: the clear button and the counter are
   state-dependent, so neither card shows them. The count is stated below
   the field instead. */
#sidebar-clear,
#sidebar-counter { display: none; }
`;

const SIDEBAR_MOUNT: MountEntryOptions = {
  html: sidebarHtml,
  css: searchBarCss + sidebarCss,
  selector: ".sidebar-shell",
  extraStyles: HOST_STYLES,
};

export function mountSidebarMock(host: HTMLElement): void {
  const shadow = mountEntryUi(host, SIDEBAR_MOUNT);
  if (!shadow) return;

  const query = shadow.getElementById("sidebar-query") as HTMLInputElement | null;
  if (query) query.value = SAMPLE_QUERY;

  shadow.getElementById("sidebar-clear")?.removeAttribute("hidden");

  const status = shadow.getElementById("sidebar-status");
  if (status) status.textContent = `共 ${SAMPLE_RESULTS.length} 個結果`;

  const list = shadow.getElementById("sidebar-list");
  if (list) {
    list.append(
      ...SAMPLE_RESULTS.map((item) =>
        createResultItem({ item, isCurrent: item.index === 0 }),
      ),
    );
  }

  makeDecorative(host, shadow);
}
