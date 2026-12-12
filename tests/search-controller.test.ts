import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  let resolveSearch: (matches: unknown[]) => void = () => {};
  let searchPromise: Promise<unknown[]> = Promise.resolve([]);

  return {
    beginSearch() {
      searchPromise = new Promise((resolve) => {
        resolveSearch = resolve;
      });
    },
    getSearchPromise() {
      return searchPromise;
    },
    resolveSearch(matches: unknown[]) {
      resolveSearch(matches);
    },
    renderHighlights: vi.fn(),
    clearAllHighlights: vi.fn(
      (_container: HTMLElement, resetState: () => void) => resetState(),
    ),
  };
});

vi.mock("../src/entrypoints/content/dom-search", () => ({
  performSearch: vi.fn(() => mocks.getSearchPromise()),
}));

vi.mock("../src/entrypoints/content/highlighting", () => ({
  initHighlightContainer: () => document.createElement("div"),
  buildHighlightRules: () => "",
  mountHighlightContainer: vi.fn(),
  applyHighlightSettings: vi.fn(),
  renderHighlights: mocks.renderHighlights,
  clearAllHighlights: mocks.clearAllHighlights,
  handleViewportChange: vi.fn(),
  isRangeFullyVisible: vi.fn(() => true),
  pulseAtRange: vi.fn(),
  needsViewportTracking: false,
}));

vi.mock("../src/shared/settings-logic", () => ({
  // Mirrors the real helper: opaque colours get a contrasting ink.
  colorSettingInk: (color: { alpha: number }) =>
    color.alpha >= 1 ? "#000" : null,
  colorSettingToRgba: () => "rgba(255, 234, 0, 0.5)",
  DEFAULT_SETTINGS: {
    matchHighlights: [{ hex: "#ffff00", alpha: 1 }],
    currentHighlight: { hex: "#ff9632", alpha: 1 },
  },
  getSettings: async () => ({
    theme: "system",
    matchHighlights: Array.from({ length: 5 }, () => ({
      hex: "#ffea00",
      alpha: 0.5,
    })),
    currentHighlight: { hex: "#ff9800", alpha: 0.7 },
    matchVariants: true,
    matchCase: false,
    multiTerm: true,
    keepHighlights: true,
    inPageShortcuts: true,
    showHud: true,
    locatePulse: false,
  }),
  subscribeToSettings: () => () => {},
}));

import {
  applySearchKeyword,
  clearSearch,
  ensureSearchController,
  getSearchState,
  navigateMatches,
} from "../src/entrypoints/content/search-controller";

describe("search cancellation", () => {
  beforeEach(async () => {
    await ensureSearchController();
    clearSearch();
    mocks.renderHighlights.mockClear();
    mocks.beginSearch();
  });

  it("does not restore stale matches after clearSearch", async () => {
    const searchPromise = applySearchKeyword("兔");

    clearSearch();
    mocks.resolveSearch([{ range: {} as Range, term: 0 }]);

    await searchPromise;

    expect(getSearchState()).toEqual({
      keyword: "",
      count: 0,
      index: -1,
      capped: false,
      termLimitHit: false,
      frameCount: 0,
    });
    expect(mocks.renderHighlights).not.toHaveBeenCalled();
  });
});

describe("incremental highlight rendering", () => {
  beforeEach(async () => {
    await ensureSearchController();
    clearSearch();
    mocks.renderHighlights.mockClear();
    mocks.beginSearch();
  });

  it("reuses the match array when only the current index changes", async () => {
    const fakeMatch = () => ({
      range: {
        startContainer: { ownerDocument: document },
      } as unknown as Range,
      term: 0,
      snippet: "",
      highlights: [],
    });

    const search = applySearchKeyword("兔");
    mocks.resolveSearch([fakeMatch(), fakeMatch()]);
    await search;

    navigateMatches(1);

    const calls = mocks.renderHighlights.mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    const first = calls[0] as unknown[];
    const last = calls[calls.length - 1] as unknown[];
    // Array identity is what lets the highlighter move just the current range
    // instead of rebuilding the whole registry on every navigation.
    expect(last[1]).toBe(first[1]);
    expect(first[2]).toBe(0);
    expect(last[2]).toBe(1);
  });
});

describe("frame reporting", () => {
  it("counts the frames whose content is out of search scope", async () => {
    await ensureSearchController();
    clearSearch();
    const iframe = document.createElement("iframe");
    const crossOrigin = document.createElement("iframe");
    Object.defineProperty(crossOrigin, "contentDocument", {
      configurable: true,
      get: () => null,
    });
    document.body.append(iframe, crossOrigin);
    try {
      // The empty same-origin iframe is searchable; the cross-origin one is
      // reported so a zero-result page can explain the gap. The count is
      // taken when a search finishes, not on every state read.
      mocks.beginSearch();
      const search = applySearchKeyword("兔");
      mocks.resolveSearch([
        {
          range: {
            startContainer: { ownerDocument: document },
          } as unknown as Range,
          term: 0,
          snippet: "",
          highlights: [],
        },
      ]);
      await search;

      expect(getSearchState().frameCount).toBe(1);
    } finally {
      clearSearch();
      iframe.remove();
      crossOrigin.remove();
    }
  });
});
