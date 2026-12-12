import { beforeEach, describe, expect, it } from "vitest";
import {
  addSearchHistory,
  clearSearchHistory,
  getSearchHistory,
  removeSearchHistory,
} from "../src/shared/search-history";

let store: Record<string, unknown> = {};

beforeEach(() => {
  store = {};
  (globalThis as any).browser.storage = {
    local: {
      get: async (key: string) => ({ [key]: store[key] }),
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, items);
      },
      remove: async (key: string) => {
        delete store[key];
      },
    },
  };
});

describe("search history", () => {
  it("removes prefixes and keeps unique recent entries", async () => {
    await addSearchHistory("兔");
    await addSearchHistory("兔子");
    expect(await getSearchHistory()).toEqual([
      { query: "兔子", createdAt: expect.any(Number) },
    ]);
  });

  it("caps the list at five entries", async () => {
    for (const query of ["a", "b", "c", "d", "e", "f"]) {
      await addSearchHistory(query);
    }
    expect((await getSearchHistory()).map((entry) => entry.query)).toEqual([
      "f",
      "e",
      "d",
      "c",
      "b",
    ]);
  });

  it("can remove a single entry", async () => {
    await addSearchHistory("兔子");
    await addSearchHistory("繁體");
    await removeSearchHistory("兔子");
    expect(await getSearchHistory()).toEqual([
      { query: "繁體", createdAt: expect.any(Number) },
    ]);
  });

  it("can be cleared", async () => {
    await addSearchHistory("兔子");
    await clearSearchHistory();
    expect(await getSearchHistory()).toEqual([]);
  });

  it("keeps both entries when two writes overlap", async () => {
    await addSearchHistory("兔");
    // Both read the list before either write lands; without a write queue the
    // second write overwrites the first one's entry.
    await Promise.all([addSearchHistory("繁體"), addSearchHistory("簡體")]);

    expect((await getSearchHistory()).map((entry) => entry.query)).toEqual([
      "簡體",
      "繁體",
      "兔",
    ]);
  });
});
