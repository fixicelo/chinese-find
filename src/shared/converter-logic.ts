/**
 * @fileoverview Lazy-loading Chinese variant conversion.
 *
 * The mapping tables come from the `char_converter` npm package (MIT,
 * https://github.com/yukiyuqichen/CHAR). Instead of bundling its UMD build
 * (~200 KB parsed eagerly in every page), the raw JSON tables are copied to
 * the extension's public assets at build time (see wxt.config.ts) and fetched
 * here on first use. Pages that never search or convert pay nothing.
 */

export type ConversionTarget = "v2s" | "v2t";

type MappingTable = Record<string, string[]>;

/**
 * Minimal re-implementation of char_converter's "one2one" mode:
 * each code point maps to its first candidate, unknown characters pass
 * through unchanged. Conversion is synchronous once the table is loaded.
 */
export class CharConverter {
  constructor(private readonly mapping: MappingTable) {}

  /** Converts a single character (first candidate wins). */
  convertChar(char: string): string {
    return this.mapping[char]?.[0] ?? char;
  }

  /** Converts a string, mapping each code point independently. */
  convert(text: string): string {
    let result = "";
    for (const char of text) {
      result += this.convertChar(char);
    }
    return result;
  }
}

export type ConverterInstance = CharConverter;

/**
 * Lazily-initialized converter instances.
 */
export const converters: {
  /** Converts to Simplified Chinese */
  s: CharConverter | null;
  /** Converts to Traditional Chinese */
  t: CharConverter | null;
} = { s: null, t: null };

/** A promise that resolves when converters are initialized, ensuring it only runs once. */
let convertersPromise: Promise<void> | null = null;

async function loadMapping(target: ConversionTarget): Promise<MappingTable> {
  // The tables are injected via the `build:publicAssets` hook, so they are
  // not part of WXT's generated PublicPath union; cast is intentional.
  const path = `/char-data/${target}.json` as Parameters<
    typeof browser.runtime.getURL
  >[0];
  const url = browser.runtime.getURL(path);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  }
  return response.json();
}

/**
 * Ensures the character converters are initialized and ready to use.
 * Uses a singleton pattern to only initialize once; failed loads may retry.
 */
export function ensureConverters(): Promise<void> {
  if (converters.s && converters.t) return Promise.resolve();
  if (convertersPromise) return convertersPromise;

  convertersPromise = (async () => {
    try {
      const [v2s, v2t] = await Promise.all([
        loadMapping("v2s"),
        loadMapping("v2t"),
      ]);
      converters.s = new CharConverter(v2s);
      converters.t = new CharConverter(v2t);
    } catch (e) {
      convertersPromise = null;
      console.error("[ChineseFind] Failed to load char converters", e);
    }
  })();

  return convertersPromise;
}
