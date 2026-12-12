/**
 * @fileoverview The "recent searches" block, shared by the popup and the side
 * panel.
 *
 * Both surfaces used to build this block themselves, and the copies drifted:
 * the popup grew a 清除 control that empties the list in one go, and the side
 * panel did not, leaving it able to delete entries only one at a time. The
 * block is rendered here, once, so the two surfaces cannot disagree about
 * what it contains again.
 */

import {
  clearSearchHistory,
  getSearchHistory,
  removeSearchHistory,
  type SearchHistoryEntry,
} from "./search-history";

export type RecentSearchesOptions = {
  /** Element the block is rendered into. */
  host: HTMLElement;
  /** False while the surface has something better to show, e.g. typed text. */
  isIdle: () => boolean;
  /** Called when one of the chips is chosen. */
  onSelect: (query: string) => void;
  /** Reads the entries. Defaults to the stored history. */
  read?: () => Promise<SearchHistoryEntry[]>;
  /** Painted before the first read resolves; the guide's mock uses this. */
  entries?: SearchHistoryEntry[];
};

export type RecentSearchesController = {
  /** Repaints from the entries already loaded. */
  render: () => void;
  /** Reloads the entries, then repaints. */
  refresh: () => Promise<void>;
};

export function createRecentSearches(
  options: RecentSearchesOptions,
): RecentSearchesController {
  let entries = options.entries ?? [];
  const read = options.read ?? getSearchHistory;

  const remove = async (query: string): Promise<void> => {
    entries = await removeSearchHistory(query);
    render();
  };

  const clear = async (): Promise<void> => {
    await clearSearchHistory();
    entries = [];
    render();
  };

  const buildChip = (entry: SearchHistoryEntry): HTMLElement => {
    const chip = document.createElement("span");
    chip.className = "recent-item";

    const queryButton = document.createElement("button");
    queryButton.type = "button";
    queryButton.className = "recent-query";
    queryButton.textContent = entry.query;
    queryButton.title = entry.query;
    queryButton.addEventListener("click", () => {
      options.onSelect(entry.query);
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "recent-remove";
    removeButton.textContent = "×";
    removeButton.title = "刪除";
    removeButton.setAttribute("aria-label", `刪除 ${entry.query}`);
    removeButton.addEventListener("click", () => {
      void remove(entry.query);
    });

    chip.append(queryButton, removeButton);
    return chip;
  };

  function render(): void {
    const show = entries.length > 0 && options.isIdle();
    options.host.replaceChildren();
    options.host.hidden = show === false;
    if (show === false) return;

    const section = document.createElement("section");
    section.className = "recent-searches";

    const header = document.createElement("div");
    header.className = "recent-header";

    const title = document.createElement("span");
    title.textContent = "最近搜尋";

    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "recent-clear";
    clearButton.textContent = "清除";
    clearButton.setAttribute("aria-label", "清除搜尋紀錄");
    clearButton.addEventListener("click", () => {
      void clear();
    });

    header.append(title, clearButton);

    const list = document.createElement("div");
    list.className = "recent-list";
    list.append(...entries.map(buildChip));

    section.append(header, list);
    options.host.append(section);
  }

  const refresh = async (): Promise<void> => {
    entries = await read();
    render();
  };

  return { render, refresh };
}
