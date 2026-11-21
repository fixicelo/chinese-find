/**
 * @fileoverview Interactive popup demo for the first-run guide.
 *
 * Step 3 mounts the *real* popup — its markup and stylesheet are imported
 * straight from the popup entrypoint and rendered into a shadow root — and
 * makes it genuinely work: typing runs the extension's own variant matching
 * over the demo page, coloured with the user's saved settings. Nothing here
 * imitates the UI; the only thing this module supplies is the page to search.
 */

import {
  converters,
  ensureConverter,
  ensureSearchMap,
  searchNormalization,
  type ConverterKey,
} from "../../shared/converter-logic";
import { createSearchInputController } from "../../shared/search-input";
import {
  colorSettingInk,
  colorSettingToRgba,
  DEFAULT_SETTINGS,
  getSettings,
  subscribeToSettings,
  type UserSettings,
} from "../../shared/settings-logic";
import searchBarCss from "../../shared/ui/search-bar.css?inline";
import popupCss from "../popup/style.css?inline";
import popupHtml from "../popup/index.html?raw";
import { mountEntryUi, type MountEntryOptions } from "./shadow-entry";

const EMPTY_HINT = "空格分隔多詞 · Enter 搜尋 · F3 下一個";
const RESULT_HINT = "Enter 下一個 · Shift+Enter 上一個 · Esc 清除";
const NO_RESULT_HINT = "找不到結果 · 可嘗試其他關鍵字";

/** Delay between each match fading in during the scripted introduction. */
const STAGGER_MS = 90;

const HOST_STYLES = `
:host {
  display: block;
  max-width: 100%;
  border-radius: 12px;
}
@media (max-width: 620px) {
  :host { width: 100%; }
  /* Let the search field shrink instead of forcing the page to scroll. */
  .search-bar,
  .input-wrapper,
  #popup-query { min-width: 0; }
  #popup-query { padding-right: 160px; }
}
`;

/** One searchable run of text in the demo page. */
interface Block {
  el: HTMLElement;
  text: string;
}

/** A match inside {@link Block.text}, in original (unfolded) offsets. */
interface Hit {
  block: number;
  start: number;
  end: number;
  term: number;
  index: number;
}

interface Folded {
  text: string;
  /** Source offset for every code unit of `text`, plus the end sentinel. */
  offsets: number[] | null;
}

export interface PopupDemo {
  /** Runs the scripted introduction once, unless the reader has taken over. */
  play: (delay?: number) => void;
  /** Runs a search on demand, e.g. from a "try this" button. */
  run: (query: string) => void;
  destroy: () => void;
}

/**
 * Folds text into its canonical search form, keeping a map back to the
 * original offsets so a match can be highlighted in the untouched string.
 */
function foldText(
  source: string,
  map: Map<string, string> | null,
  ignoreCase: boolean,
): Folded {
  if (map === null) {
    return { text: ignoreCase ? source.toLowerCase() : source, offsets: null };
  }

  let text = "";
  const offsets: number[] = [];
  let index = 0;

  for (const char of source) {
    const mapped = map.get(char) ?? char;
    const folded = ignoreCase ? mapped.toLowerCase() : mapped;
    for (let unit = 0; unit < folded.length; unit += 1) offsets.push(index);
    text += folded;
    index += char.length;
  }
  offsets.push(source.length);

  return { text, offsets };
}

const POPUP_MOUNT: MountEntryOptions = {
  html: popupHtml,
  css: searchBarCss + popupCss,
  selector: "#app",
  extraStyles: HOST_STYLES,
};

/**
 * The mocked page's text blocks, in reading order.
 *
 * The whole page is searched, not just the demo article: its first paragraph is
 * the guide's instruction, which sits inside the window as page copy, and the
 * real search finds buttons' labels too. Anything less would leave a 線 in the
 * page unhighlighted while the one beside it lights up.
 */
const PAGE_BLOCK_SELECTOR = "h3, p, button";

