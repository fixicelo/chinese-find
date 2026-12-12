/**
 * Picks the compact (two-row) layout for the shared search bar.
 *
 * The bar is used by the popup, whose window is sized from the content, and by
 * the side panel, whose width the user can drag. A container query cannot see
 * the difference between a 392px desktop popup and a 390px phone, and on a
 * phone the overlay cluster leaves the query too little room before the
 * viewport is narrow enough for a width-only rule. Touch screens therefore
 * switch earlier; narrow fine-pointer panels still switch at 360px.
 */

const COARSE_MAX_WIDTH = 480;
const FINE_MAX_WIDTH = 360;

export function watchSearchBarLayout(): () => void {
  if (typeof window.matchMedia !== "function") return () => {};

  const coarse = window.matchMedia("(pointer: coarse)");
  const root = document.documentElement;

  const update = (): void => {
    const limit = coarse.matches ? COARSE_MAX_WIDTH : FINE_MAX_WIDTH;
    const compact = window.innerWidth <= limit;
    root.classList.toggle("search-bar-compact", compact);
  };

  update();
  window.addEventListener("resize", update, { passive: true });
  coarse.addEventListener?.("change", update);

  return () => {
    window.removeEventListener("resize", update);
    coarse.removeEventListener?.("change", update);
    root.classList.remove("search-bar-compact");
  };
}
