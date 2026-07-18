/**
 * @fileoverview Content Script Entry Point
 *
 * This script is injected into all web pages. It initializes the messaging
 * and search controller modules. The search UI lives in the popup;
 * this script only manages highlighting and responds to messages.
 */
import "./style.css";
import { registerMessaging } from "./messaging-controller";
import { initSearchController } from "./search-controller";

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

    // 2. Initialize modules.
    registerMessaging();

    // 3. Initialize the headless search controller (highlighting only, no UI).
    initSearchController();
  },
});
