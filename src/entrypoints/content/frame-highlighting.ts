/**
 * @fileoverview Highlight rendering inside same-origin iframes.
 *
 * The main highlighter is written against the top document (one
 * `CSS.highlights` registry, one adopted stylesheet, one overlay container).
 * A frame is a separate document with its own registry, so its ranges cannot
 * be registered from the top realm. This module keeps a small layer per frame
 * document and paints only that frame's matches, keeping the top document's
 * state untouched.
 *
 * Only the CSS Custom Highlight API is supported here. An overlay fallback
 * inside frames was removed: its DOM writes fed the frame's MutationObserver,
 * which scheduled another search, which rebuilt the overlays — an endless
 * re-search loop. Frames on engines without the API are still searched and
 * counted, but their matches are not painted.
 */

import type { UserSettings } from "../../shared/settings-logic";
import { buildHighlightRules } from "./highlighting";
import type { SearchMatch } from "./dom-search";

const MATCH_HIGHLIGHT_NAMES = [
  "chinese-find-match",
  "chinese-find-match-1",
  "chinese-find-match-2",
  "chinese-find-match-3",
  "chinese-find-match-4",
];
const CURRENT_HIGHLIGHT_NAME = "chinese-find-current";

export type FrameHighlightState = {
  matches: SearchMatch[];
  currentIndex: number;
};

type HighlightRegistry = {
  set(name: string, highlight: Highlight): void;
  delete(name: string): void;
};

type HighlightApi = {
  registry: HighlightRegistry;
  HighlightCtor: new () => Highlight;
};

type FrameLayer = {
  doc: Document;
  rules: string;
  sheet: CSSStyleSheet | null;
  styleElement: HTMLStyleElement | null;
  buckets: Highlight[] | null;
  current: Highlight | null;
  registryMatches: SearchMatch[] | null;
  registryIndex: number;
};

const layers = new Map<Document, FrameLayer>();
const styledShadowRoots = new WeakSet<ShadowRoot>();

/** Rule text cached per settings object; navigation re-renders with the same one. */
let rulesCache: { settings: UserSettings; rules: string } | null = null;

function rulesFor(settings: UserSettings): string {
  if (rulesCache === null || rulesCache.settings !== settings) {
    rulesCache = { settings, rules: buildHighlightRules(settings) };
  }
  return rulesCache.rules;
}

function getHighlightApi(doc: Document): HighlightApi | null {
  // Only the frame's own realm counts: a Highlight registered in the top
  // window's registry would never paint inside the frame document.
  const win = doc.defaultView as
    | (Window & { CSS?: { highlights?: HighlightRegistry }; Highlight?: new () => Highlight })
    | null;
  const css = win?.CSS;
  const HighlightCtor = win?.Highlight;
  if (!css?.highlights || typeof HighlightCtor !== "function") return null;
  return { registry: css.highlights, HighlightCtor };
}

function createLayer(doc: Document): FrameLayer {
  return {
    doc,
    rules: "",
    sheet: null,
    styleElement: null,
    buckets: null,
    current: null,
    registryMatches: null,
    registryIndex: -1,
  };
}

/** Makes the `::highlight()` / overlay rules active inside the frame. */
function ensureStyles(layer: FrameLayer, rules: string): void {
  const doc = layer.doc;
  const win = doc.defaultView as
    | (Window & { CSSStyleSheet?: typeof CSSStyleSheet })
    | null;
  const Sheet =
    win?.CSSStyleSheet ??
    (globalThis as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
  const canAdopt =
    Sheet !== undefined &&
    typeof (Sheet.prototype as { replaceSync?: unknown }).replaceSync ===
      "function" &&
    Array.isArray(doc.adoptedStyleSheets);

  if (canAdopt) {
    if (!layer.sheet) {
      try {
        layer.sheet = new Sheet();
      } catch {
        layer.sheet = null;
      }
    }
    if (layer.sheet) {
      if (layer.rules !== rules) {
        try {
          layer.sheet.replaceSync(rules);
        } catch {
          return;
        }
        layer.rules = rules;
      }
      if (!doc.adoptedStyleSheets.includes(layer.sheet)) {
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, layer.sheet];
      }
      return;
    }
  }

  if (!layer.styleElement) {
    layer.styleElement = doc.createElement("style");
    layer.styleElement.id = "chinese-find-frame-styles";
    (doc.head ?? doc.documentElement).appendChild(layer.styleElement);
  }
  if (layer.rules !== rules) layer.styleElement.textContent = rules;
  layer.rules = rules;
}

function removeStyles(layer: FrameLayer): void {
  const doc = layer.doc;
  if (layer.sheet) {
    try {
      if (doc.adoptedStyleSheets.includes(layer.sheet)) {
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(
          (sheet) => sheet !== layer.sheet,
        );
      }
    } catch {
      /* Document may be gone. */
    }
    layer.sheet = null;
  }
  layer.styleElement?.remove();
  layer.styleElement = null;
  layer.rules = "";
}

