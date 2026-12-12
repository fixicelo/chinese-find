import "./style.css";
import {
  colorSettingInk,
  colorSettingToRgba,
  DEFAULT_SETTINGS,
} from "../../shared/settings-logic";
import { openOptionsWindow, shortcutKeyParts } from "../../shared/utils";
import { mountPopupDemo } from "./demo-search";
import { mountHistoryMock } from "./history-mock";
import { mountSidebarMock } from "./sidebar-mock";
import { isAndroidFirefox } from "./platform";

// The steps and the feature cards that follow are desktop-only. On Firefox
// Android the class swaps them for the two-tap instructions, and the hero
// stops advertising a sidebar the phone does not have.
if (isAndroidFirefox(navigator.userAgent)) {
  document.documentElement.classList.add("is-android-firefox");
  document.getElementById("android-guide")?.removeAttribute("hidden");
  const tags = document.querySelector<HTMLElement>(".hero-tags");
  if (tags) tags.textContent = "繁簡異體 · 多關鍵字 · 整頁轉換";
}

// ============================================================================
// Cross-promotion link
// ============================================================================

type StoreKey = "chrome" | "edge" | "firefox";

/** Picks the store for the browser we are running in; Chrome by default. */
function detectStore(): StoreKey {
  const ua = navigator.userAgent;
  if (ua.includes("Firefox/")) return "firefox";
  if (ua.includes("Edg/")) return "edge";
  return "chrome";
}

/**
 * Points the "拼音標註工具" row at the matching store, swaps in the real icon,
 * and puts the same icon in the toolbar, since it is pinned by default. The
 * icon ships with the extension (public/third-party/), so opening the guide
 * makes no network request at all; the letter tile stays in the row if the
 * image fails to decode, and the toolbar simply shows nothing.
 */
function wireStoreLink(): void {
  const link = document.querySelector<HTMLAnchorElement>("[data-store-link]");
  if (!link) return;

  const url = link.dataset[detectStore()];
  if (url) link.href = url;

  const iconUrl = link.dataset.icon;
  if (!iconUrl) return;

  const tile = link.querySelector<HTMLElement>("[data-store-icon]");
  if (tile) {
    const icon = new Image();
    icon.className = "ext-icon store-icon";
    icon.alt = "";
    icon.addEventListener("load", () => tile.replaceWith(icon));
    icon.src = iconUrl;
  }

  // The pinned icon is also a link to the store. It is built here rather than
  // sitting empty in the markup as a broken image, and it appears only once
  // the icon has actually loaded.
  document
    .querySelectorAll<HTMLAnchorElement>("[data-store-toolbar]")
    .forEach((button) => {
      const icon = new Image();
      icon.alt = "";
      icon.addEventListener("load", () => {
        if (url) button.href = url;
        button.target = "_blank";
        button.rel = "noopener";
        button.append(icon);
        button.removeAttribute("hidden");
      });
      icon.src = iconUrl;
    });
}

// ============================================================================
// Browser window mocks
// ============================================================================

/**
 * Clones the shared chrome template into a mock and applies the state that
 * differs per step: which affordance is highlighted, and where the pointer is.
 */
function decorateBrowserMock(mock: HTMLElement): void {
  const template = document.getElementById("browser-chrome") as HTMLTemplateElement | null;
  const pointer = document.getElementById("pointer-icon") as HTMLTemplateElement | null;
  if (!template) return;

  const mode = mock.dataset.browser ?? "puzzle";
  const chrome = template.content.cloneNode(true) as DocumentFragment;

  const title = chrome.querySelector(".tab-title");
  const address = chrome.querySelector(".address-text");
  if (title) title.textContent = mock.dataset.tab ?? "";
  if (address) {
    address.textContent = mock.dataset.url ?? "";
    // The address bar links out for real; without a target it is plain text.
    const href = mock.dataset.href;
    if (address instanceof HTMLAnchorElement && href) {
      address.href = href;
      address.target = "_blank";
      address.rel = "noopener";
    }
  }

  const puzzle = chrome.querySelector<HTMLElement>(".puzzle-btn");
  const pinned = chrome.querySelector<HTMLElement>(".pinned-btn");

  if (mode === "menu") puzzle?.classList.add("is-open");
  if (mode === "puzzle") puzzle?.classList.add("is-target");
  if (mode === "popup") {
    pinned?.removeAttribute("hidden");
    pinned?.classList.add("is-target");
  }

  mock.prepend(chrome);

  // The pointer sits on the affordance the step asks the reader to use, which
  // is the highlighted one in every mode.
  const cursorTarget: Record<string, string> = {
    puzzle: ".puzzle-btn",
    menu: "[data-cursor]",
    popup: ".pinned-btn",
  };
  const anchor = mock.querySelector<HTMLElement>(
    cursorTarget[mode] ?? ".puzzle-btn",
  );
  if (anchor && pointer) anchor.append(pointer.content.cloneNode(true));
}

// ============================================================================
// Wiring
// ============================================================================

