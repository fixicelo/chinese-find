import { beforeEach, describe, expect, it, vi } from "vitest";
import {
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
