/**
 * @fileoverview The search relies on yields that keep working in a background
 * tab; background tabs clamp timers to about one second.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { scheduleTask, yieldToEventLoop } from "../src/shared/task";

describe("background-safe scheduling", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("yields without waiting on a timer", async () => {
    vi.useFakeTimers();
    // If this fell back to setTimeout, the promise would never settle: fake
    // timers are installed and nothing advances them.
    await expect(yieldToEventLoop()).resolves.toBeUndefined();
  });

  it("runs a scheduled task without waiting on a timer", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const done = new Promise<void>((resolve) => {
      scheduleTask(() => {
        order.push("task");
        resolve();
      });
    });
    order.push("scheduled");
    await done;
    expect(order).toEqual(["scheduled", "task"]);
  });
});
