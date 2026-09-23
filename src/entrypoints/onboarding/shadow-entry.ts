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

/**
 * Turns a mounted UI into a picture of itself: nothing inside can be clicked
 * or reached with the keyboard.
 *
 * The guide shows real views, and a real view is interactive — a chip that
 * looks pressable but does nothing is worse than one that plainly is not.
 * Call this after filling in the sample content, since anything added
 * afterwards would otherwise stay focusable. The host carries
 * `aria-hidden`, so a focusable descendant would also be an accessibility
 * violation.
 */
export function makeDecorative(host: HTMLElement, shadow: ShadowRoot): void {
  host.style.pointerEvents = "none";
  const focusable =
    "button, input, select, textarea, a[href], [tabindex], [contenteditable]";
  for (const element of shadow.querySelectorAll<HTMLElement>(focusable)) {
    element.tabIndex = -1;
  }
}

/**
 * Puts the host in the same theme state the real surface would be in.
 *
 * The shipped stylesheets switch their colour tokens with
 * `html.theme-dark`, and `adaptEntryStyles` re-points that at
 * `:host(.theme-dark)` — so without a class on the host the dark tokens never
 * apply, while the media-query rules inside the same sheets do. The buttons
 * ended up dark-tinted on light-theme text, which is why the guide's popup did
 * not look like the real one.
 *
 * The guide's own colours follow the system, so the mocks do too, rather than
 * reading the theme setting: a mock has to match the page it sits on.
 */
function applyHostTheme(host: HTMLElement): void {
  const apply = (dark: boolean): void => {
    host.classList.toggle("theme-dark", dark);
    host.classList.toggle("theme-light", dark === false);
  };

  // Not every environment implements the media query — jsdom, for one, which
  // is where the tests run.
  if (typeof window.matchMedia !== "function") {
    apply(false);
    return;
  }

  const preference = window.matchMedia("(prefers-color-scheme: dark)");
  apply(preference.matches);
  preference.addEventListener("change", (event) => apply(event.matches));
}

export function mountEntryUi(
  host: HTMLElement,
  options: MountEntryOptions,
): ShadowRoot | null {
  const parsed = new DOMParser().parseFromString(options.html, "text/html");
  const source = parsed.querySelector(options.selector);
  if (!source) return null;

  applyHostTheme(host);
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
