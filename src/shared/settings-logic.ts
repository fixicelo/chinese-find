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

/** The key the settings are stored under, in `browser.storage.local`. */
const STORAGE_KEY = "chineseFindSettings";

// ============================================================================
// Default Values
// ============================================================================

/**
 * Default per-term match colors. The first two are Chromium's own
 * find-in-page colors — pure yellow for matches, orange for the active match
 * (`LayoutTheme::PlatformTextSearchHighlightColor`) — so the extension marks
 * text exactly the way the browser's own find bar does. The rest are picked
 * for hue separation on both light and dark pages.
 *
 * They are opaque on purpose: a translucent highlight takes on the page
 * underneath and reads as washed out. `colorSettingInk` supplies the matching
 * text color, which is how Chromium keeps black text legible on them.
 */
const DEFAULT_MATCH_COLORS: ColorSetting[] = [
  { hex: "#ffff00", alpha: 1 }, // 黃
  { hex: "#50be6e", alpha: 1 }, // 綠
  { hex: "#5aa0ff", alpha: 1 }, // 藍
  { hex: "#ff78be", alpha: 1 }, // 粉
  { hex: "#b482ff", alpha: 1 }, // 紫
];
const DEFAULT_CURRENT_COLOR: ColorSetting = { hex: "#ff9632", alpha: 1 };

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
  const value = /^#?([0-9a-fA-F]{6})$/.exec(hex)?.[1];
  if (value === undefined) return null;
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

/**
 * The text color to paint on an opaque highlight, or null to leave the page's
 * own color alone.
 *
 * Chromium forces black text on its opaque find highlight; for a color the
 * user picked, the readable choice is whichever of black or white contrasts
 * with it (the WCAG threshold is a relative luminance of 0.179). Translucent
 * highlights let the page show through, so they keep the page's text color.
 *
 * @returns `"#000"`, `"#fff"`, or null.
 */
export function colorSettingInk(setting: ColorSetting): string | null {
  if (setting.alpha < 1) return null;
  const rgb = hexToRgb(setting.hex);
  if (!rgb) return null;

  const linear = (channel: number): number => {
    const value = channel / 255;
    return value <= 0.03928
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b);

  return luminance > 0.179 ? "#000" : "#fff";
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
 * Reads settings from local storage and merges them with defaults.
 *
 * This ensures the returned object is always complete, even if only
 * partial settings are stored.
 *
 * @returns The complete user settings object.
 */
export async function getSettings(): Promise<UserSettings> {
  try {
    const stored = await readStoredSettings();
    return normalizeSettings((stored as Partial<UserSettings>) ?? {});
  } catch (e) {
    console.error(
      "[ChineseFind] Error getting settings, returning defaults.",
      e,
    );
    return DEFAULT_SETTINGS;
  }
}

/**
 * Reads the stored settings, moving them out of `sync` the first time.
 *
 * They used to live in `browser.storage.sync`, which put a handful of colour
 * values and toggles in the browser account for no benefit: the search history
 * was already local, so the two halves of the same feature behaved
 * differently. Anything previously synchronised is read once and kept here.
 */
async function readStoredSettings(): Promise<unknown> {
  const local = await browser.storage.local.get(STORAGE_KEY);
  if (local?.[STORAGE_KEY] !== undefined) return local[STORAGE_KEY];

  try {
    const synced = await browser.storage.sync.get(STORAGE_KEY);
    const legacy = synced?.[STORAGE_KEY];
    if (legacy !== undefined) {
      await browser.storage.local.set({ [STORAGE_KEY]: legacy });
      return legacy;
    }
  } catch {
    // No sync area, or the browser refused it; the defaults are fine.
  }
  return undefined;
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
    await browser.storage.local.set({ [STORAGE_KEY]: next });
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
    if (area === "local" && changes[STORAGE_KEY]?.newValue) {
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
