/**
 * @fileoverview Shared test setup.
 *
 * - Serves the char_converter mapping tables to `fetch`, mirroring what the
 *   `build:publicAssets` hook publishes at runtime (converter-logic fetches
 *   them via `browser.runtime.getURL`, stubbed by @webext-core/fake-browser).
 * - jsdom has no layout engine, so `Range#getClientRects` always returns an
 *   empty list; the search's visibility filter would drop every match.
 *   Patch it to report a single visible rect.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  TextDecoder as NodeTextDecoder,
  TextEncoder as NodeTextEncoder,
} from "node:util";
import { vi } from "vitest";
import {
  buildSearchMap,
  serializeSearchMap,
} from "../src/shared/search-map-builder";

// jsdom installs its own TextEncoder/TextDecoder whose output comes from a
// different realm, breaking esbuild's Uint8Array invariant when vitest
// transforms modules in-worker. Restore Node's implementations.
Object.assign(globalThis, {
  TextEncoder: NodeTextEncoder,
  TextDecoder: NodeTextDecoder,
});

// Minimal stand-in for the `browser` global that WXT provides at runtime.
// Only what the modules under test actually touch.
vi.stubGlobal("browser", {
  runtime: {
    getURL: (path: string) => `chrome-extension://test-extension${path}`,
  },
});

const require = createRequire(import.meta.url);

const tables: Record<string, string> = {
  "v2s.json": readFileSync(
    require.resolve("char_converter/src/data/v2s.json"),
    "utf8",
  ),
  "v2t.json": readFileSync(
    require.resolve("char_converter/src/data/v2t.json"),
    "utf8",
  ),
};

function flattenConversionTable(
  raw: Record<string, string[]>,
): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [key, candidates] of Object.entries(raw)) {
    const first = candidates[0];
    if (first !== undefined) flat[key] = first;
  }
  return flat;
}

const rawV2s = JSON.parse(tables["v2s.json"] ?? "{}") as Record<string, string[]>;
const rawV2t = JSON.parse(tables["v2t.json"] ?? "{}") as Record<string, string[]>;
tables["v2s.json"] = JSON.stringify(flattenConversionTable(rawV2s));
tables["v2t.json"] = JSON.stringify(flattenConversionTable(rawV2t));
tables["search-map.json"] = serializeSearchMap(
  buildSearchMap(rawV2s, rawV2t),
);

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const table = Object.keys(tables).find((name) => url.endsWith(name));
    if (!table) {
      throw new Error(`Unexpected fetch in tests: ${url}`);
    }
    return new Response(tables[table], {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }),
);

Range.prototype.getClientRects = function getClientRects(): DOMRectList {
  const rect = new DOMRect(0, 0, 10, 10);
  const list = [rect] as unknown as DOMRectList;
  (list as unknown as { item: (i: number) => DOMRect | null }).item = (
    i: number,
  ) => (i === 0 ? rect : null);
  return list;
};
