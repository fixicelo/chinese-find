/**
 * @fileoverview Shadow DOM access helper.
 *
 * Extensions can reach *closed* shadow roots through browser-specific
 * escape hatches: `chrome.dom.openOrClosedShadowRoot()` in Chromium and the
 * `Element.openOrClosedShadowRoot` property in Firefox content scripts.
 * Falls back to `element.shadowRoot` (open roots only) elsewhere.
 */

type ChromeDom = {
  dom?: {
    openOrClosedShadowRoot?: (element: Element) => ShadowRoot | null;
  };
};

/**
 * Results of the escape hatches, so a page is not asked about every element
 * again on each keystroke. The search re-walks the whole DOM per search, and
 * the escape hatch is a browser-native call per element.
 *
 * Only *negative* results are cached, plus the roots themselves through the
 * element's lifetime: a root cannot be replaced once attached, and an element
 * that gained one later is caught by the cheap `shadowRoot` check first.
 */
const shadowRootCache = new WeakMap<Element, ShadowRoot | null>();

function readOpenShadowRoot(element: Element): ShadowRoot | null {
  return element.shadowRoot;
}

function readClosedShadowRoot(element: Element): ShadowRoot | null {
  const chromeDom = (globalThis as { chrome?: ChromeDom }).chrome?.dom;
  if (chromeDom?.openOrClosedShadowRoot) {
    try {
      const root = chromeDom.openOrClosedShadowRoot(element);
      if (root) return root;
    } catch {
      // Invalid/detached element; fall through.
    }
  }

  const geckoRoot = (
    element as Element & { openOrClosedShadowRoot?: ShadowRoot | null }
  ).openOrClosedShadowRoot;
  return geckoRoot ?? null;
}

export function getShadowRootOf(element: Element): ShadowRoot | null {
  // Open roots are free to read, and this also catches a root attached after
  // the negative result below was cached.
  const open = readOpenShadowRoot(element);
  if (open) return open;

  const cached = shadowRootCache.get(element);
  if (cached !== undefined) return cached;

  const root = readClosedShadowRoot(element);
  shadowRootCache.set(element, root);
  return root;
}
