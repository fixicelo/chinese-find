import { afterEach, describe, expect, it, vi } from "vitest";
import { debounce, openOptionsWindow } from "../src/shared/utils";

afterEach(() => {
  vi.useRealTimers();
});

describe("debounce", () => {
  it("can be cancelled before the wait elapses", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 100);

    debounced("value");
    debounced.cancel();
    vi.advanceTimersByTime(200);

    expect(fn).not.toHaveBeenCalled();
  });

  it("can be flushed immediately with the latest arguments", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounce(fn, 100);

    debounced("first");
    debounced("second");
    debounced.flush();

    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith("second");

    vi.advanceTimersByTime(200);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("openOptionsWindow", () => {
  const initialBrowser = (globalThis as { browser?: unknown }).browser;
  const DESKTOP_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:143.0) Gecko/20100101 Firefox/143.0";
  const ANDROID_UA =
    "Mozilla/5.0 (Android 14; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0";

  function stubBrowser({
    withWindows = true,
  }: { withWindows?: boolean } = {}) {
    const runtime = {
      getURL: (path: string) => `moz-extension://test${path}`,
      openOptionsPage: vi.fn(() => Promise.resolve()),
    };
    const tabs = { create: vi.fn(() => Promise.resolve({ id: 1 })) };
    const windows = { create: vi.fn(() => Promise.resolve({ id: 1 })) };
    vi.stubGlobal("browser", {
      runtime,
      tabs,
      ...(withWindows ? { windows } : {}),
    });
    return { runtime, tabs, windows };
  }

  afterEach(() => {
    vi.stubGlobal("browser", initialBrowser);
    vi.restoreAllMocks();
  });

  it("opens a tab on Firefox Android instead of asking for a window", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(ANDROID_UA);
    const { tabs, windows } = stubBrowser();

    openOptionsWindow();

    await vi.waitFor(() =>
      expect(tabs.create).toHaveBeenCalledWith({
        url: "moz-extension://test/options.html",
        active: true,
      }),
    );
    expect(windows.create).not.toHaveBeenCalled();
  });

  it("falls back to a tab when the browser has no windows API", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(DESKTOP_UA);
    const { tabs } = stubBrowser({ withWindows: false });

    openOptionsWindow();

    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalledTimes(1));
  });

  it("keeps the popup window on the desktop", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(DESKTOP_UA);
    const { tabs, windows } = stubBrowser();

    openOptionsWindow();

    await vi.waitFor(() => expect(windows.create).toHaveBeenCalledTimes(1));
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it("opens a tab when the popup window is refused", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(DESKTOP_UA);
    const { tabs, windows } = stubBrowser();
    windows.create.mockRejectedValue(new Error("no windows"));

    openOptionsWindow();

    await vi.waitFor(() => expect(tabs.create).toHaveBeenCalledTimes(1));
  });

  it("uses the browser's options route when a tab cannot be opened", async () => {
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(ANDROID_UA);
    const { runtime, tabs } = stubBrowser();
    tabs.create.mockRejectedValue(new Error("no tabs"));

    openOptionsWindow();

    await vi.waitFor(() =>
      expect(runtime.openOptionsPage).toHaveBeenCalledTimes(1),
    );
  });
});
