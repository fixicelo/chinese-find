/**
 * @fileoverview Frame highlight layers: ranges registered in a frame's own
 * CSS.highlights registry, styles adopted into the frame document, and
 * cleanup when the search or frame disappears.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/settings-logic";
import {
  clearFrameHighlights,
  renderFrameHighlights,
  type FrameHighlightState,
} from "../src/entrypoints/content/frame-highlighting";
import type { SearchMatch } from "../src/entrypoints/content/dom-search";

class MockHighlight {
  priority = 0;
  ranges = new Set<Range>();
  add(range: Range): this {
    this.ranges.add(range);
    return this;
  }
  delete(range: Range): boolean {
    return this.ranges.delete(range);
  }
  get size(): number {
    return this.ranges.size;
  }
}

type FrameFixture = {
  frame: HTMLIFrameElement;
  doc: Document;
  registry: Map<string, MockHighlight>;
};

function createFrame(): FrameFixture {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) throw new Error("jsdom did not expose the frame document");
  const win = doc.defaultView as unknown as {
    CSS?: { highlights: Map<string, MockHighlight> };
    Highlight?: typeof MockHighlight;
    Range: typeof Range;
  };
  if (!win) throw new Error("frame has no window");
  win.Range.prototype.getClientRects = Range.prototype.getClientRects;

  const registry = new Map<string, MockHighlight>();
  const highlights = {
    set: (name: string, highlight: MockHighlight) => registry.set(name, highlight),
    delete: (name: string) => registry.delete(name),
    get: (name: string) => registry.get(name),
  };
  win.CSS = { highlights } as unknown as typeof win.CSS;
  win.Highlight = MockHighlight;
  return { frame, doc, registry };
}

function matchAt(doc: Document, text: string): SearchMatch {
  const node = doc.createTextNode(text);
  doc.body.appendChild(node);
  const range = doc.createRange();
  range.setStart(node, 0);
  range.setEnd(node, 1);
  return {
    range,
    term: 0,
    snippet: text,
    highlights: [{ start: 0, end: 1 }],
  };
}

function render(
  fixture: FrameFixture,
  state: FrameHighlightState,
): void {
  renderFrameHighlights(new Map([[fixture.doc, state]]), DEFAULT_SETTINGS);
}

afterEach(() => {
  clearFrameHighlights();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("frame highlight layers", () => {
  it("registers frame ranges in the frame's own registry", () => {
    const fixture = createFrame();
    const match = matchAt(fixture.doc, "線");
    render(fixture, { matches: [match], currentIndex: 0 });

    const current = fixture.registry.get("chinese-find-current");
    expect(current?.ranges.has(match.range)).toBe(true);
    expect(fixture.registry.has("chinese-find-match")).toBe(false);
  });

  it("styles the frame document without touching the top document", () => {
    const fixture = createFrame();
    render(fixture, { matches: [matchAt(fixture.doc, "線")], currentIndex: 0 });

    // jsdom 31 implements constructable stylesheets, so the frame document
    // adopts the layer's sheet; the top document must stay untouched.
    expect(fixture.doc.adoptedStyleSheets.length).toBe(1);
    expect(document.adoptedStyleSheets.length).toBe(0);
  });

  it("falls back to a style element when the frame cannot adopt a sheet", () => {
    const fixture = createFrame();
    // The browsers this fallback exists for have neither the Highlight API
    // nor constructable stylesheets.
    Object.defineProperty(fixture.doc, "adoptedStyleSheets", {
      value: undefined,
      configurable: true,
    });

    render(fixture, { matches: [matchAt(fixture.doc, "線")], currentIndex: 0 });

    expect(
      fixture.doc.getElementById("chinese-find-frame-styles"),
    ).not.toBeNull();
    expect(document.getElementById("chinese-find-frame-styles")).toBeNull();
  });

  it("moves the current range incrementally when navigating", () => {
    const fixture = createFrame();
    const first = matchAt(fixture.doc, "線");
    const second = matchAt(fixture.doc, "綫");
    // Reuse the same array so the second render takes the incremental path
    // instead of rebuilding every registry entry.
    const matches = [first, second];
    render(fixture, { matches, currentIndex: 0 });

    const bucket = fixture.registry.get("chinese-find-match");
    expect(bucket?.ranges.has(second.range)).toBe(true);

    render(fixture, { matches, currentIndex: 1 });
    const current = fixture.registry.get("chinese-find-current");
    expect(current?.ranges.has(second.range)).toBe(true);
    expect(bucket?.ranges.has(second.range)).toBe(false);
    expect(bucket?.ranges.has(first.range)).toBe(true);
  });

  it("removes the styles and registry entries when cleared", () => {
    const fixture = createFrame();
    render(fixture, { matches: [matchAt(fixture.doc, "線")], currentIndex: 0 });
    clearFrameHighlights();

    expect(fixture.registry.size).toBe(0);
    expect(fixture.doc.adoptedStyleSheets.length).toBe(0);
    expect(
      fixture.doc.getElementById("chinese-find-frame-styles"),
    ).toBeNull();
  });

  it("paints nothing without the Highlight API instead of writing overlays", () => {
    const fixture = createFrame();
    (fixture.doc.defaultView as unknown as { CSS?: unknown }).CSS = undefined;
    const match = matchAt(fixture.doc, "線");
    render(fixture, { matches: [match], currentIndex: 0 });

    // Overlay divs inside the frame body would feed its MutationObserver and
    // loop the search; engines without the API get no frame highlights.
    expect(
      fixture.doc.getElementById("chinese-find-frame-highlight-container"),
    ).toBeNull();
    expect(
      fixture.doc.querySelectorAll(".chinese-find-highlight"),
    ).toHaveLength(0);
    expect(fixture.doc.adoptedStyleSheets.length).toBe(0);
  });
});
