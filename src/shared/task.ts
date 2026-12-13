/**
 * @fileoverview Event-loop scheduling that keeps working while the page is in
 * the background.
 *
 * A background tab throttles `setTimeout` to roughly one notification per
 * second (Firefox and Chrome both do this). The search yields every few
 * milliseconds of work so the page stays responsive; if each of those yields
 * waited a second, a page that needs one second of CPU would take minutes.
 * That is exactly what happened on Firefox Android: the extension panel makes
 * the page hidden, the search crawled, and the popup timed out before the
 * first result arrived.
 *
 * `MessageChannel` delivers a task without going through the timer queue, so
 * it is not subject to that clamp. Browsers without it fall back to a timer,
 * which is still correct on a visible page.
 */

/** Resolves on the next task, without waiting on a (throttled) timer. */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === "function") {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
      return;
    }
    setTimeout(resolve, 0);
  });
}

/** Runs `callback` on the next task, without waiting on a timer. */
export function scheduleTask(callback: () => void): void {
  if (typeof MessageChannel === "function") {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      callback();
    };
    channel.port2.postMessage(null);
    return;
  }
  setTimeout(callback, 0);
}
