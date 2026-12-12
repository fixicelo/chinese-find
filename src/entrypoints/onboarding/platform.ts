/**
 * The first-run guide is written around a desktop browser: a toolbar with a
 * puzzle menu, a pinned icon, a sidebar, and keyboard shortcuts. None of that
 * exists in Firefox for Android, so the guide swaps its steps for the two
 * taps a phone actually needs.
 */
export function isAndroidFirefox(userAgent: string): boolean {
  return /Android/i.test(userAgent) && /Firefox|Fennec/i.test(userAgent);
}
