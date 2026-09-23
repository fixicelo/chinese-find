/**
 * One row of the side panel's result list.
 *
 * Kept apart from the panel's wiring so the first-run guide can render the
 * same row — the guide showing a hand-drawn copy of a result is how its
 * sample ended up with an unreadable highlight in dark mode.
 */
import type { SearchResultItem } from "../../types/messaging";

export type ResultItemOptions = {
  item: SearchResultItem;
  isCurrent: boolean;
  /** Omitted by decorative previews, which are not interactive. */
  onSelect?: (index: number) => void;
};

export function createResultItem(options: ResultItemOptions): HTMLLIElement {
  const { item, isCurrent, onSelect } = options;

  const row = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "result-item";
  button.dataset.index = String(item.index);
  if (isCurrent) button.classList.add("current");
  if (onSelect) button.addEventListener("click", () => onSelect(item.index));
  else button.tabIndex = -1;

  const dot = document.createElement("span");
  dot.className = "result-term";
  dot.style.backgroundColor = item.color;

  const text = document.createElement("span");
  const snippet = item.snippet.replace(/\s+/g, " ").trim() || "(空白)";
  const matchIndex =
    item.text.length > 0
      ? snippet.toLowerCase().indexOf(item.text.toLowerCase())
      : -1;

  if (matchIndex >= 0) {
    const mark = document.createElement("mark");
    mark.textContent = snippet.slice(matchIndex, matchIndex + item.text.length);
    mark.style.backgroundColor = item.color;
    // The highlight is opaque, so the row's own text colour cannot be trusted
    // on top of it.
    if (item.ink) mark.style.color = item.ink;
    text.append(
      snippet.slice(0, matchIndex),
      mark,
      snippet.slice(matchIndex + item.text.length),
    );
  } else {
    text.textContent = snippet;
  }

  button.append(dot, text);
  row.append(button);
  return row;
}