/**
 * Publishes the shipped default palette to the stylesheet, so the guide's
 * illustrations cannot drift from the colours the extension actually paints —
 * they did once already, and the swatches went on showing the old ones. The
 * ink travels with each colour for the same reason: an opaque highlight needs
 * its own text colour, or dark mode turns it into a solid block.
 */
function publishDemoPalette(): void {
  const root = document.documentElement.style;
  DEFAULT_SETTINGS.matchHighlights.forEach((color, index) => {
    root.setProperty(`--demo-match-${index}`, colorSettingToRgba(color));
    root.setProperty(`--demo-ink-${index}`, colorSettingInk(color) ?? "inherit");
  });
  root.setProperty(
    "--demo-current",
    colorSettingToRgba(DEFAULT_SETTINGS.currentHighlight),
  );
  root.setProperty(
    "--demo-current-ink",
    colorSettingInk(DEFAULT_SETTINGS.currentHighlight) ?? "inherit",
  );
}

publishDemoPalette();

const mocks = Array.from(document.querySelectorAll<HTMLElement>(".browser-mock"));
mocks.forEach(decorateBrowserMock);

wireStoreLink();

const sidebarMock = document.querySelector<HTMLElement>("[data-sidebar-mock]");
if (sidebarMock) mountSidebarMock(sidebarMock);

const historyMock = document.querySelector<HTMLElement>("[data-history-mock]");
if (historyMock) mountHistoryMock(historyMock);

const popupHost = document.querySelector<HTMLElement>("[data-popup-mock]");
const popupPage = popupHost?.closest<HTMLElement>(".browser-view") ?? null;
const popupFrame = popupHost?.closest<HTMLElement>(".browser-mock") ?? null;
const demo =
  popupHost && popupPage ? mountPopupDemo(popupHost, popupPage) : null;
let demoStarted = false;

const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const mock = entry.target as HTMLElement;
      mock.classList.toggle("in-view", entry.isIntersecting);

      if (mock === popupFrame && entry.isIntersecting && !demoStarted) {
        demoStarted = true;
        demo?.play();
      }
    }
  },
  { threshold: 0.25 },
);

mocks.forEach((mock) => observer.observe(mock));

// ============================================================================
// Step navigation and the scripted demo
// ============================================================================

const steps = Array.from(document.querySelectorAll<HTMLElement>(".step"));

/**
 * Clicking a step's window moves on to the next step. The buttons below each
 * window do the same thing for keyboard users and make the affordance visible.
 */
function scrollToNextStep(origin: HTMLElement): void {
  const step = origin.closest<HTMLElement>(".step");
  const index = step === null ? -1 : steps.indexOf(step);
  steps[index + 1]?.scrollIntoView({ behavior: "smooth", block: "center" });
}

document.querySelectorAll<HTMLElement>("[data-advance]").forEach((target) => {
  target.addEventListener("click", (event) => {
    // The extensions menu holds a real store link; that click wins.
    if ((event.target as HTMLElement).closest("a")) return;
    scrollToNextStep(target);
  });
});

document.querySelectorAll<HTMLElement>("[data-demo-query]").forEach((button) => {
  button.addEventListener("click", () => {
    demo?.run(button.dataset.demoQuery ?? "");
  });
});

// ============================================================================
// Current shortcut
// ============================================================================

/**
 * Shows the shortcut the browser actually assigned. The manifest only carries
 * a suggestion, and Chrome drops it silently when something else already owns
 * the combination.
 */
async function showCurrentShortcut(): Promise<void> {
  const target = document.querySelector<HTMLElement>("[data-shortcut-value]");
  if (!target) return;

  const render = (text: string): void => {
    target.replaceChildren(document.createTextNode(text));
  };

  try {
    const commands = await browser.commands.getAll();
    const command = commands.find(
      (entry) =>
        entry.name === "_execute_action" ||
        entry.name === "_execute_browser_action",
    );
    const shortcut = command?.shortcut ?? "";
    if (!shortcut) {
      render("未設定");
      return;
    }

    target.replaceChildren(
      ...shortcutKeyParts(shortcut).map((part) => {
        const cap = document.createElement("kbd");
        cap.textContent = part;
        return cap;
      }),
    );
  } catch {
    render("未設定");
  }
}

void showCurrentShortcut();
window.addEventListener("focus", () => void showCurrentShortcut());

// ============================================================================
// Closing the guide
// ============================================================================

/**
 * The guide opens in its own tab, which `window.close()` is not allowed to
 * close; removing the tab through the tabs API always works.
 */
async function closeOnboarding(): Promise<void> {
  try {
    const tab = await browser.tabs.getCurrent();
    if (tab?.id !== undefined) {
      await browser.tabs.remove(tab.id);
      return;
    }
  } catch (error) {
    console.error("[ChineseFind] Failed to close the guide tab", error);
  }
  window.close();
}

document
  .getElementById("open-settings")
  ?.addEventListener("click", openOptionsWindow);
document
  .getElementById("finish")
  ?.addEventListener("click", () => void closeOnboarding());
document
  .getElementById("skip")
  ?.addEventListener("click", () => void closeOnboarding());

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") void closeOnboarding();
});
