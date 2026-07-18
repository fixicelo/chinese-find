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

/** Short keys for the two conversion directions. */
export type ConverterKey = "s" | "t";

const TABLE_FOR_KEY: Record<ConverterKey, ConversionTarget> = {
  s: "v2s",
  t: "v2t",
};

/**
 * Lazily-initialized converter instances. Each table (~150 KB JSON) is
 * loaded independently on first use: searching only needs `s`, page/input
 * conversion needs one direction at a time.
 */
export const converters: {
  /** Converts to Simplified Chinese */
  s: CharConverter | null;
  /** Converts to Traditional Chinese */
  t: CharConverter | null;
} = { s: null, t: null };

/** In-flight loads, ensuring each table is only fetched once. */
const pendingLoads: Record<ConverterKey, Promise<void> | null> = {
  s: null,
  t: null,
};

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
 * Ensures a single converter is initialized and ready to use.
 * Loads are deduplicated; failed loads may retry on the next call.
 */
export function ensureConverter(key: ConverterKey): Promise<void> {
  if (converters[key]) return Promise.resolve();
  const inFlight = pendingLoads[key];
  if (inFlight) return inFlight;

  const load = (async () => {
    try {
      converters[key] = new CharConverter(
        await loadMapping(TABLE_FOR_KEY[key]),
      );
    } catch (e) {
      pendingLoads[key] = null;
      console.error(`[ChineseFind] Failed to load ${key} converter`, e);
    }
  })();
  pendingLoads[key] = load;
  return load;
}