export function mountPopupDemo(
  host: HTMLElement,
  page: HTMLElement,
): PopupDemo | null {
  const shadow = mountEntryUi(host, POPUP_MOUNT);
  if (shadow) {
    // The side panel only means something on a real page; the guide is not one.
    shadow.getElementById("popup-sidebar")?.remove();
    // Page conversion has no page to convert here, so drop those two buttons
    // rather than ship controls that cannot do anything.
    shadow.querySelector(".actions-grid")?.remove();
  }

  if (!shadow) return null;

  const query = shadow.getElementById("popup-query") as HTMLInputElement | null;
  const clear = shadow.getElementById("popup-clear");
  const counter = shadow.getElementById("popup-counter");
  const hint = shadow.querySelector<HTMLElement>(".popup-hint");
  if (!query || !clear || !counter) return null;

  // The mocked page is what this popup searches.
  const blocks: Block[] = Array.from(
    page.querySelectorAll<HTMLElement>(PAGE_BLOCK_SELECTOR),
  ).map((el) => ({ el, text: el.textContent ?? "" }));
  if (blocks.length === 0) return null;

  let settings: UserSettings | null = null;
  let settingsRequest: Promise<UserSettings> | null = null;
  let hits: Hit[] = [];
  let marks: HTMLElement[] = [];
  let current = -1;
  let activeQuery = "";
  let takenOver = false;

  const ensureSettings = (): Promise<UserSettings> => {
    settingsRequest ??= getSettings().then((value) => {
      settings = value;
      return value;
    });
    return settingsRequest;
  };

  const defaultColor = (term: number): string => {
    const palette = DEFAULT_SETTINGS.matchHighlights;
    const color = palette[term % Math.max(palette.length, 1)];
    return color === undefined ? "#ffff00" : colorSettingToRgba(color);
  };

  const colorOf = (hit: Hit): string => {
    if (settings === null) return defaultColor(hit.term);
    const palette = settings.matchHighlights;
    if (hit.index === current) return colorSettingToRgba(settings.currentHighlight);
    const color = palette[hit.term % Math.max(palette.length, 1)];
    return color === undefined ? defaultColor(hit.term) : colorSettingToRgba(color);
  };

  const paint = (): void => {
    marks.forEach((mark) => {
      const hit = hits[Number(mark.dataset.index)];
      if (!hit) return;
      mark.style.backgroundColor = colorOf(hit);
      // Opaque highlights also own the text color, as the browser's do.
      const setting =
        settings === null
          ? null
          : hit.index === current
            ? settings.currentHighlight
            : (settings.matchHighlights[
                hit.term % Math.max(settings.matchHighlights.length, 1)
              ] ?? null);
      mark.style.color = setting ? (colorSettingInk(setting) ?? "") : "";
    });
  };

  const render = (): void => {
    const byBlock = new Map<number, Hit[]>();
    for (const hit of hits) {
      const list = byBlock.get(hit.block);
      if (list) list.push(hit);
      else byBlock.set(hit.block, [hit]);
    }

    blocks.forEach((block, blockIndex) => {
      const blockHits = byBlock.get(blockIndex) ?? [];
      if (blockHits.length === 0) {
        block.el.textContent = block.text;
        return;
      }

      const fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const hit of blockHits) {
        if (hit.start > cursor) {
          fragment.append(block.text.slice(cursor, hit.start));
        }
        const mark = document.createElement("mark");
        mark.className = "hit";
        mark.dataset.index = String(hit.index);
        mark.textContent = block.text.slice(hit.start, hit.end);
        fragment.append(mark);
        cursor = hit.end;
      }
      if (cursor < block.text.length) {
        fragment.append(block.text.slice(cursor));
      }
      block.el.replaceChildren(fragment);
    });

    marks = Array.from(page.querySelectorAll<HTMLElement>("mark.hit"));
  };

  const updateStatus = (): void => {
    if (activeQuery.length === 0) {
      counter.setAttribute("hidden", "");
      if (hint) hint.textContent = EMPTY_HINT;
      return;
    }

    counter.textContent = hits.length > 0 ? `${current + 1}/${hits.length}` : "找不到";
    counter.removeAttribute("hidden");
    if (hint) hint.textContent = hits.length > 0 ? RESULT_HINT : NO_RESULT_HINT;
  };

  const findHits = async (rawQuery: string): Promise<void> => {
    await ensureSettings();
    if (settings?.matchVariants !== false) await ensureSearchMap();

    const map =
      settings?.matchVariants === false ? null : searchNormalization.map;
    const ignoreCase = settings?.matchCase !== true;
    const terms = (
      settings?.multiTerm === false ? [rawQuery.trim()] : rawQuery.trim().split(/\s+/)
    ).filter(Boolean);

    hits = [];
    let index = 0;

    blocks.forEach((block, blockIndex) => {
      const folded = foldText(block.text, map, ignoreCase);
      const found: Hit[] = [];

      terms.forEach((term, termIndex) => {
        const needle = foldText(term, map, ignoreCase).text;
        if (needle.length === 0) return;

        let at = folded.text.indexOf(needle);
        while (at !== -1) {
          const start = folded.offsets ? folded.offsets[at] : at;
          const end = folded.offsets
            ? folded.offsets[at + needle.length]
            : at + needle.length;
          if (start !== undefined && end !== undefined && end > start) {
            found.push({ block: blockIndex, start, end, term: termIndex, index: 0 });
          }
          at = folded.text.indexOf(needle, at + needle.length);
        }
      });

      // Reading order; a longer match wins when two terms overlap.
      found.sort((a, b) => a.start - b.start || b.end - a.end);
      let consumed = -1;
      for (const hit of found) {
        if (hit.start < consumed) continue;
        hit.index = index;
        index += 1;
        hits.push(hit);
        consumed = hit.end;
      }
    });

    current = hits.length > 0 ? 0 : -1;
  };

  const search = async (
    rawQuery: string,
    options: { stagger?: boolean } = {},
  ): Promise<void> => {
    activeQuery = rawQuery.trim();
    await findHits(activeQuery);
    render();

    if (options.stagger === true && marks.length > 0) {
      // Start transparent, then let the transition fade each match in.
      marks.forEach((mark, i) => {
        mark.style.transitionDelay = `${i * STAGGER_MS}ms`;
      });
      const settle = marks.length * STAGGER_MS + 400;
      window.requestAnimationFrame(() => {
        paint();
        window.setTimeout(() => {
          marks.forEach((mark) => {
            mark.style.transitionDelay = "";
          });
        }, settle);
      });
    } else {
      paint();
    }

    updateStatus();
  };

  const move = (step: number): void => {
    if (hits.length === 0) return;
    current = (current + step + hits.length) % hits.length;
    paint();
    updateStatus();
  };

  const clearSearch = (): void => {
    activeQuery = "";
    hits = [];
    current = -1;
    render();
    updateStatus();
  };

  const controller = createSearchInputController({
    input: query,
    clearButton: clear,
    getActiveQuery: () => activeQuery,
    hasResults: () => hits.length > 0,
    onSearch: (value) => void search(value),
    onNavigate: move,
    onClear: clearSearch,
  });

  shadow.getElementById("popup-prev")?.addEventListener("click", () => move(-1));
  shadow.getElementById("popup-next")?.addEventListener("click", () => move(1));

  const convertInput = async (target: ConverterKey): Promise<void> => {
    if (query.value.length === 0) return;
    await ensureConverter(target);
    const converter = converters[target];
    if (!converter) return;

    const converted = converter.convert(query.value);
    if (converted === query.value) return;
    controller.syncQuery(converted, true);
    await search(converted);
  };

  shadow
    .getElementById("popup-input-convert-trad")
    ?.addEventListener("click", () => void convertInput("t"));
  shadow
    .getElementById("popup-input-convert-simp")
    ?.addEventListener("click", () => void convertInput("s"));

  shadow.getElementById("popup-options")?.addEventListener("click", () => {
    browser.windows.create({
      url: browser.runtime.getURL("/options.html"),
      type: "popup",
      width: 1024,
      height: 768,
    });
  });

  // Clicking a result makes it the current one, like a real find bar.
  page.addEventListener("click", (event) => {
    const mark = (event.target as HTMLElement).closest<HTMLElement>("mark.hit");
    if (!mark) return;
    current = Number(mark.dataset.index);
    paint();
    updateStatus();
  });

  const takeOver = (): void => {
    takenOver = true;
  };
  shadow.addEventListener("pointerdown", takeOver);
  shadow.addEventListener("keydown", takeOver);

  const unsubscribe = subscribeToSettings((next) => {
    settings = next;
    paint();
  });

  return {
    play(delay = 420) {
      window.setTimeout(() => {
        if (takenOver || activeQuery.length > 0) return;
        controller.syncQuery("線", true);
        void search("線", { stagger: true });
      }, delay);
    },
    run(query) {
      takenOver = true;
      controller.syncQuery(query, true);
      void search(query, { stagger: true });
    },
    destroy() {
      controller.destroy();
      unsubscribe();
    },
  };
}
