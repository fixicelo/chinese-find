/**
 * @fileoverview The side panel's result row, which the first-run guide also
 * renders. It has to mark exactly the runs the search reported: the snippet is
 * a window around one hit, so it can hold the same word in other written forms
 * (線/綫/线), and it can hold the same form twice.
 */

import { describe, expect, it } from "vitest";
import { createResultItem } from "../src/entrypoints/sidepanel/result-item";
import type {
  SearchResultItem,
  SnippetHighlight,
} from "../src/types/messaging";

function makeItem(overrides: Partial<SearchResultItem> = {}): SearchResultItem {
  return {
    index: 0,
    snippet: "",
    text: "",
    term: 0,
    highlights: [],
    color: "rgba(255, 255, 0, 1)",
    ink: "#000",
    ...overrides,
  };
}

const markTexts = (element: HTMLElement): string[] =>
  [...element.querySelectorAll("mark")].map((mark) => mark.textContent ?? "");

describe("the result row", () => {
  it("marks the run the search reported, not the first similar text", () => {
    const snippet = "甲線乙線丙";
    const row = createResultItem({
      item: makeItem({
        snippet,
        text: "線",
        // The second 線, at offset 3.
        highlights: [{ start: 3, end: 4 }],
      }),
      isCurrent: false,
    });

    expect(markTexts(row)).toEqual(["線"]);
    // The text before the mark proves which of the two was marked.
    const mark = row.querySelector("mark");
    expect(mark?.previousSibling?.textContent).toBe("甲線乙");
    expect(row.textContent).toBe(snippet);
  });

  it("marks every form the search matched in the snippet", () => {
    const snippet = "同一個字有「線」、「綫」與「线」三種寫法。";
    const row = createResultItem({
      item: makeItem({
        snippet,
        text: "线",
        highlights: [
          { start: snippet.indexOf("線"), end: snippet.indexOf("線") + 1 },
          { start: snippet.indexOf("綫"), end: snippet.indexOf("綫") + 1 },
          { start: snippet.indexOf("线"), end: snippet.indexOf("线") + 1 },
        ],
      }),
      isCurrent: false,
    });

    expect(markTexts(row)).toEqual(["線", "綫", "线"]);
    expect(row.textContent).toBe(snippet);
  });

  it("leaves a snippet with nothing to mark as plain text", () => {
    const snippet = "沒有任何符合的片段。";
    const row = createResultItem({
      item: makeItem({ snippet, text: "線" }),
      isCurrent: false,
    });

    expect(markTexts(row)).toEqual([]);
    expect(row.textContent).toBe(snippet);
  });

  it("falls back to the hit for results from an older content script", () => {
    // A tab that has not been reloaded since the extension updated still sends
    // results without `highlights`; the row must not lose its mark over that.
    const item = makeItem({ snippet: "沿著海岸線往北走。", text: "線" });
    delete (item as { highlights?: SnippetHighlight[] }).highlights;

    const row = createResultItem({ item, isCurrent: false });

    expect(markTexts(row)).toEqual(["線"]);
    expect(row.textContent).toBe("沿著海岸線往北走。");
  });

  it("shows a placeholder for a blank snippet", () => {
    const row = createResultItem({
      item: makeItem({ snippet: "   ", highlights: [] }),
      isCurrent: false,
    });

    expect(markTexts(row)).toEqual([]);
    expect(row.textContent).toBe("(空白)");
  });

  it("marks the current row for assistive technology", () => {
    const row = createResultItem({
      item: makeItem({ snippet: "線", highlights: [{ start: 0, end: 1 }] }),
      isCurrent: true,
    });

    expect(row.querySelector("button")?.getAttribute("aria-current")).toBe(
      "true",
    );
  });

  it("paints the mark with the row's colour and ink", () => {
    const row = createResultItem({
      item: makeItem({
        snippet: "綫",
        text: "綫",
        highlights: [{ start: 0, end: 1 }],
        color: "rgba(255, 255, 0, 1)",
        ink: "#000",
      }),
      isCurrent: false,
    });

    const mark = row.querySelector("mark") as HTMLElement | null;
    expect(mark).not.toBeNull();
    // jsdom serialises an opaque alpha away; compare through the DOM, which
    // normalises it the same way.
    const probe = document.createElement("span");
    probe.style.backgroundColor = "rgba(255, 255, 0, 1)";
    expect(mark?.style.backgroundColor).toBe(probe.style.backgroundColor);
    expect(mark?.style.color).toBe("rgb(0, 0, 0)");
  });
});
