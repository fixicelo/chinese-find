/**
 * @fileoverview Step 3's live popup demo.
 *
 * It mounts the shipped popup and runs the real variant search over the mocked
 * page. The page it searches is the whole window, not only the demo article:
 * the guide's instruction sits inside the window as page copy, and a 線 there
 * that stayed bare while the one beside it lit up is exactly what looked wrong.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mountPopupDemo } from "../src/entrypoints/onboarding/demo-search";

beforeAll(() => {
  // The demo reads and subscribes to the saved settings.
  vi.stubGlobal("browser", {
    runtime: { getURL: (path: string) => `chrome-extension://test${path}` },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      sync: { get: async () => ({}) },
      onChanged: { addListener: () => {}, removeListener: () => {} },
    },
    windows: { create: async () => undefined },
  });
});

beforeEach(() => {
  document.body.innerHTML = "";
});

/** The window the guide mounts the popup into. */
function mockPage(): { page: HTMLElement; host: HTMLElement } {
  const page = document.createElement("div");
  page.className = "browser-view";
  page.innerHTML = `
    <div class="mock-page-text">
      <p>在搜尋框輸入「線」試試。</p>
      <button type="button" data-demo-query="線">示範「線」</button>
    </div>
    <article class="mock-article">
      <h3 class="mock-article-title">異體字</h3>
      <p>這是一條線，也可以寫成「綫」。</p>
    </article>
    <div class="popup-mock"></div>`;
  document.body.append(page);
  const host = page.querySelector<HTMLElement>(".popup-mock");
  if (host === null) throw new Error("missing popup host");
  return { page, host };
}

const marksOf = (page: HTMLElement): (string | null)[] =>
  [...page.querySelectorAll("mark.hit")].map((mark) => mark.textContent);

describe("the guide's live search demo", () => {
  it("searches the whole mocked page, not just the article", async () => {
    const { page, host } = mockPage();
    const demo = mountPopupDemo(host, page);
    expect(demo).not.toBeNull();

    demo?.run("線");

    await vi.waitFor(() => expect(marksOf(page).length).toBe(4));
    // The instruction's 線, the demo button's 線, then the article's 線 and 綫 —
    // in reading order, all answering the query 線.
    expect(marksOf(page)).toEqual(["線", "線", "線", "綫"]);
  });

  it("leaves the popup's own hint text out of the page search", async () => {
    const { page, host } = mockPage();
    const demo = mountPopupDemo(host, page);
    expect(demo).not.toBeNull();

    demo?.run("線");
    await vi.waitFor(() => expect(marksOf(page).length).toBe(4));

    // The control inside the popup (the counter, hint, …) is not page content.
    const shadow = host.shadowRoot;
    expect(shadow?.querySelectorAll("mark.hit").length ?? 0).toBe(0);
  });
});
