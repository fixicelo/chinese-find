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
    const matches = ranges.map((range) => ({ range, term: 0, snippet: "x" }));

    renderHighlights(container, matches, 0);
    expect(MockHighlight.instances).toBe(6);

    const bucket = registry.get("chinese-find-match");
    const current = registry.get("chinese-find-current");
    expect(bucket?.has(ranges[1])).toBe(true);
    expect(current?.has(ranges[0])).toBe(true);

    renderHighlights(container, matches, 1);

    expect(MockHighlight.instances).toBe(6);
    expect(bucket?.has(ranges[0])).toBe(true);
    expect(bucket?.has(ranges[1])).toBe(false);
    expect(current?.has(ranges[0])).toBe(false);
    expect(current?.has(ranges[1])).toBe(true);
  });
});
