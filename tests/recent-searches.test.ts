/**
 * @fileoverview The recent-search block the popup and the side panel share.
 *
 * The two surfaces used to render this block from separate copies, and the
 * copies drifted: only the popup could empty the list in one go. The tests
 * pin the control both surfaces now get from the one component.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRecentSearches } from "../src/shared/recent-searches";

const HISTORY_KEY = "chineseFindRecentSearches";

let store: Record<string, unknown> = {};

beforeEach(() => {
  store = {};
  document.body.replaceChildren();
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

function seed(...queries: string[]): void {
  store[HISTORY_KEY] = queries.map((query, index) => ({
    query,
    createdAt: index,
  }));
}

function mount(overrides: Partial<Parameters<typeof createRecentSearches>[0]> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const selected: string[] = [];
  const view = createRecentSearches({
    host,
    isIdle: () => true,
    onSelect: (query) => selected.push(query),
    ...overrides,
  });
  return { host, view, selected };
}

const queries = (host: HTMLElement): string[] =>
  [...host.querySelectorAll(".recent-query")].map(
    (button) => button.textContent ?? "",
  );

describe("the recent-search block", () => {
  it("renders the popup's 清除 control and one chip per entry", async () => {
    seed("線", "兔子");
    const { host, view } = mount();

    await view.refresh();

    expect(host.hidden).toBe(false);
    expect(host.querySelector(".recent-header span")?.textContent).toBe(
      "最近搜尋",
    );
    const clear = host.querySelector(".recent-clear");
    expect(clear?.textContent).toBe("清除");
    expect(clear?.getAttribute("aria-label")).toBe("清除搜尋紀錄");
    expect(queries(host)).toEqual(["線", "兔子"]);
  });

  it("reports the chip that was chosen", async () => {
    seed("線", "兔子");
    const { host, view, selected } = mount();
    await view.refresh();

    host.querySelectorAll<HTMLButtonElement>(".recent-query")[1]?.click();

    expect(selected).toEqual(["兔子"]);
  });

  it("deletes one entry and leaves the others in place", async () => {
    seed("線", "兔子");
    const { host, view } = mount();
    await view.refresh();

    host.querySelectorAll<HTMLButtonElement>(".recent-remove")[0]?.click();

    await vi.waitFor(() => expect(queries(host)).toEqual(["兔子"]));
    expect(store[HISTORY_KEY]).toEqual([{ query: "兔子", createdAt: 1 }]);
  });

  it("empties the whole list from the 清除 control", async () => {
    seed("線", "兔子");
    const { host, view } = mount();
    await view.refresh();

    host.querySelector<HTMLButtonElement>(".recent-clear")?.click();

    await vi.waitFor(() => expect(host.hidden).toBe(true));
    expect(store[HISTORY_KEY]).toBeUndefined();
    expect(host.querySelector(".recent-searches")).toBeNull();
  });

  it("stays hidden while the surface is showing something else", async () => {
    seed("線");
    const { host, view } = mount({ isIdle: () => false });

    await view.refresh();

    expect(host.hidden).toBe(true);
    expect(host.querySelector(".recent-searches")).toBeNull();
  });
});