function clearRegistry(layer: FrameLayer): void {
  const api = getHighlightApi(layer.doc);
  if (api) {
    for (const name of MATCH_HIGHLIGHT_NAMES) api.registry.delete(name);
    api.registry.delete(CURRENT_HIGHLIGHT_NAME);
  }
  layer.buckets = null;
  layer.current = null;
  layer.registryMatches = null;
  layer.registryIndex = -1;
}

function setRegistryEntry(
  registry: HighlightRegistry,
  name: string,
  highlight: Highlight,
): void {
  if (highlight.size > 0) registry.set(name, highlight);
  else registry.delete(name);
}

function syncRegistry(layer: FrameLayer, api: HighlightApi): void {
  if (layer.buckets === null || layer.current === null) return;
  layer.buckets.forEach((bucket, i) => {
    const name = MATCH_HIGHLIGHT_NAMES[i];
    if (name !== undefined) setRegistryEntry(api.registry, name, bucket);
  });
  setRegistryEntry(api.registry, CURRENT_HIGHLIGHT_NAME, layer.current);
}

/** Styles a shadow root inside the frame, since ::highlight doesn't pierce. */
function ensureShadowStyles(layer: FrameLayer, range: Range): void {
  const root = range.startContainer.getRootNode() as ShadowRoot;
  if (!root || !("host" in root) || styledShadowRoots.has(root)) return;
  if (!layer.sheet) return;
  try {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, layer.sheet];
    styledShadowRoots.add(root);
  } catch {
    /* Constructable stylesheets unavailable in this shadow root. */
  }
}

function renderRegistry(
  layer: FrameLayer,
  state: FrameHighlightState,
  api: HighlightApi,
): void {
  const { matches, currentIndex } = state;

  if (layer.registryMatches !== matches) {
    const buckets = MATCH_HIGHLIGHT_NAMES.map(() => {
      const bucket = new api.HighlightCtor();
      bucket.priority = 1;
      return bucket;
    });
    const current = new api.HighlightCtor();
    current.priority = 2;

    matches.forEach((match, index) => {
      ensureShadowStyles(layer, match.range);
      if (index === currentIndex) current.add(match.range);
      else buckets[match.term % MATCH_HIGHLIGHT_NAMES.length]?.add(match.range);
    });

    layer.buckets = buckets;
    layer.current = current;
    layer.registryMatches = matches;
    layer.registryIndex = currentIndex;
  } else if (layer.registryIndex !== currentIndex) {
    const previous = matches[layer.registryIndex];
    const next = matches[currentIndex];
    if (previous) {
      layer.current?.delete(previous.range);
      layer.buckets?.[
        previous.term % MATCH_HIGHLIGHT_NAMES.length
      ]?.add(previous.range);
    }
    if (next) {
      layer.buckets?.[
        next.term % MATCH_HIGHLIGHT_NAMES.length
      ]?.delete(next.range);
      layer.current?.add(next.range);
    }
    layer.registryIndex = currentIndex;
  }

  syncRegistry(layer, api);
}

function clearLayer(layer: FrameLayer): void {
  clearRegistry(layer);
  removeStyles(layer);
}

/**
 * Renders the frame portion of a search. Frames absent from `frames` (or
 * with no matches) have their layers removed, so navigating away or clearing
 * the search leaves no styles or registries behind.
 */
export function renderFrameHighlights(
  frames: Map<Document, FrameHighlightState>,
  settings: UserSettings,
): void {
  const rules = rulesFor(settings);

  for (const [doc, state] of frames) {
    if (!doc.defaultView) {
      // Detached/closed frame document: nothing can paint.
      continue;
    }
    if (state.matches.length === 0) {
      const empty = layers.get(doc);
      if (empty) {
        clearLayer(empty);
        layers.delete(doc);
      }
      continue;
    }

    // No Highlight API in this frame's engine: nothing can paint, and an
    // overlay would feed the frame's MutationObserver into a re-search loop.
    const api = getHighlightApi(doc);
    if (!api) continue;

    let layer = layers.get(doc);
    if (!layer) {
      layer = createLayer(doc);
      layers.set(doc, layer);
    }
    ensureStyles(layer, rules);
    renderRegistry(layer, state, api);
  }

  for (const [doc, layer] of layers) {
    if (!frames.has(doc)) {
      clearLayer(layer);
      layers.delete(doc);
    }
  }
}

/** Removes every frame highlight layer. */
export function clearFrameHighlights(): void {
  for (const layer of layers.values()) clearLayer(layer);
  layers.clear();
}
