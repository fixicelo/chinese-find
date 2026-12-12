/**
 * @fileoverview Search-history mock for the first-run guide's feature tour.
 *
 * Like the popup demo and the side panel card, this mounts the shipped popup
 * markup and stylesheet rather than imitating them, then fills in a sample
 * history so the card shows the real chips.
 */

import searchBarCss from "../../shared/ui/search-bar.css?inline";
import recentSearchesCss from "../../shared/ui/recent-searches.css?inline";
import popupCss from "../popup/style.css?inline";
import popupHtml from "../popup/index.html?raw";
import { createRecentSearches } from "../../shared/recent-searches";
import {
  makeDecorative,
  mountEntryUi,
  type MountEntryOptions,
} from "./shadow-entry";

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
@media (max-width: 480px) {
  .search-bar,
  .input-wrapper { min-width: 0; }
}
@media (pointer: coarse) {
  /* The keyboard tip belongs to the desktop popup; this card is about the
     history below it. */
  .popup-hint { display: none; }
}
/* The two mock cards sit side by side, so they have to show the same
   controls: the clear button and the counter only exist once a query is
   typed, and this card's field is empty by design. */
#popup-clear,
#popup-counter { display: none; }
`;

const HISTORY_MOUNT: MountEntryOptions = {
  html: popupHtml,
  css: searchBarCss + recentSearchesCss + popupCss,
  selector: "#app",
  extraStyles: HOST_STYLES,
};

export function mountHistoryMock(host: HTMLElement): void {
  const shadow = mountEntryUi(host, HISTORY_MOUNT);
  if (!shadow) return;

  // The sidebar launcher and the page-conversion buttons belong to the popup
  // in a tab, not to a card about search history.
  shadow.getElementById("popup-sidebar")?.remove();
  shadow.querySelector(".actions-grid")?.remove();

  // The card is narrower than the real desktop popup, so use the same compact
  // layout a phone gets. The class goes inside the shadow root; the shared
  // stylesheet matches it there too.
  const app = shadow.getElementById("app");
  const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
  const applyCompact = (): void => {
    app?.classList.toggle(
      "search-bar-compact",
      coarsePointer && host.clientWidth > 0 && host.clientWidth <= 480,
    );
  };
  applyCompact();
  requestAnimationFrame(applyCompact);

  // The same component the popup runs, fed the sample queries instead of the
  // stored history: the card cannot show a control the real popup lacks.
  const recent = shadow.getElementById("popup-recent");
  if (recent) {
    createRecentSearches({
      host: recent,
      isIdle: () => true,
      onSelect: () => {},
      entries: SAMPLE_QUERIES.map((query) => ({ query, createdAt: 0 })),
    }).render();
  }

  // Same treatment as the side panel card: a picture, not a control.
  makeDecorative(host, shadow);
}
