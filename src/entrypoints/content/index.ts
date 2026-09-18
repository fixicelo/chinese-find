/**
 * @fileoverview Content Script Entry Point
 *
 * This script is injected into all web pages. It registers lightweight
 * messaging listeners immediately and lazily initializes the search
 * controller on the first popup/context-menu interaction. The search UI lives
 * in the popup; this script only manages highlighting and responds to
 * messages.
 */
import { registerMessaging } from "./messaging-controller";

declare global {
  interface Window {
    /** Flag to prevent duplicate injection. */
    chineseFindInjected?: boolean;
  }
}

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",

  main() {
    // 1. Sanity checks to prevent execution in iframes or multiple times.
    if (window.self !== window.top) return;
    if (window.chineseFindInjected) return;
    window.chineseFindInjected = true;

    // 2. Register handlers. Search state is created lazily on first use.
    registerMessaging();
  },
});
