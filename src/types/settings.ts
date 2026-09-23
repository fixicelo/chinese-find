/**
 * @fileoverview Type definitions for the Chinese Find extension settings.
 *
 * This file contains pure type definitions and no logic or default values.
 * Default values and helper functions can be found in `shared/settings-logic.ts`.
 */

// ============================================================================
// Theme Related Types
// ============================================================================

export enum Theme {
  Light = "light",
  Dark = "dark",
  System = "system",
}

// ============================================================================
// Hotkey Related Types
// ============================================================================

// (Removed — keyboard shortcuts are now managed by the browser's built-in
//  extension shortcut settings, configured in the manifest `commands` field.)

// ============================================================================
// Color Related Types
// ============================================================================

/**
 * Color setting (HEX + alpha).
 *
 * @example
 * { hex: '#ffff00', alpha: 1 } // Opaque yellow, the browser's own find colour
 */
export type ColorSetting = {
  /** 6-digit HEX color code (including #). */
  hex: string;
  /** Transparency (alpha) value, range 0-1. */
  alpha: number;
};

// ============================================================================
// User Settings
// ============================================================================

/**
 * The complete structure of user settings.
 *
 * Stored in `browser.storage.sync` and synchronized across devices.
 */
export type UserSettings = {
  /** UI theme preference. */
  theme: Theme;
  /**
   * Highlight colors per search term (5 slots). Slot 0 is also the color
   * for single-term searches; terms beyond the palette cycle.
   */
  matchHighlights: ColorSetting[];
  /** Highlight color for the currently selected result. */
  currentHighlight: ColorSetting;

  // --- Search behavior ---

  /** Match Traditional/Simplified/variant forms of the query (default on). */
  matchVariants: boolean;
  /** Case-sensitive matching for Latin text (default off). */
  matchCase: boolean;
  /** Split the query on whitespace into multiple colored terms (default on). */
  multiTerm: boolean;

  // --- In-page behavior ---

  /** Keep highlights on the page after the popup closes (default on). */
  keepHighlights: boolean;
  /** Enable in-page keys: F3 / Ctrl+G navigate, Esc clears (default on). */
  inPageShortcuts: boolean;
  /** Show a compact per-tab result HUD (default off). */
  showHud: boolean;
  /** Store recent search queries on this device (default on). */
  saveSearchHistory: boolean;
  /** Play a shrinking-ring locate animation when navigating (default off). */
  locatePulse: boolean;
};
