import { Menu, Target } from "~/types/messaging";
import {
  canUndoPageConversion,
  convertPage,
  undoPageConversion,
} from "./page-conversion";
import {
  applySearchKeyword,
  ensureSearchController,
  getSearchResults,
  getSearchState,
  handlePopupDisconnect,
  navigateMatches,
  navigateTo,
  refreshSearch,
  resumeDomObserver,
  suspendDomObserver,
  subscribeToSearchState,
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
 * Undoes the page conversion and refreshes an active search, again without
 * letting the restoration's mutations trigger a duplicate observer search.
 */
async function undoPageConversionAndRefresh(): Promise<boolean> {
  suspendDomObserver();
  try {
    const undone = undoPageConversion();
    if (undone) await refreshSearch();
    return undone;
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
  const sidebarPorts = new Set<Browser.runtime.Port>();
  const popupPorts = new Set<Browser.runtime.Port>();

  /**
   * Pushes the current search state to every connected UI. A search can start
   * outside the popup (the selection context menu, the page observer), so the
   * popup has to be told instead of relying on having asked in time.
   */
  const broadcastState = (): void => {
    if (sidebarPorts.size === 0 && popupPorts.size === 0) return;
    const state = getSearchState();

    for (const port of sidebarPorts) {
      try {
        port.postMessage({ type: "results-meta", ...state });
      } catch {
        // Port may have disconnected between iteration and send.
      }
    }

    for (const port of popupPorts) {
      try {
        port.postMessage({ type: "state", ...state });
      } catch {
        // Port may have disconnected between iteration and send.
      }
    }
  };

  subscribeToSearchState(broadcastState);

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
    const isSidebar = port.name === "chinese-find-sidebar";
    if (port.name !== "chinese-find-popup" && isSidebar === false) return;

    if (isSidebar) {
      sidebarPorts.add(port);
    } else {
      popupPorts.add(port);
    }

    port.onMessage.addListener(async (msg: any) => {
      try {
        await ensureSearchController();

        switch (msg.type) {
          case "search": {
            const result = await applySearchKeyword(msg.query ?? "");
            port.postMessage({
              type: "search-result",
              reason: "search",
              ...result,
            });
            break;
          }
          case "navigate": {
            const result = navigateMatches(msg.step ?? 1);
            port.postMessage({
              type: "search-result",
              reason: "navigate",
              ...result,
            });
            break;
          }
          case "get-state": {
            const state = getSearchState();
            port.postMessage({ type: "state", ...state });
            break;
          }
          case "get-selection": {
            port.postMessage({
              type: "selection",
              text: window.getSelection()?.toString() ?? "",
            });
            break;
          }
          case "get-results": {
            const offset = Number(msg.offset) || 0;
            const limit = Number(msg.limit) || 200;
            port.postMessage({
              type: "results",
              ...getSearchResults(offset, limit),
            });
            break;
          }
          case "navigate-to": {
            const result = navigateTo(Number(msg.index) || 0, true);
            port.postMessage({
              type: "search-result",
              reason: "navigate",
              ...result,
            });
            break;
          }
          case "convert-page": {
            const target = msg.target;
            // Anything else used to fall through to the conversion tables as
            // "not simplified", i.e. a silent convert-to-traditional.
            if (target !== Target.Traditional && target !== Target.Simplified) {
              console.error(
                "[ChineseFind] Ignoring convert-page with an unknown target:",
                target,
              );
              break;
            }
            const result = await convertPageAndRefresh(target);
            port.postMessage({
              type: "conversion",
              canUndo: canUndoPageConversion(),
            });
            if (getSearchState().keyword) {
              port.postMessage({
                type: "search-result",
                reason: "search",
                ...result,
              });
            }
            break;
          }
          case "undo-conversion": {
            const undone = await undoPageConversionAndRefresh();
            port.postMessage({
              type: "conversion",
              canUndo: canUndoPageConversion(),
              undone,
            });
            break;
          }
          case "get-conversion": {
            port.postMessage({
              type: "conversion",
              canUndo: canUndoPageConversion(),
            });
            break;
          }
        }
      } catch (err) {
        console.error("[ChineseFind] Port message handler error:", err);
      }
    });

    port.onDisconnect.addListener(() => {
      if (isSidebar) {
        sidebarPorts.delete(port);
        return;
      }

      popupPorts.delete(port);

      // By default highlights persist (the popup closes on any page click);
      // the "keep highlights" setting controls whether this clears instead.
      handlePopupDisconnect();
    });
  });
}
