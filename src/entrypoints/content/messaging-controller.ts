import { Menu, Target } from "~/types/messaging";
import { convertPage } from "./page-conversion";
import {
  applySearchKeyword,
  ensureSearchController,
  getSearchState,
  handlePopupDisconnect,
  navigateMatches,
  refreshSearch,
  resumeDomObserver,
  suspendDomObserver,
} from "./search-controller";

/**
 * Converts the page and refreshes an active search without letting the
 * conversion's own DOM mutations schedule a duplicate observer search.
 */
async function convertPageAndRefresh(target: Target) {
  suspendDomObserver();
  try {
    await convertPage(target);
    return await refreshSearch();
  } finally {
    resumeDomObserver();
  }
}

/**
 * Registers listeners for messages from other parts of the extension.
 *
 * - `onMessage` handles one-shot messages from the background script
 *   (context menu, PING, etc.).
 * - `onConnect` handles the popup port for bidirectional communication.
 */
export function registerMessaging(): void {
  // ------------------------------------------------------------------
  // One-shot messages (background → content script)
  // ------------------------------------------------------------------
  browser.runtime.onMessage.addListener((message) => {
    if (typeof message !== "object" || !message) return;

    if (message.menu === Menu.ConvertPage) {
      return (async () => {
        await ensureSearchController();
        if (message.target === Target.Traditional) {
          return convertPageAndRefresh(Target.Traditional);
        }
        if (message.target === Target.Simplified) {
          return convertPageAndRefresh(Target.Simplified);
        }
      })();
    }

    if (message.menu === Menu.SearchSelection) {
      if (typeof message.text === "string") {
        return ensureSearchController().then(() =>
          applySearchKeyword(message.text),
        );
      }
      return;
    }

    if (message.type === "PING") {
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
        await ensureSearchController();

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
            const result = await convertPageAndRefresh(msg.target);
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
      // By default highlights persist (the popup closes on any page click);
      // the "keep highlights" setting controls whether this clears instead.
      handlePopupDisconnect();
    });
  });
}
