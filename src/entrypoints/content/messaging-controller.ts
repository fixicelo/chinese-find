import { Menu, Target } from "~/types/messaging";
import { convertPage } from "./page-conversion";
import {
  applySearchKeyword,
  getSearchState,
  navigateMatches,
  refreshSearch,
} from "./search-controller";

/**
 * Registers listeners for messages from other parts of the extension.
 *
 * - `onMessage` handles one-shot messages from the background script
 *   (context menu, PING, etc.).
 * - `onConnect` handles the popup port for bidirectional communication.
 *   When the popup disconnects (closes), highlights are cleared.
 */
export function registerMessaging(): void {
  // ------------------------------------------------------------------
  // One-shot messages (background → content script)
  // ------------------------------------------------------------------
  browser.runtime.onMessage.addListener((message) => {
    if (typeof message !== "object" || !message) return;

    if (message.menu === Menu.ConvertPage) {
      if (message.target === Target.Traditional) {
        return convertPage(Target.Traditional).then(refreshSearch);
      } else if (message.target === Target.Simplified) {
        return convertPage(Target.Simplified).then(refreshSearch);
      }
      return;
    }

    if (message.menu === Menu.SearchSelection) {
      if (typeof message.text === "string") {
        return applySearchKeyword(message.text);
      }
      return;
    }

    switch (message.type) {
      case "chinese-find-open-with-query":
        if (typeof message.query === "string") {
          return applySearchKeyword(message.query);
        }
        return;

      case "PING":
        return Promise.resolve("PONG");
    }
  });

  // ------------------------------------------------------------------
  // Port-based messaging (popup ↔ content script)
  // ------------------------------------------------------------------
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== "chinese-find-popup") return;

    port.onMessage.addListener(async (msg: any) => {
      try {
        switch (msg.type) {
          case "search": {
            const result = await applySearchKeyword(msg.query ?? "");
            port.postMessage({ type: "search-result", ...result });
            break;
          }
          case "navigate": {
            const result = navigateMatches(msg.step ?? 1);
            port.postMessage({ type: "search-result", ...result });
            break;
          }
          case "get-state": {
            const state = getSearchState();
            port.postMessage({ type: "state", ...state });
            break;
          }
          case "convert-page": {
            await convertPage(msg.target);
            const result = await refreshSearch();
            if (getSearchState().keyword) {
              port.postMessage({ type: "search-result", ...result });
            }
            break;
          }
        }
      } catch (err) {
        console.error("[ChineseFind] Port message handler error:", err);
      }
    });

    port.onDisconnect.addListener(() => {
      // Intentionally keep highlights: the popup closes whenever the user
      // clicks the page, and losing all results would defeat the search.
      // Highlights are cleared by Esc, an empty query, or page navigation.
    });
  });
}
