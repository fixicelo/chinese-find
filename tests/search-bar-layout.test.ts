import { afterEach, describe, expect, it, vi } from "vitest";
import { watchSearchBarLayout } from "../src/shared/ui/search-bar-layout";

const INITIAL_WIDTH = window.innerWidth;
const INITIAL_MATCH_MEDIA = window.matchMedia;

type Media = {
  matches: boolean;
  media: string;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

function setViewport(width: number, coarse: boolean) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });

  const listeners = new Set<() => void>();
  const media: Media = {
    matches: coarse,
    media: "(pointer: coarse)",
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };

  window.matchMedia = vi.fn(() => media) as unknown as typeof window.matchMedia;

  return {
    listen: listeners,
    setCoarse(next: boolean): void {
      media.matches = next;
      for (const listener of listeners) listener();
    },
    resize(nextWidth: number): void {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: nextWidth,
      });
      window.dispatchEvent(new Event("resize"));
    },
  };
}

const isCompact = (): boolean =>
  document.documentElement.classList.contains("search-bar-compact");

afterEach(() => {
  document.documentElement.classList.remove("search-bar-compact");
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: INITIAL_WIDTH,
  });
  vi.restoreAllMocks();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: INITIAL_MATCH_MEDIA,
  });
});

describe("watchSearchBarLayout", () => {
  it("keeps the desktop popup on one row", () => {
    setViewport(800, false);
    const stop = watchSearchBarLayout();

    expect(isCompact()).toBe(false);
    stop();
  });

  it("switches a narrow fine-pointer panel to the compact layout", () => {
    const viewport = setViewport(800, false);
    const stop = watchSearchBarLayout();

    viewport.resize(340);
    expect(isCompact()).toBe(true);

    viewport.resize(800);
    expect(isCompact()).toBe(false);
    stop();
  });

  it("switches a phone earlier than a narrow desktop panel", () => {
    // 392px is the width of the desktop popup, so a width-only rule cannot
    // tell the two apart; the coarse pointer is what moves the threshold.
    const viewport = setViewport(392, true);
    const stop = watchSearchBarLayout();

    expect(isCompact()).toBe(true);

    viewport.resize(520);
    expect(isCompact()).toBe(false);
    stop();
  });

  it("re-evaluates when the device reports a different pointer", () => {
    const viewport = setViewport(400, false);
    const stop = watchSearchBarLayout();

    expect(isCompact()).toBe(false);
    viewport.setCoarse(true);
    expect(isCompact()).toBe(true);
    stop();
  });

  it("removes the class and both listeners when stopped", () => {
    const viewport = setViewport(340, false);
    const stop = watchSearchBarLayout();
    expect(isCompact()).toBe(true);

    stop();
    expect(isCompact()).toBe(false);
    expect(viewport.listen.size).toBe(0);

    viewport.resize(800);
    expect(isCompact()).toBe(false);
  });

  it("does nothing when the platform has no matchMedia", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    const stop = watchSearchBarLayout();

    expect(isCompact()).toBe(false);
    stop();
  });
});
