/**
 * @fileoverview Lazy-loading Chinese variant conversion.
 *
 * The mapping tables come from the `char_converter` npm package (MIT,
 * https://github.com/yukiyuqichen/CHAR). Instead of bundling its UMD build
 * (~200 KB parsed eagerly in every page), build time generates compact
 * one-to-one conversion assets plus a separate search-normalization map;
 * they are fetched here on first use. Pages that never search or convert pay
 * nothing.
 */

type ConversionTarget = "v2s" | "v2t";

export type MappingTable = Record<string, string>;

/**
 * Minimal re-implementation of char_converter's "one2one" mode:
 * each code point maps to its first candidate, unknown characters pass
 * through unchanged. Conversion tables are flattened at build time so the
 * runtime asset only contains the one-to-one mappings actually used.
 */
export class CharConverter {
  constructor(private readonly mapping: MappingTable) {}

  /** Converts a single character (first candidate wins). */
  convertChar(char: string): string {
    return this.mapping[char] ?? char;
  }

  /** Converts a string, mapping each code point independently. */
  convert(text: string): string {
    let result = "";
    for (const char of text) {
      result += this.convertChar(char);
    }
    return result;
  }

  /** Returns the flattened one-to-one mapping for fallback normalization. */
  getMapping(): MappingTable {
    return this.mapping;
  }
}

/** Short keys for the two conversion directions. */
export type ConverterKey = "s" | "t";

const TABLE_FOR_KEY: Record<ConverterKey, ConversionTarget> = {
  s: "v2s",
  t: "v2t",
};

/**
 * Lazily-initialized converter instances. Each flattened table (~80 KB JSON)
 * is loaded independently for page/input conversion, one direction at a time.
 * Search uses the separate `search-map.json` asset instead.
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

/** Lazy-loaded search normalization map generated at build time. */
export const searchNormalization = {
  map: null as Map<string, string> | null,
};

let pendingSearchMap: Promise<void> | null = null;

async function loadSearchMap(): Promise<Map<string, string>> {
  const path = "/char-data/search-map.json" as Parameters<
    typeof browser.runtime.getURL
  >[0];
  const url = browser.runtime.getURL(path);
  const response = await fetch(url);
  if (response.ok === false) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  }
  const payload = await response.json();

  if (typeof payload === "string") {
    const codePoints = Array.from(payload);
    if (codePoints.length % 2 !== 0) {
      throw new Error("Invalid compact search map payload");
    }
    const map = new Map<string, string>();
    for (let i = 0; i < codePoints.length; i += 2) {
      const key = codePoints[i];
      const value = codePoints[i + 1];
      if (key !== undefined && value !== undefined) map.set(key, value);
    }
    return map;
  }

  return new Map(Object.entries(payload as Record<string, string>));
}

async function buildFallbackSearchMap(): Promise<Map<string, string>> {
  await ensureConverter("s");
  const mapping = converters.s?.getMapping();
  if (mapping === undefined) return new Map();

  const resolve = (char: string): string => {
    const seen = new Set<string>();
    let current = char;
    let next = mapping[current];
    while (next !== undefined && seen.has(current) === false) {
      seen.add(current);
      if (next === current) break;
      current = next;
      next = mapping[current];
    }
    return current;
  };

  const fallback = new Map<string, string>();
  for (const key of Object.keys(mapping)) {
    const representative = resolve(key);
    if (representative !== key) {
      fallback.set(key, representative);
    }
  }
  return fallback;
}

/**
 * Ensures the build-time search normalization map is loaded.
 * Loads are deduplicated; failed loads may retry on the next call.
 */
export function ensureSearchMap(): Promise<void> {
  if (searchNormalization.map) return Promise.resolve();
  if (pendingSearchMap) return pendingSearchMap;

  const load = (async () => {
    try {
      searchNormalization.map = await loadSearchMap();
    } catch (e) {
      pendingSearchMap = null;
      console.error("[ChineseFind] Failed to load search map", e);
      try {
        searchNormalization.map = await buildFallbackSearchMap();
      } catch (fallbackError) {
        console.error("[ChineseFind] Failed to build fallback map", fallbackError);
      }
    }
  })();
  pendingSearchMap = load;
  return load;
}
