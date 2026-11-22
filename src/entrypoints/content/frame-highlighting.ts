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
 * Browsers with the CSS Custom Highlight API get engine-painted highlights;
 * older engines get the same absolutely-positioned overlay fallback as the
 * top document, rebuilt on scroll/resize.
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
  state: FrameHighlightState | null;
  overlay: HTMLElement | null;
  removeViewportListener: (() => void) | null;
};

const layers = new Map<Document, FrameLayer>();
const styledShadowRoots = new WeakSet<ShadowRoot>();

function getHighlightApi(doc: Document): HighlightApi | null {
  const win = doc.defaultView as
    | (Window & { CSS?: { highlights?: HighlightRegistry }; Highlight?: new () => Highlight })
    | null;
  const css = win?.CSS ?? (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const HighlightCtor =
    win?.Highlight ??
    (globalThis as { Highlight?: new () => Highlight }).Highlight;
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
    state: null,
    overlay: null,
    removeViewportListener: null,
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

function appendOverlayRects(layer: FrameLayer, state: FrameHighlightState): void {
  const doc = layer.doc;
  const win = doc.defaultView;
  if (!doc.body) return;
  if (!layer.overlay || !doc.body.contains(layer.overlay)) {
    layer.overlay = doc.createElement("div");
    layer.overlay.id = "chinese-find-frame-highlight-container";
    doc.body.appendChild(layer.overlay);
  }
  layer.overlay.innerHTML = "";
  const scrollX = win?.scrollX ?? 0;
  const scrollY = win?.scrollY ?? 0;

  state.matches.forEach((match, index) => {
    const termSlot = match.term % MATCH_HIGHLIGHT_NAMES.length;
    const className = [
      "chinese-find-highlight",
      termSlot > 0 ? `k${termSlot}` : "",
      index === state.currentIndex ? "current" : "",
    ]
      .filter(Boolean)
      .join(" ");
    try {
      for (const rect of match.range.getClientRects()) {
        if (rect.width < 1 || rect.height < 1) continue;
        const div = doc.createElement("div");
        div.className = className;
        div.style.cssText = `position:absolute;top:${
          rect.top + scrollY
        }px;left:${rect.left + scrollX}px;width:${rect.width}px;height:${
          rect.height
        }px;z-index:99998;pointer-events:none;`;
        layer.overlay?.appendChild(div);
      }
    } catch {
      /* Range went stale during a page update. */
    }
  });
}

function ensureViewportListener(layer: FrameLayer): void {
  if (layer.removeViewportListener || !layer.doc.defaultView) return;
  const redraw = () => {
    if (layer.state) appendOverlayRects(layer, layer.state);
  };
  const win = layer.doc.defaultView;
  win.addEventListener("scroll", redraw, { passive: true, capture: true });
  win.addEventListener("resize", redraw, { passive: true });
  layer.removeViewportListener = () => {
    win.removeEventListener("scroll", redraw, { capture: true });
    win.removeEventListener("resize", redraw);
    layer.removeViewportListener = null;
  };
}

function clearLayer(layer: FrameLayer): void {
  clearRegistry(layer);
  removeStyles(layer);
  layer.removeViewportListener?.();
  layer.overlay?.remove();
  layer.overlay = null;
  layer.state = null;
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
  const rules = buildHighlightRules(settings);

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

    let layer = layers.get(doc);
    if (!layer) {
      layer = createLayer(doc);
      layers.set(doc, layer);
    }
    layer.state = state;
    ensureStyles(layer, rules);

    const api = getHighlightApi(doc);
    if (api) {
      renderRegistry(layer, state, api);
    } else {
      appendOverlayRects(layer, state);
      ensureViewportListener(layer);
    }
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
