import { Menu, type Target } from "../types/messaging";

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
