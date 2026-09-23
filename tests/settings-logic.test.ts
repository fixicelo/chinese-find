import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  colorSettingInk,
  DEFAULT_SETTINGS,
  getSettings,
  updateSettings,
} from "../src/shared/settings-logic";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type StorageMock = {
  sync: {
    get: (key: string) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
  };
  onChanged: {
    addListener: ReturnType<typeof vi.fn>;
    removeListener: ReturnType<typeof vi.fn>;
  };
};

function installStorage(): StorageMock {
  const store: Record<string, unknown> = {};
  const storage: StorageMock = {
    sync: {
      get: vi.fn(async (key: string) => {
        await wait(10);
        return { [key]: store[key] };
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        await wait(5);
        Object.assign(store, items);
      }),
    },
    onChanged: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
  };
  (globalThis as any).browser.storage = storage;
  return storage;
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
