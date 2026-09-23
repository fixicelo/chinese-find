import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  colorSettingInk,
  DEFAULT_SETTINGS,
  getSettings,
  updateSettings,
} from "../src/shared/settings-logic";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type AreaMock = {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

type StorageMock = {
  /** Where settings live now. */
  local: AreaMock;
  /** Where they used to, so the move can be tested. */
  sync: AreaMock;
  onChanged: {
    addListener: ReturnType<typeof vi.fn>;
    removeListener: ReturnType<typeof vi.fn>;
  };
};

function makeArea(store: Record<string, unknown>, delay: number): AreaMock {
  return {
    get: vi.fn(async (key: string) => {
      await wait(delay);
      return { [key]: store[key] };
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      await wait(5);
      Object.assign(store, items);
    }),
  };
}

function installStorage(
  initial: { local?: Record<string, unknown>; sync?: Record<string, unknown> } = {},
): { storage: StorageMock; local: Record<string, unknown> } {
  const local: Record<string, unknown> = { ...initial.local };
  const sync: Record<string, unknown> = { ...initial.sync };
  const storage: StorageMock = {
    local: makeArea(local, 10),
    sync: makeArea(sync, 10),
    onChanged: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
  };
  (globalThis as any).browser.storage = storage;
  return { storage, local };
}

beforeEach(() => {
  installStorage();
});

describe("settings write serialization", () => {
  it("does not lose concurrent partial updates", async () => {
    await Promise.all([
      updateSettings({ matchCase: true }),
      updateSettings({ multiTerm: false }),
    ]);

    const settings = await getSettings();
    expect(settings.matchCase).toBe(true);
    expect(settings.multiTerm).toBe(false);
  });
});

describe("colorSettingInk", () => {
  it("forces black text on an opaque light highlight, like the browser", () => {
    expect(colorSettingInk({ hex: "#ffff00", alpha: 1 })).toBe("#000");
    expect(colorSettingInk({ hex: "#ff9632", alpha: 1 })).toBe("#000");
    expect(colorSettingInk(DEFAULT_SETTINGS.currentHighlight)).toBe("#000");
  });

  it("uses white text on an opaque dark highlight", () => {
    expect(colorSettingInk({ hex: "#1e3a8a", alpha: 1 })).toBe("#fff");
    expect(colorSettingInk({ hex: "#000000", alpha: 1 })).toBe("#fff");
  });

  it("leaves the page's text color alone when the highlight is translucent", () => {
    expect(colorSettingInk({ hex: "#ffff00", alpha: 0.5 })).toBeNull();
    expect(colorSettingInk({ hex: "#1e3a8a", alpha: 0.95 })).toBeNull();
  });
});

describe("default highlight colors", () => {
  it("uses Chromium's own find-in-page pair, opaque", () => {
    expect(DEFAULT_SETTINGS.matchHighlights[0]).toEqual({
      hex: "#ffff00",
      alpha: 1,
    });
    expect(DEFAULT_SETTINGS.currentHighlight).toEqual({
      hex: "#ff9632",
      alpha: 1,
    });
  });
});

describe("settings storage", () => {
  it("keeps settings on this device", async () => {
    const { storage, local } = installStorage();

    await updateSettings({ matchCase: true });

    expect(storage.local.set).toHaveBeenCalled();
    expect(storage.sync.set).not.toHaveBeenCalled();
    expect((local.chineseFindSettings as { matchCase: boolean }).matchCase).toBe(
      true,
    );
  });

  it("moves settings that were previously synchronised", async () => {
    const { storage, local } = installStorage({
      sync: { chineseFindSettings: { matchCase: true, multiTerm: false } },
    });

    const settings = await getSettings();

    expect(settings.matchCase).toBe(true);
    expect(settings.multiTerm).toBe(false);
    // Read once from sync, then kept locally so the next read finds it here.
    expect(storage.sync.get).toHaveBeenCalledTimes(1);
    expect(local.chineseFindSettings).toBeDefined();
  });

  it("does not look at sync once local settings exist", async () => {
    const { storage } = installStorage({
      local: { chineseFindSettings: { matchCase: true } },
      sync: { chineseFindSettings: { matchCase: false } },
    });

    expect((await getSettings()).matchCase).toBe(true);
    expect(storage.sync.get).not.toHaveBeenCalled();
  });
});
