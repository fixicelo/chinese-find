import { createRequire } from "node:module";
import { defineConfig } from "wxt";

const require = createRequire(import.meta.url);

/** Conversion tables shipped as lazy-loaded public assets (see converter-logic.ts). */
const CHAR_DATA_FILES = ["v2s.json", "v2t.json"].map((file) => ({
  absoluteSrc: require.resolve(`char_converter/src/data/${file}`),
  relativeDest: `char-data/${file}`,
}));

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: "src",
  hooks: {
    "build:publicAssets": (_wxt, files) => {
      files.push(...CHAR_DATA_FILES);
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
