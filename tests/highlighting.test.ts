import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class MockHighlight {
  static instances = 0;
  priority = 0;
  ranges = new Set<Range>();

  constructor() {
    MockHighlight.instances++;
  }

  add(range: Range): this {
    this.ranges.add(range);
    return this;
  }

  delete(range: Range): boolean {
    return this.ranges.delete(range);
  }

  has(range: Range): boolean {
    return this.ranges.has(range);
  }

  get size(): number {
    return this.ranges.size;
  }
}

const registry = new Map<string, MockHighlight>();

beforeEach(() => {
  MockHighlight.instances = 0;
  registry.clear();
  vi.stubGlobal("Highlight", MockHighlight);
  vi.stubGlobal("CSS", {
    highlights: {
      set: (name: string, highlight: MockHighlight) => registry.set(name, highlight),
      delete: (name: string) => registry.delete(name),
      get: (name: string) => registry.get(name),
    },
  });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    callback();
    return 1;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  // Undo the own property some tests define to hide the stylesheet API.
  delete (document as unknown as { adoptedStyleSheets?: unknown })
    .adoptedStyleSheets;
});

describe("Highlight API rendering", () => {
  it("updates the current range incrementally", async () => {
    const { renderHighlights } = await import(
      "../src/entrypoints/content/highlighting"
    );

    const container = document.createElement("div");
    const node = document.createTextNode("x");
    const ranges = [
      { startContainer: node },
      { startContainer: node },
      { startContainer: node },
    ] as unknown as Range[];
    const matches = ranges.map((range) => ({
      range,
      term: 0,
      snippet: "x",
      highlights: [{ start: 0, end: 1 }],
    }));

    renderHighlights(container, matches, 0);
    expect(MockHighlight.instances).toBe(6);

    const bucket = registry.get("chinese-find-match");
    const current = registry.get("chinese-find-current");
    const [first, second] = ranges;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;

    expect(bucket?.has(second)).toBe(true);
    expect(current?.has(first)).toBe(true);

    renderHighlights(container, matches, 1);

    expect(MockHighlight.instances).toBe(6);
    expect(bucket?.has(first)).toBe(true);
    expect(bucket?.has(second)).toBe(false);
    expect(current?.has(first)).toBe(false);
    expect(current?.has(second)).toBe(true);
  });
});

describe("locate pulse", () => {
  afterEach(() => {
    document.querySelector(".chinese-find-pulse")?.remove();
  });

  const rangeWithRect = (doc: Document): Range => {
    const node = doc.createTextNode("x");
    doc.body.appendChild(node);
    const range = doc.createRange();
    range.selectNodeContents(node);
    range.getBoundingClientRect = () =>
      new DOMRect(10, 10, 40, 20);
    return range;
  };

  it("pulses a top-document range", async () => {
    const { pulseAtRange } = await import(
      "../src/entrypoints/content/highlighting"
    );
    pulseAtRange(rangeWithRect(document));
    expect(document.querySelector(".chinese-find-pulse")).not.toBeNull();
  });

  it("skips frame ranges, whose rects are in another coordinate space", async () => {
    const { pulseAtRange } = await import(
      "../src/entrypoints/content/highlighting"
    );
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    expect(doc).not.toBeNull();
    if (!doc) return;

    pulseAtRange(rangeWithRect(doc));
    expect(document.querySelector(".chinese-find-pulse")).toBeNull();
    frame.remove();
  });
});

describe("overlay fallback rendering", () => {
  it("multiplies over the page instead of hiding the words", async () => {
    // No Highlight API in this module instance: jsdom has none, and the
    // globals stubbed above are cleared first. jsdom 31 does implement
    // constructable stylesheets, but the browsers this fallback exists for do
    // not, so hide that API too and exercise the <style> path.
    vi.unstubAllGlobals();
    vi.resetModules();
    Object.defineProperty(document, "adoptedStyleSheets", {
      value: undefined,
      configurable: true,
    });
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      callback();
      return 1;
    });

    const highlight = await import(
      "../src/entrypoints/content/highlighting"
    );
    expect(highlight.needsViewportTracking).toBe(true);

    const container = document.createElement("div");
    const text = document.createTextNode("線");
    document.body.append(text);
    const range = document.createRange();
    range.selectNodeContents(text);

    highlight.renderHighlights(
      container,
      [
        {
          range,
          term: 0,
          text: "線",
        } as never,
      ],
      0,
    );

    const rules = document.getElementById("chinese-find-styles")?.textContent;
    expect(rules).toBeTruthy();
    // An opaque overlay would paint over the words; the page has to show
    // through, so the mark blends with it.
    expect(rules).toContain("mix-blend-mode: multiply");
    expect(container.querySelector(".chinese-find-highlight.current")).not.toBeNull();
  });
});
