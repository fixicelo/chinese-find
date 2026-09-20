/**
 * @fileoverview Static side panel mock for the first-run guide's feature tour.
 *
 * Like step 3's popup, this mounts the shipped side panel markup and
 * stylesheet instead of imitating them, then fills in one sample search so the
 * card shows what the panel really looks like.
 */

import sidebarCss from "../sidepanel/style.css?inline";
import sidebarHtml from "../sidepanel/index.html?raw";
import { mountEntryUi, type MountEntryOptions } from "./shadow-entry";

/** Matches the default first-term highlight colour. */
const TERM_COLOR = "rgba(255, 234, 0, 0.5)";

/** Snippet with the matched text wrapped in <mark>, as the panel renders it. */
const SAMPLE_RESULTS: Array<{ snippet: string; match: string }> = [
  { snippet: "兔子在草原上跑得很快。", match: "兔子" },
  { snippet: "小白兔與兔子的差別。", match: "兔子" },
  { snippet: "兔子洞的入口就在樹下。", match: "兔子" },
  { snippet: "他養了三隻兔子。", match: "兔子" },
  { snippet: "兔子不吃窩邊草。", match: "兔子" },
];

const HOST_STYLES = `
:host {
  display: block;
  height: 206px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
}
.sidebar-shell {
  height: 100%;
}
/* Decorative: the card only has to look like the panel. */
:host { pointer-events: none; }
`;

const SIDEBAR_MOUNT: MountEntryOptions = {
  html: sidebarHtml,
  css: sidebarCss,
  selector: ".sidebar-shell",
  extraStyles: HOST_STYLES,
};

function buildResultItem(
  snippet: string,
  match: string,
  isCurrent: boolean,
): HTMLLIElement {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = isCurrent ? "result-item current" : "result-item";
  button.tabIndex = -1;

  const dot = document.createElement("span");
  dot.className = "result-term";
  dot.style.backgroundColor = TERM_COLOR;

  const text = document.createElement("span");
  const at = snippet.indexOf(match);
  if (at === -1) {
    text.textContent = snippet;
  } else {
    const mark = document.createElement("mark");
    mark.textContent = match;
    mark.style.backgroundColor = TERM_COLOR;
    text.append(snippet.slice(0, at), mark, snippet.slice(at + match.length));
  }

  button.append(dot, text);
  item.append(button);
  return item;
}

export function mountSidebarMock(host: HTMLElement): void {
  const shadow = mountEntryUi(host, SIDEBAR_MOUNT);
  if (!shadow) return;

  const query = shadow.getElementById("sidebar-query") as HTMLInputElement | null;
  if (query) {
    query.value = "兔子";
    query.tabIndex = -1;
  }

  shadow.getElementById("sidebar-clear")?.removeAttribute("hidden");

  const counter = shadow.getElementById("sidebar-counter");
  if (counter) {
    counter.textContent = `1/${SAMPLE_RESULTS.length}`;
    counter.removeAttribute("hidden");
  }

  const status = shadow.getElementById("sidebar-status");
  if (status) status.textContent = `共 ${SAMPLE_RESULTS.length} 個結果`;

  const list = shadow.getElementById("sidebar-list");
  if (list) {
    list.append(
      ...SAMPLE_RESULTS.map((item, index) =>
        buildResultItem(item.snippet, item.match, index === 0),
      ),
    );
  }
}
