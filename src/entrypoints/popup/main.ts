import {
  getSettings,
  subscribeToSettings,
  Theme,
} from "../../shared/settings-logic";
import { debounce } from "../../shared/utils";
import { converters, ensureConverter } from "../../shared/converter-logic";
import "./style.css";

// ============================================================================
// State
// ============================================================================

/** The keyword that has been successfully searched. Empty = no active search. */
let lastSearchedKeyword = "";

/** Port to the content script. Used for all search/navigate communication. */
let port: ReturnType<typeof browser.tabs.connect> | null = null;

// ============================================================================
// DOM references
// ============================================================================

const input = document.getElementById("popup-query") as HTMLInputElement | null;
const counter = document.getElementById("popup-counter");

// ============================================================================
// Port helpers
// ============================================================================

function sendToContentScript(msg: Record<string, unknown>): void {
  try {
    port?.postMessage(msg);
  } catch {
    // Port may be disconnected
  }
}

// ============================================================================
// Event Listeners
// ============================================================================

document.getElementById("popup-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
});

const debouncedSearch = debounce(() => handleSearch(), 200);
input?.addEventListener("input", () => debouncedSearch());

// Enter = navigate forward, Shift+Enter = navigate backward
input?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();

  const keyword = input.value.trim();
  if (!keyword) return;

  if (keyword !== lastSearchedKeyword) {
    // First search (or keyword changed) — run search, land on first match
    handleSearch();
    return;
  }

  // Navigate within existing results
  sendToContentScript({
    type: "navigate",
    step: event.shiftKey ? -1 : 1,
  });
});

document.getElementById("popup-prev")?.addEventListener("click", () => {
  sendToContentScript({ type: "navigate", step: -1 });
});

document.getElementById("popup-next")?.addEventListener("click", () => {
  sendToContentScript({ type: "navigate", step: 1 });
});

document
  .getElementById("popup-input-convert-trad")
  ?.addEventListener("click", () => convertInputText("traditional"));
document
  .getElementById("popup-input-convert-simp")
  ?.addEventListener("click", () => convertInputText("simplified"));

document.getElementById("popup-convert-trad")?.addEventListener("click", () => {
  sendToContentScript({ type: "convert-page", target: "traditional" });
});

document.getElementById("popup-convert-simp")?.addEventListener("click", () => {
  sendToContentScript({ type: "convert-page", target: "simplified" });
});

document.getElementById("popup-options")?.addEventListener("click", () => {
  browser.windows.create({
    url: browser.runtime.getURL("/options.html"),
    type: "popup",
    width: 1024,
    height: 768,
  });
});

document.getElementById("popup-reload")?.addEventListener("click", async () => {
  const [tab] = await browser.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (tab?.id) {
    await browser.tabs.reload(tab.id);
    window.close();
  }
});

// ============================================================================
// Search & Counter
// ============================================================================

function handleSearch(): void {
  const keyword = input?.value.trim() ?? "";

  if (keyword) {
    lastSearchedKeyword = keyword;
    sendToContentScript({ type: "search", query: keyword });
  } else {
    lastSearchedKeyword = "";
    sendToContentScript({ type: "search", query: "" });
    hideCounter();
  }
}

function updateCounter(count: number, index: number): void {
  if (!counter) return;
  counter.textContent = count > 0 ? `${index + 1}/${count}` : "0/0";
  counter.removeAttribute("hidden");
}

function hideCounter(): void {
  counter?.setAttribute("hidden", "");
}

// ============================================================================
// Input text conversion (Traditional ⇄ Simplified)
// ============================================================================

async function convertInputText(
  target: "simplified" | "traditional",
): Promise<void> {
  const key = target === "simplified" ? "s" : "t";
  await ensureConverter(key);
  const converter = converters[key];
  if (!converter || !input || !input.value) return;

  try {
    const convertedText = converter.convert(input.value);
    if (convertedText !== input.value) {
      input.value = convertedText;
      handleSearch();
    }
  } catch (e) {
    console.error("[ChineseFind] Failed to convert input text:", e);
  }
}

// ============================================================================
// Theme
// ============================================================================

function applyTheme(theme: Theme): void {
  document.documentElement.classList.remove("theme-light", "theme-dark");
  if (theme === Theme.Light) {
    document.documentElement.classList.add("theme-light");
  } else if (theme === Theme.Dark) {
    document.documentElement.classList.add("theme-dark");
  }
}

// ============================================================================
// Lifecycle
// ============================================================================

async function main(): Promise<void> {
  // Theme
  const settings = await getSettings();
  applyTheme(settings.theme);
  subscribeToSettings((s) => applyTheme(s.theme));

  // Connect port to content script
  try {
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (tab?.id && (await isContentScriptAlive(tab.id))) {
      port = browser.tabs.connect(tab.id, { name: "chinese-find-popup" });

      // Listen for responses from content script
      port.onMessage.addListener((msg: any) => {
        if (msg.type === "search-result") {
          updateCounter(msg.count, msg.index);
        } else if (msg.type === "state" && msg.keyword) {
          // Restore previous search on popup open
          if (input) {
            input.value = msg.keyword;
          }
          lastSearchedKeyword = msg.keyword;
          updateCounter(msg.count, msg.index);
        }
      });

      // Request previous search state
      sendToContentScript({ type: "get-state" });
    } else {
      // activeTab grants access to the URL of the tab the user invoked us on.
      const url = tab?.url ?? "";
      const canReload = /^(https?|file):/i.test(url);
      showWarningBanner(
        canReload ? "請重新整理頁面以啟用擴充功能" : "此頁面不支援擴充功能",
        canReload,
      );
    }
  } catch {
    showWarningBanner("請重新整理頁面以啟用擴充功能", true);
  }

  // Focus + select all for easy replacement
  if (input) {
    input.focus();
    input.select();
  }
}

/**
 * Probes the content script. It answers PING from any supported page; a
 * rejection means the page is restricted or was loaded before install.
 */
async function isContentScriptAlive(tabId: number): Promise<boolean> {
  try {
    const res = await browser.tabs.sendMessage(tabId, { type: "PING" });
    return res === "PONG";
  } catch {
    return false;
  }
}

function showWarningBanner(message: string, showReload: boolean): void {
  const banner = document.getElementById("warning-banner");
  const text = document.getElementById("warning-text");
  const reload = document.getElementById("popup-reload");
  if (text) text.textContent = message;
  if (reload) reload.toggleAttribute("hidden", !showReload);
  if (banner) {
    banner.style.display = "flex";
  }
}

void main();
