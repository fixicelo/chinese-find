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

export function getShadowRootOf(element: Element): ShadowRoot | null {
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
  return geckoRoot ?? element.shadowRoot;
}
