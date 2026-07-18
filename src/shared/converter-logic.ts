/**
 * @fileoverview A shared module for initializing and managing char_converter instances.
 *
 * This module ensures that the converters are initialized only once (singleton pattern)
 * and can be shared across different parts of the content script.
 */

import CharConverterModule from "char_converter";
import type ConverterInstance from "char_converter";

export type { default as ConverterInstance } from "char_converter";

/**
 * The `char_converter` package marks itself as ESM but ships a UMD bundle,
 * so depending on the bundler's interop the default import may be the class
 * itself or a namespace object wrapping it. Normalize to the class.
 */
const CharConverter: typeof ConverterInstance =
  (CharConverterModule as unknown as { default?: typeof ConverterInstance })
    .default ?? CharConverterModule;

/**
 * Lazily-initialized converter instances.
 */
export const converters: {
  /** Converts to Simplified Chinese */
  s: ConverterInstance | null;
  /** Converts to Traditional Chinese */
  t: ConverterInstance | null;
} = { s: null, t: null };

/** A promise that resolves when converters are initialized, ensuring it only runs once. */
let convertersPromise: Promise<void> | null = null;

/**
 * Ensures the character converters are initialized and ready to use.
 * Uses a singleton pattern to only initialize once.
 */
export function ensureConverters(): Promise<void> {
  if (converters.s && converters.t) return Promise.resolve();
  if (convertersPromise) return convertersPromise;

  convertersPromise = (async () => {
    try {
      const [toSimplified, toTraditional] = await Promise.all([
        new CharConverter("v2s", "offline"),
        new CharConverter("v2t", "offline"),
      ]);
      converters.s = toSimplified;
      converters.t = toTraditional;
    } catch (e) {
      console.error("[ChineseFind] Failed to load char converters", e);
    }
  })();

  return convertersPromise;
}
