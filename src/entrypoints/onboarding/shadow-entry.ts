/**
 * @fileoverview Mounts a shipped extension UI inside a shadow root.
 *
 * The first-run guide shows the real popup and side panel rather than
 * hand-drawn copies, so the guide cannot drift away from what users get. Both
 * are ordinary extension documents, which means their `:root` / `html` /
 * `body` selectors have to be re-pointed at the shadow host; everything else
 * is used exactly as shipped.
 */

/** Re-points document-level selectors at the shadow host. */
export function adaptEntryStyles(css: string): string {
  return css
    .replace(/:root/g, ":host")
    .replace(/html\.theme-light/g, ":host(.theme-light)")
    .replace(/html\.theme-dark/g, ":host(.theme-dark)")
    .replace(/html:not\(\.theme-light\)/g, ":host(:not(.theme-light))")
    .replace(/(^|\})\s*body\s*\{/m, "$1\n:host {");
}

export interface MountEntryOptions {
  /** Raw extension document, imported with `?raw`. */
  html: string;
  /** Raw extension stylesheet, imported with `?inline`. */
  css: string;
  /** Selector of the element to lift out of the document. */
  selector: string;
  /** Host sizing and anything the shipped CSS cannot know about. */
  extraStyles?: string;
}

export function mountEntryUi(
  host: HTMLElement,
  options: MountEntryOptions,
): ShadowRoot | null {
  const parsed = new DOMParser().parseFromString(options.html, "text/html");
  const source = parsed.querySelector(options.selector);
  if (!source) return null;

  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = adaptEntryStyles(options.css) + (options.extraStyles ?? "");
  shadow.append(style);

  const wrapper = document.createElement("div");
  wrapper.className = "entry-mock-root";
  wrapper.innerHTML = source.outerHTML;
  shadow.append(wrapper);

  return shadow;
}
