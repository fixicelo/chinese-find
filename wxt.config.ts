import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { defineConfig } from "wxt";
import {
  buildSearchMap,
  serializeSearchMap,
  type MappingTable,
} from "./src/shared/search-map-builder";

const require = createRequire(import.meta.url);

const GENERATED_DATA_DIR = resolve(".wxt/search-data");

type ConversionFile = "v2s.json" | "v2t.json";

function readRawMapping(file: ConversionFile): MappingTable {
  return JSON.parse(
    readFileSync(require.resolve(`char_converter/src/data/${file}`), "utf8"),
  ) as MappingTable;
}

/**
 * Runtime conversion only uses the first candidate for each character.
 * Flatten the raw variant tables so the shipped assets stay small.
 */
function generateConversionFile(file: ConversionFile): string {
  const raw = readRawMapping(file);
  const flat: Record<string, string> = {};
  for (const [key, candidates] of Object.entries(raw)) {
    if (candidates[0]) flat[key] = candidates[0];
  }
  const outputPath = resolve(GENERATED_DATA_DIR, file);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(flat));
  return outputPath;
}

function generateSearchMapFile(): string {
  const map = buildSearchMap(
    readRawMapping("v2s.json"),
    readRawMapping("v2t.json"),
  );
  const outputPath = resolve(GENERATED_DATA_DIR, "search-map.json");
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, serializeSearchMap(map));
  return outputPath;
}

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: "src",
  hooks: {
    "build:publicAssets": (_wxt, files) => {
      files.push(
        {
          absoluteSrc: generateConversionFile("v2s.json"),
          relativeDest: "char-data/v2s.json",
        },
        {
          absoluteSrc: generateConversionFile("v2t.json"),
          relativeDest: "char-data/v2t.json",
        },
        {
          absoluteSrc: generateSearchMapFile(),
          relativeDest: "char-data/search-map.json",
        },
      );
    },
  },
  manifest: ({ manifestVersion }) => ({
    name: "繁簡易搜",
    description: "輸入關鍵字，即可找到頁面上所有對應的繁體/簡體/異體字結果。",
    permissions: ["activeTab", "storage", "contextMenus"],
    // host_permissions: ["<all_urls>"],
    action: {
      default_title: "繁簡易搜",
    },
    icons: {
      "16": "/icons/16.png",
      "32": "/icons/32.png",
      "48": "/icons/48.png",
      "128": "/icons/128.png",
    },
    browser_specific_settings: {
      gecko: {
        id: "chinese-find@fixicelo.ext",
        data_collection_permissions: {
          required: ["none"],
        },
      },
    },
    commands: {
      // MV2 (Firefox build) uses the legacy reserved name; _execute_action
      // is only recognized by MV3. With the wrong name the shortcut simply
      // never fires.
      [manifestVersion === 2 ? "_execute_browser_action" : "_execute_action"]:
        {
          suggested_key: {
            default: "Ctrl+Shift+F",
            mac: "MacCtrl+Shift+F",
          },
          description: "Open the extension popup",
        },
    },
    // Content scripts fetch the conversion tables on demand.
    web_accessible_resources:
      manifestVersion === 2
        ? ["char-data/*.json"]
        : [{ resources: ["char-data/*.json"], matches: ["<all_urls>"] }],
    // modules: ["@wxt-dev/auto-icons"],
  }),
});
