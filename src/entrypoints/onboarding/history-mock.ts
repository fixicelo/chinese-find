/**
 * @fileoverview Search-history mock for the first-run guide's feature tour.
 *
 * Like the popup demo and the side panel card, this mounts the shipped popup
 * markup and stylesheet rather than imitating them, then fills in a sample
 * history so the card shows the real chips.
 */

import searchBarCss from "../../shared/ui/search-bar.css?inline";
import popupCss from "../popup/style.css?inline";
import popupHtml from "../popup/index.html?raw";
import { mountEntryUi, type MountEntryOptions } from "./shadow-entry";

/**
 * Recent queries, newest first, as the popup would keep them. Every one of
 * them contains a character whose other written forms the search also finds,
 * which is the point the card is making.
 */
const SAMPLE_QUERIES = ["圖書館", "頭髮", "裏面", "異體字", "飛機"];

const HOST_STYLES = `
:host {
  display: block;
  width: 100%;
  max-width: 100%;
  /* Sit inside the card's inset panel rather than on a surface of its own. */
  background: transparent;
}
.popup-shell {
  padding: 0;
}
#popup-query { padding-right: 132px; }
@media (max-width: 480px) {
  .search-bar,
  .input-wrapper,
  #popup-query { min-width: 0; }
}
/* The two mock cards sit side by side, so they have to show the same
   controls: the clear button and the counter only exist once a query is
   typed, and this card's field is empty by design. */
#popup-clear,
#popup-counter { display: none; }
`;

const HISTORY_MOUNT: MountEntryOptions = {
  html: popupHtml,
  css: searchBarCss + popupCss,
  selector: "#app",
  extraStyles: HOST_STYLES,
};

/** Mirrors the chip the popup builds in `renderRecentSearches`. */
function buildChip(query: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "recent-item";

  const queryButton = document.createElement("button");
  queryButton.type = "button";
  queryButton.className = "recent-query";
  queryButton.textContent = query;
  queryButton.title = query;

  const removeButton = document.createElement("button");
  removeButton.type = "button";
  removeButton.className = "recent-remove";
  removeButton.textContent = "×";
  removeButton.title = "刪除";
  removeButton.setAttribute("aria-label", `刪除 ${query}`);

  chip.append(queryButton, removeButton);
  return chip;
}

export function mountHistoryMock(host: HTMLElement): void {
  const shadow = mountEntryUi(host, HISTORY_MOUNT);
  if (!shadow) return;

  // The sidebar launcher and the page-conversion buttons belong to the popup
  // in a tab, not to a card about search history.
  shadow.getElementById("popup-sidebar")?.remove();
  shadow.querySelector(".actions-grid")?.remove();

  const query = shadow.getElementById("popup-query") as HTMLInputElement | null;
  if (query) query.tabIndex = -1;

  const recent = shadow.getElementById("popup-recent");
  recent?.removeAttribute("hidden");

  const list = shadow.getElementById("popup-recent-list");
  list?.append(...SAMPLE_QUERIES.map(buildChip));
}
