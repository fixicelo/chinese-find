import { Menu, type Target } from "../types/messaging";

/** Opens the options page in a regular tab, the route Firefox Android has. */
async function openOptionsInTab(url: string): Promise<void> {
  try {
    await browser.tabs.create({ url, active: true });
  } catch {
    // Last resort: the browser's own options route.
    await browser.runtime.openOptionsPage();
  }
}

/**
 * Opens the options page in a window of its own, the way the popup and the
 * side panel do. Calling `openOptionsPage()` directly lands in Chrome's
 * cramped embedded view, so it is only the fallback.
 *
 * Firefox Android has no browser windows: the `windows` API is missing or
 * unusable there, and calling it without a guard throws synchronously, which
 * used to swallow the welcome page's 開啟設定 click. Use a tab there, as the
 * extension's own options entry does.
 */
export function openOptionsWindow(): void {
  const url = browser.runtime.getURL("/options.html");

  if (
    /Android/i.test(navigator.userAgent) ||
    typeof browser.windows?.create !== "function"
  ) {
    void openOptionsInTab(url);
    return;
  }

  try {
    void browser.windows
      .create({
        url,
        type: "popup",
        width: 1024,
        height: 768,
      })
      .catch(() => openOptionsInTab(url));
  } catch {
    void openOptionsInTab(url);
  }
}

/**
 * Splits a shortcut from `browser.commands` into display labels, e.g.
 * "Alt+Shift+F" becomes ["⌥", "⇧", "F"] on macOS.
 */
export function shortcutKeyParts(raw: string): string[] {
  const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  const labels: Record<string, string> = {
    Command: "⌘",
    MacCtrl: "⌃",
    Ctrl: isMac ? "⌘" : "Ctrl",
    Alt: isMac ? "⌥" : "Alt",
    Shift: isMac ? "⇧" : "Shift",
  };

  return raw.split("+").map((part) => labels[part] ?? part);
}

/** Formats a shortcut from `browser.commands` as one display string. */
export function formatShortcutKey(raw: string): string {
  const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  return shortcutKeyParts(raw).join(isMac ? "" : "+");
}

export type Debounced<Args extends unknown[]> = ((
  ...args: Args
) => void) & {
  /** Cancels a pending invocation without calling `fn`. */
  cancel: () => void;
  /** Calls a pending invocation immediately, if one exists. */
  flush: () => void;
};

export function debounce<T extends unknown[]>(
  fn: (...args: T) => void,
  wait: number,
): Debounced<T> {
  let timeout: number | undefined;
  let lastArgs: T | undefined;

  const invoke = () => {
    timeout = undefined;
    if (lastArgs === undefined) return;
    const args = lastArgs;
    lastArgs = undefined;
    fn(...args);
  };

  const debounced = ((...args: T) => {
    lastArgs = args;
    clearTimeout(timeout);
    timeout = window.setTimeout(invoke, wait);
  }) as Debounced<T>;

  debounced.cancel = () => {
    clearTimeout(timeout);
    timeout = undefined;
    lastArgs = undefined;
  };

  debounced.flush = () => {
    if (timeout === undefined) return;
    clearTimeout(timeout);
    invoke();
  };

  return debounced;
}

export async function triggerPageConversion(tabId: number, target: Target) {
  await browser.tabs.sendMessage(tabId, {
    menu: Menu.ConvertPage,
    target,
  });
}
