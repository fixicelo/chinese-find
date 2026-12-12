import { afterEach, describe, expect, it, vi } from "vitest";
import { getShadowRootOf } from "../src/entrypoints/content/shadow-dom";

type ChromeStub = {
  dom?: { openOrClosedShadowRoot?: (element: Element) => ShadowRoot | null };
};

function stubChrome(dom: ChromeStub["dom"]): void {
  (globalThis as { chrome?: ChromeStub }).chrome = { dom };
}

afterEach(() => {
  delete (globalThis as { chrome?: ChromeStub }).chrome;
});

describe("getShadowRootOf", () => {
  it("reads open roots without calling the escape hatch", () => {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    const escapeHatch = vi.fn(() => null);
    stubChrome({ openOrClosedShadowRoot: escapeHatch });

    expect(getShadowRootOf(host)).toBe(root);
    expect(escapeHatch).not.toHaveBeenCalled();
  });

  it("asks the escape hatch for a closed root only once per element", () => {
    const host = document.createElement("div");
    const closed = host.attachShadow({ mode: "closed" });
    const escapeHatch = vi.fn(() => closed);
    stubChrome({ openOrClosedShadowRoot: escapeHatch });

    expect(getShadowRootOf(host)).toBe(closed);
    expect(getShadowRootOf(host)).toBe(closed);
    expect(escapeHatch).toHaveBeenCalledTimes(1);
  });

  it("caches elements that host no shadow root", () => {
    const plain = document.createElement("div");
    const escapeHatch = vi.fn(() => null);
    stubChrome({ openOrClosedShadowRoot: escapeHatch });

    expect(getShadowRootOf(plain)).toBeNull();
    expect(getShadowRootOf(plain)).toBeNull();
    expect(escapeHatch).toHaveBeenCalledTimes(1);
  });

  it("falls back to the Firefox content-script property", () => {
    const host = document.createElement("div");
    const closed = document.createElement("div").attachShadow({
      mode: "closed",
    });
    Object.defineProperty(host, "openOrClosedShadowRoot", {
      configurable: true,
      get: () => closed,
    });
    stubChrome(undefined);

    expect(getShadowRootOf(host)).toBe(closed);
  });
});
