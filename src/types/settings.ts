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
 * { hex: '#ffea00', alpha: 0.5 } // Semi-transparent yellow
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
  /** Highlight color for general search results. */
  matchHighlight: ColorSetting;
  /** Highlight color for the currently selected result. */
  currentHighlight: ColorSetting;
  /** Outline color for the currently selected result. */
  currentOutline: ColorSetting;
  /** Whether to show the outline for the current result. */
  showOutline: boolean;

};
