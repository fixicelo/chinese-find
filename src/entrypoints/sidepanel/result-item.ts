/**
 * One row of the side panel's result list.
 *
 * Kept apart from the panel's wiring so the first-run guide can render the
 * same row — the guide showing a hand-drawn copy of a result is how its
 * sample ended up with an unreadable highlight in dark mode.
 */
import type { SearchResultItem, SnippetHighlight } from "../../types/messaging";

export type ResultItemOptions = {
  item: SearchResultItem;
  isCurrent: boolean;
  /** Omitted by decorative previews, which are not interactive. */
  onSelect?: (index: number) => void;
};

/**
 * The first literal occurrence of `text` in `snippet`.
 *
 * Only for a content script from an older build than the panel: the extension
 * can update while a tab keeps running the code it was loaded with, and those
 * results predate `highlights`. Once that tab is reloaded the search sends the
 * ranges and this is never used.
 */
function literalHighlight(
  snippet: string,
  text: string,
): SnippetHighlight[] {
  if (text.length === 0) return [];
  const at = snippet.toLowerCase().indexOf(text.toLowerCase());
  return at === -1 ? [] : [{ start: at, end: at + text.length }];
}

/**
 * The snippet as displayed, with the search's highlight ranges rebased onto it.
 *
 * The ranges are offsets into the snippet as sent, so trimming the snippet has
 * to shift them by the same amount. Whitespace inside the snippet is left
 * alone: HTML collapses it on screen, and rewriting it would invalidate every
 * offset after the first run.
 */
function displaySnippet(item: SearchResultItem): {
  snippet: string;
  highlights: SnippetHighlight[];
} {
  const raw = item.snippet;
  const trimmed = raw.trim();
  const lead = raw.length - raw.trimStart().length;
  const highlights = (
    item.highlights?.length
      ? item.highlights
      : literalHighlight(raw, item.text)
  )
    .map(({ start, end }) => ({ start: start - lead, end: end - lead }))
    // A run that sat entirely in the trimmed-away edges is not displayed.
    .filter(({ start, end }) => end > 0 && start < trimmed.length);
  return { snippet: trimmed, highlights };
}

/**
 * Appends the snippet to `text`, wrapping the highlighted runs in `<mark>`s.
 *
 * A snippet is a window around one hit, so several runs can match: the search
 * reports each of them and every one is painted. Marking only the hit the row
 * is listed under left the same word's other written forms bare next to it.
 */
function appendSnippet(
  text: HTMLElement,
  snippet: string,
  highlights: readonly SnippetHighlight[],
  color: string,
  ink: string | null,
): void {
  let cursor = 0;

  for (const highlight of highlights) {
    const start = Math.max(highlight.start, cursor);
    const end = Math.min(highlight.end, snippet.length);
    if (end <= start) continue;

    if (start > cursor) text.append(snippet.slice(cursor, start));
    const mark = document.createElement("mark");
    mark.textContent = snippet.slice(start, end);
    mark.style.backgroundColor = color;
    // The highlight is opaque, so the row's own text colour cannot be trusted
    // on top of it.
    if (ink) mark.style.color = ink;
    text.append(mark);
    cursor = end;
  }

  if (cursor < snippet.length) text.append(snippet.slice(cursor));
}

export function createResultItem(options: ResultItemOptions): HTMLLIElement {
  const { item, isCurrent, onSelect } = options;

  const row = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "result-item";
  button.dataset.index = String(item.index);
  if (isCurrent) {
    button.classList.add("current");
    button.setAttribute("aria-current", "true");
  }
  if (onSelect) button.addEventListener("click", () => onSelect(item.index));
  else button.tabIndex = -1;

  const dot = document.createElement("span");
  dot.className = "result-term";
  dot.style.backgroundColor = item.color;

  const text = document.createElement("span");
  const { snippet, highlights } = displaySnippet(item);
  if (snippet.length === 0) {
    text.textContent = "(空白)";
  } else {
    appendSnippet(text, snippet, highlights, item.color, item.ink);
  }

  button.append(dot, text);
  row.append(button);
  return row;
}
