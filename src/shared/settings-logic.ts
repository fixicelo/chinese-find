/**
 * @fileoverview Module for managing user settings.
 *
 * This module is responsible for:
 * - Defining default settings.
 * - Reading from, updating, and subscribing to browser storage.
 * - Providing helper functions for colors.
 *
 * @example
 * import { getSettings, updateSettings, colorSettingToRgba } from './settings-logic';
 *
 * const settings = await getSettings();
 * console.log(colorSettingToRgba(settings.matchHighlights[0])); // 'rgba(255, 234, 0, 0.5)'
 */

import type {
  ColorSetting,
  UserSettings,
} from "../types/settings";
import { Theme } from "../types/settings";
export { Theme };
export type { ColorSetting, UserSettings };

/** The key used to store settings in `browser.storage.sync`. */
const STORAGE_KEY = "chineseFindSettings";

// ============================================================================
// Default Values
// ============================================================================

/**
 * Default per-term match colors: yellow follows the universal find-in-page
 * convention; the rest are picked for hue separation and readability on
 * both light and dark pages at moderate alpha. Current result is orange,
 * clearly distinct from all of them (mirrors native Chrome find).
 */
const DEFAULT_MATCH_COLORS: ColorSetting[] = [
  { hex: "#ffea00", alpha: 0.5 }, // 黃
  { hex: "#50be6e", alpha: 0.45 }, // 綠
  { hex: "#5aa0ff", alpha: 0.45 }, // 藍
  { hex: "#ff78be", alpha: 0.45 }, // 粉
  { hex: "#b482ff", alpha: 0.45 }, // 紫
];
const DEFAULT_CURRENT_COLOR: ColorSetting = { hex: "#ff9800", alpha: 0.7 };

/**
 * Default settings, used for initialization or resetting.
 */
export const DEFAULT_SETTINGS: UserSettings = {
  theme: Theme.System,
  matchHighlights: DEFAULT_MATCH_COLORS,
  currentHighlight: DEFAULT_CURRENT_COLOR,
  matchVariants: true,
  matchCase: false,
  multiTerm: true,
  keepHighlights: true,
  inPageShortcuts: true,
  showHud: false,
  saveSearchHistory: true,
  locatePulse: false,
};

// ============================================================================
// Color Helpers
// ============================================================================

/**
 * Converts a HEX color string to an RGB object.
 * @internal
 */
function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const match = hex.match(/^#?([0-9a-fA-F]{6})$/);
  if (!match) return null;
  const value = match[1];
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

/**
 * Clamps an alpha value to the 0-1 range.
 * @internal
 */
function clampAlpha(alpha: number): number {
  if (Number.isNaN(alpha)) return 1;
  return Math.min(1, Math.max(0, alpha));
}

/**
 * Converts a ColorSetting object to a CSS rgba() string.
 *
 * @param setting - The color setting object.
 * @returns A CSS rgba string, e.g., 'rgba(255, 234, 0, 0.5)'.
 *
 * @example
 * colorSettingToRgba({ hex: '#ff0000', alpha: 0.8 });
 * // => 'rgba(255, 0, 0, 0.8)'
 */
export function colorSettingToRgba(setting: ColorSetting): string {
  const rgb = hexToRgb(setting.hex);
  if (!rgb) return "rgba(255, 234, 0, 0.5)"; // fallback
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clampAlpha(setting.alpha)})`;
}

// ============================================================================
// Storage Functions
// ============================================================================

/**
 * Merges a partial/stale stored object into a complete settings object.
 * Fields are picked explicitly so removed/unknown keys from older versions
 * are dropped, and every field is guaranteed a value.
 */
function normalizeSettings(stored: Partial<UserSettings>): UserSettings {
  // Pre-multi-term versions stored a single `matchHighlight`.
  const legacyFirst = (stored as { matchHighlight?: Partial<ColorSetting> })
    .matchHighlight;
  const storedColors = Array.isArray(stored.matchHighlights)
    ? stored.matchHighlights
    : [];

  return {
    theme: stored.theme || DEFAULT_SETTINGS.theme,
    matchHighlights: DEFAULT_SETTINGS.matchHighlights.map((def, i) => ({
      ...def,
      ...(storedColors[i] ?? (i === 0 ? legacyFirst : undefined) ?? {}),
    })),
    currentHighlight: {
      ...DEFAULT_SETTINGS.currentHighlight,
      ...(stored.currentHighlight ?? {}),
    },
    matchVariants: stored.matchVariants ?? DEFAULT_SETTINGS.matchVariants,
    matchCase: stored.matchCase ?? DEFAULT_SETTINGS.matchCase,
    multiTerm: stored.multiTerm ?? DEFAULT_SETTINGS.multiTerm,
    keepHighlights: stored.keepHighlights ?? DEFAULT_SETTINGS.keepHighlights,
    inPageShortcuts:
      stored.inPageShortcuts ?? DEFAULT_SETTINGS.inPageShortcuts,
    showHud: stored.showHud ?? DEFAULT_SETTINGS.showHud,
    saveSearchHistory:
      stored.saveSearchHistory ?? DEFAULT_SETTINGS.saveSearchHistory,
    locatePulse: stored.locatePulse ?? DEFAULT_SETTINGS.locatePulse,
  };
}

/**
 * Reads settings from storage and merges them with defaults.
 *
 * This ensures the returned object is always complete, even if only
 * partial settings are stored.
 *
 * @returns The complete user settings object.
 */
export async function getSettings(): Promise<UserSettings> {
  try {
    const res = await browser.storage.sync.get(STORAGE_KEY);
    return normalizeSettings(res?.[STORAGE_KEY] ?? {});
  } catch (e) {
    console.error(
      "[ChineseFind] Error getting settings, returning defaults.",
      e,
    );
    return DEFAULT_SETTINGS;
  }
}

/**
 * Serializes read-modify-write updates within this context.
 *
 * `updateSettings` reads the full settings object and then writes it back. If
 * two callers overlap, they can both read the same old value and the second
 * write silently drops the first caller's fields. Chaining writes avoids that
 * race for all callers sharing this module instance.
 */
let settingsWriteQueue: Promise<unknown> = Promise.resolve();

/**
 * Updates and saves settings (partial update).
 *
 * @param partial - The settings fields to update.
 * @returns The complete, updated settings object.
 *
 * @example
 * await updateSettings({ theme: Theme.Dark });
 */
export function updateSettings(
  partial: Partial<UserSettings>,
): Promise<UserSettings> {
  const write = async (): Promise<UserSettings> => {
    const current = await getSettings();
    const next = { ...current, ...partial };
    await browser.storage.sync.set({ [STORAGE_KEY]: next });
    return next;
  };

  const queued = settingsWriteQueue.then(write, write);
  settingsWriteQueue = queued.catch(() => undefined);
  return queued;
}

/**
 * Subscribes to settings change events.
 *
 * The callback is invoked whenever settings are updated from any context
 * (including other tabs or device sync).
 *
 * @param callback - The callback function to execute on change.
 * @returns A function to unsubscribe the listener.
 */
export function subscribeToSettings(
  callback: (settings: UserSettings) => void,
): () => void {
  const listener = (
    changes: Record<string, Browser.storage.StorageChange>,
    area: string,
  ) => {
    if (area === "sync" && changes[STORAGE_KEY]?.newValue) {
      callback(
        normalizeSettings(
          changes[STORAGE_KEY].newValue as Partial<UserSettings>,
        ),
      );
    }
  };
  browser.storage.onChanged.addListener(listener);
  return () => {
    browser.storage.onChanged.removeListener(listener);
  };
}
