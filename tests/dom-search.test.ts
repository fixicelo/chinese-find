/**
 * @fileoverview Core search engine tests: variant-aware matching,
 * cross-node blocks, shadow DOM traversal, multi-term search, offsets,
 * caching, capping and cancellation.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_MATCHES,
  performSearch,
  type SearchMatch,
  type SearchOptions,
} from "../src/entrypoints/content/dom-search";

const defaultOptions: SearchOptions = {
  matchCase: false,
  exactMatch: false,
};

async function search(
  keywords: string | string[],
  options: Partial<SearchOptions> = {},
): Promise<SearchMatch[]> {
  return performSearch(Array.isArray(keywords) ? keywords : [keywords], {
    ...defaultOptions,
    ...options,
  });
}

function texts(matches: SearchMatch[]): string[] {
  return matches.map((m) => m.range.toString());
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("variant-aware matching", () => {
  it("finds Traditional text with a Simplified keyword", async () => {
    document.body.innerHTML = "<p>支援頁面搜尋</p>";
    expect(texts(await search("搜寻"))).toEqual(["搜尋"]);
  });

  it("finds Simplified text with a Traditional keyword", async () => {
    document.body.innerHTML = "<p>简体转换测试</p>";
    expect(texts(await search("轉換"))).toEqual(["转换"]);
  });

  it("handles non-idempotent conversion chains (機→机→几)", async () => {
    document.body.innerHTML = "<p>飛機起飛</p>";
    expect(texts(await search("飞机"))).toEqual(["飛機"]);
  });

  it("folds cyclic variants symmetrically", async () => {
    const pairs = [
      ["誖", "悖"],
      ["悖", "誖"],
    ] as const;
    for (const [needle, haystack] of pairs) {
      document.body.innerHTML = `<p>${haystack}</p>`;
      expect(texts(await search(needle))).toEqual([haystack]);
    }
  });

  it("covers Traditional-only simplified variants", async () => {
    const pairs = [
      ["岡", "岗"],
      ["岗", "岡"],
      ["間", "闲"],
      ["闲", "間"],
      ["伕", "夫"],
      ["夫", "伕"],
      ["揹", "背"],
      ["背", "揹"],
    ] as const;
    for (const [needle, haystack] of pairs) {
      document.body.innerHTML = `<p>${haystack}</p>`;
      expect(texts(await search(needle))).toEqual([haystack]);
    }
  });

  it("does not merge unrelated characters", async () => {
    document.body.innerHTML = "<p>网</p>";
    expect(await search("岡")).toEqual([]);
    document.body.innerHTML = "<p>岡</p>";
    expect(await search("网")).toEqual([]);
  });

  it("matches case-insensitively by default", async () => {
    document.body.innerHTML = "<p>Hello World</p>";
    expect(texts(await search("hello"))).toEqual(["Hello"]);
  });
});

describe("cross-node matching", () => {
  it("matches across inline elements", async () => {
    document.body.innerHTML = "<p>智慧<b>中</b>文</p>";
    expect(texts(await search("慧中文"))).toEqual(["慧中文"]);
  });

  it("matches variants across inline boundaries", async () => {
    document.body.innerHTML = "<p>繁<b>體</b>字</p>";
    expect(texts(await search("繁体字"))).toEqual(["繁體字"]);
  });

  it("produces Ranges with correct text-node boundaries", async () => {
    document.body.innerHTML = "<p>智慧<b>中</b>文</p>";
    const [match] = await search("慧中文");
    expect(match).toBeDefined();
    if (match === undefined) return;
    expect(match.range.startContainer.nodeType).toBe(Node.TEXT_NODE);
    expect(match.range.startOffset).toBe(1);
    expect(match.range.endContainer.textContent).toBe("文");
    expect(match.range.endOffset).toBe(1);
  });

  it("keeps whitespace nodes between inline elements contiguous", async () => {
    document.body.innerHTML = "<p>智<span>慧</span> <span>搜</span>尋</p>";
    expect(texts(await search("慧 搜"))).toEqual(["慧 搜"]);
  });
});

describe("block boundaries", () => {
  it("does not match across block elements", async () => {
    document.body.innerHTML = "<p>智慧</p><p>中文</p>";
    expect(await search("慧中")).toEqual([]);
  });

  it("does not match across <br>", async () => {
    document.body.innerHTML = "<p>智慧<br>中文</p>";
    expect(await search("慧中")).toEqual([]);
  });
});

describe("search options", () => {
  it("respects matchCase", async () => {
    document.body.innerHTML = "<p>Hello hello</p>";
    expect(texts(await search("hello", { matchCase: true }))).toEqual([
      "hello",
    ]);
  });

  it("folds full-width Latin and digits into their half-width forms", async () => {
    document.body.innerHTML = "<p>Ｈｅｌｌｏ</p><p>２０２６</p>";
    expect(texts(await search("hello"))).toEqual(["Ｈｅｌｌｏ"]);
    expect(texts(await search("2026"))).toEqual(["２０２６"]);

    // The query is folded too, so full-width typing finds half-width text.
    document.body.innerHTML = "<p>Hello</p><p>2026</p>";
    expect(texts(await search("Ｈｅｌｌｏ"))).toEqual(["Hello"]);
    expect(texts(await search("２０２６"))).toEqual(["2026"]);
  });

  it("disables variant folding in exactMatch mode", async () => {
    document.body.innerHTML = "<p>搜尋 搜寻</p>";
    expect(texts(await search("搜寻", { exactMatch: true }))).toEqual([
      "搜寻",
    ]);
  });
});

describe("offset safety", () => {
  it("survives length-changing case folds (İ → i̇)", async () => {
    document.body.innerHTML = "<p>İstanbul kebab</p>";
    expect(texts(await search("kebab"))).toEqual(["kebab"]);
  });
});

describe("skipped content", () => {
  it("ignores script/style subtrees", async () => {
    document.body.innerHTML = "<script>abc</script><p>abc</p>";
    expect(texts(await search("abc"))).toEqual(["abc"]);
  });

  it("returns nothing for blank keywords", async () => {
    document.body.innerHTML = "<p>abc</p>";
    expect(await search("   ")).toEqual([]);
  });
});

describe("fold cache", () => {
  it("returns identical results across repeated searches", async () => {
    document.body.innerHTML = "<p>繁體字與简体字混排，繁體字again</p>";
    const first = texts(await search("繁体字"));
    const second = texts(await search("繁体字"));
    expect(first).toEqual(["繁體字", "繁體字"]);
    expect(second).toEqual(first);
    expect(texts(await search("簡體字"))).toEqual(["简体字"]);
  });
});

describe("limits and cancellation", () => {
  it("caps results at MAX_MATCHES", async () => {
    document.body.innerHTML = `<p>${"x ".repeat(MAX_MATCHES + 500)}</p>`;
    const matches = await search("x");
    expect(matches.length).toBe(MAX_MATCHES);
  });

  it("reports a capped search when the walk stopped early", async () => {
    document.body.innerHTML = `<p>${"x ".repeat(MAX_MATCHES + 500)}</p>`;
    const stats = { capped: false, terms: 0, requestedTerms: 0, candidateHits: 0 };
    const matches = await performSearch(
      ["x"],
      defaultOptions,
      () => false,
      undefined,
      stats,
    );

    expect(matches.length).toBe(MAX_MATCHES);
    expect(stats.capped).toBe(true);
    expect(stats.terms).toBe(1);
    expect(stats.requestedTerms).toBe(1);
  });

  it("does not report a cap when the whole page was searched", async () => {
    document.body.innerHTML = "<p>x x</p>";
    const stats = { capped: false, terms: 0, requestedTerms: 0, candidateHits: 0 };
    await performSearch(["x"], defaultOptions, () => false, undefined, stats);

    expect(stats.capped).toBe(false);
  });

  it("does not report a cap when the last match lands exactly on the limit", async () => {
    document.body.innerHTML = `<p>${"x ".repeat(MAX_MATCHES)}</p>`;
    const stats = { capped: false, terms: 0, requestedTerms: 0, candidateHits: 0 };
    const matches = await performSearch(
      ["x"],
      defaultOptions,
      () => false,
      undefined,
      stats,
    );

    expect(matches.length).toBe(MAX_MATCHES);
    expect(stats.capped).toBe(false);
  });

  it("reports how many distinct terms were requested and searched", async () => {
    document.body.innerHTML = "<p>一二三四五六</p>";
    const stats = { capped: false, terms: 0, requestedTerms: 0, candidateHits: 0 };
    await performSearch(
      ["一", "二", "三", "四", "五", "六"],
      defaultOptions,
      () => false,
      undefined,
      stats,
    );

    expect(stats.requestedTerms).toBe(6);
    expect(stats.terms).toBe(5);
  });

  it("does not let hidden matches consume the visible cap", async () => {
    document.body.innerHTML =
      `<div style="display:none">${"x ".repeat(MAX_MATCHES + 100)}</div>` +
      "<p>x</p>";
    expect(texts(await search("x"))).toEqual(["x"]);
  });

  it("ignores CSS-hidden text when the layout engine reports a box", async () => {
    document.body.innerHTML =
      '<div style="display:none"><p>needle</p></div>' +
      '<div style="visibility:hidden"><p>needle</p></div>' +
      '<div style="opacity:0"><p>needle</p></div>' +
      "<p>needle</p>";
    expect(texts(await search("needle"))).toEqual(["needle"]);
  });

  it("ignores fully clipped text", async () => {
    document.body.innerHTML =
      '<p style="position:absolute; clip:rect(0px,0px,0px,0px)">needle</p>';
    expect(texts(await search("needle"))).toEqual([]);
  });

  it("finds normal-sized boxes outside the current viewport", async () => {
    const originalGetClientRects = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function getClientRects(): DOMRectList {
      const rect = new DOMRect(0, 5000, 100, 20);
      const list = [rect] as unknown as DOMRectList;
      (list as unknown as { item: (i: number) => DOMRect | null }).item = (
        i: number,
      ) => (i === 0 ? rect : null);
      return list;
    };

    try {
      document.body.innerHTML = "<p>needle</p>";
      expect(texts(await search("needle"))).toEqual(["needle"]);
    } finally {
      Range.prototype.getClientRects = originalGetClientRects;
    }
  });

  it("stops early when cancelled", async () => {
    document.body.innerHTML = Array.from(
      { length: 2000 },
      (_, i) => `<p>段落${i} 智慧搜尋內容測試</p>`,
    ).join("");
    const matches = await performSearch(["搜尋"], defaultOptions, () => true);
    expect(matches.length).toBeLessThan(2000);
  });
});

describe("shadow DOM", () => {
  it("finds variant text inside an open shadow root", async () => {
    document.body.innerHTML = "<div id='host'></div>";
    const shadow = document
      .getElementById("host")!
      .attachShadow({ mode: "open" });
    shadow.innerHTML = "<p>影子裡的繁體字內容</p>";
    expect(texts(await search("繁体字"))).toEqual(["繁體字"]);
  });

  it("descends into nested shadow roots", async () => {
    document.body.innerHTML = "<div id='outer'></div>";
    const outer = document
      .getElementById("outer")!
      .attachShadow({ mode: "open" });
    outer.innerHTML = "<div id='inner'></div>";
    const inner = outer
      .getElementById("inner")!
      .attachShadow({ mode: "open" });
    inner.innerHTML = "<span>深層搜尋目標</span>";
    expect(texts(await search("搜寻目标"))).toEqual(["搜尋目標"]);
  });

  it("treats shadow boundaries as block breaks", async () => {
    document.body.innerHTML = "<p>前綴<span id='host'></span>後綴</p>";
    const shadow = document
      .getElementById("host")!
      .attachShadow({ mode: "open" });
    shadow.innerHTML = "中段";
    expect(await search("前綴中段")).toEqual([]);
    expect(await search("中段後綴")).toEqual([]);
    expect((await search("中段")).length).toBe(1);
    expect((await search("前綴")).length).toBe(1);
  });

  it("reports discovered shadow roots", async () => {
    document.body.innerHTML = "<div id='a'></div><div id='b'></div>";
    document.getElementById("a")!.attachShadow({ mode: "open" }).innerHTML =
      "<p>甲內容</p>";
    document.getElementById("b")!.attachShadow({ mode: "open" }).innerHTML =
      "<p>乙內容</p>";
    const roots = new Set<ShadowRoot>();
    await performSearch(
      ["內容"],
      defaultOptions,
      () => false,
      (root) => roots.add(root),
    );
    expect(roots.size).toBe(2);
  });
});

describe("multi-term search", () => {
  it("tags matches with their term index in document order", async () => {
    document.body.innerHTML = "<p>看繁體也看简体還有English</p>";
    const matches = await search(["繁体", "簡體", "english"]);
    expect(texts(matches)).toEqual(["繁體", "简体", "English"]);
    expect(matches.map((m) => m.term)).toEqual([0, 1, 2]);
  });

  it("interleaves terms by document position", async () => {
    document.body.innerHTML = "<p>甲乙甲乙甲</p>";
    const matches = await search(["甲", "乙"]);
    expect(matches.map((m) => `${m.range.toString()}${m.term}`)).toEqual([
      "甲0",
      "乙1",
      "甲0",
      "乙1",
      "甲0",
    ]);
  });

  it("drops duplicate and empty terms", async () => {
    document.body.innerHTML = "<p>甲甲</p>";
    const matches = await search(["甲", "甲", "  ", ""]);
    expect(matches.length).toBe(2);
    expect(matches.every((m) => m.term === 0)).toBe(true);
  });
});

describe("snippet highlights", () => {
  /** The text each highlight covers, for one match. */
  const highlighted = (match: SearchMatch): string[] =>
    match.highlights.map((h) => match.snippet.slice(h.start, h.end));

  it("covers every written form of the term in the snippet", async () => {
    document.body.innerHTML = "<p>線和綫是同一個字。</p>";
    const matches = await search("線");
    expect(texts(matches)).toEqual(["線", "綫"]);
    // Each row's snippet window holds both forms, so both are reported — a row
    // that marked only its own hit would leave the other form bare.
    for (const match of matches) expect(highlighted(match)).toEqual(["線", "綫"]);
  });

  it("carries the offsets into the snippet, not the block", async () => {
    document.body.innerHTML = "<p>一二三線四五線六七八九十</p>";
    const [first] = await search("線");
    expect(first).toBeDefined();
    if (first === undefined) return;
    const [highlight] = first.highlights;
    expect(highlight).toBeDefined();
    if (highlight === undefined) return;
    expect(first.snippet.slice(highlight.start, highlight.end)).toBe("線");
    expect(highlight.start).toBe(first.snippet.indexOf("線"));
  });

  it("leaves other terms' matches out of a row's highlights", async () => {
    document.body.innerHTML = "<p>音樂與電影</p>";
    const matches = await search(["音樂", "電影"]);
    expect(matches.map((m) => m.term)).toEqual([0, 1]);
    for (const match of matches) {
      expect(highlighted(match)).toEqual([match.range.toString()]);
    }
  });

  it("ignores matches beyond the snippet window", async () => {
    const filler = "字".repeat(40);
    document.body.innerHTML = `<p>線${filler}線</p>`;
    const matches = await search("線");
    // The hits are further apart than a snippet reaches either way, so each
    // window holds only the hit it was built around.
    expect(matches.length).toBe(2);
    for (const match of matches) expect(highlighted(match)).toEqual(["線"]);
  });
});

describe("same-origin frames", () => {
  /** jsdom gives each frame realm a Range without the layout stub. */
  function patchFrameRangeRects(doc: Document): void {
    const frameRange = (doc.defaultView as { Range?: typeof Range } | null)
      ?.Range;
    if (frameRange) {
      frameRange.prototype.getClientRects = Range.prototype.getClientRects;
    }
  }

  function addFrame(html: string): { frame: HTMLIFrameElement; doc: Document } {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (!doc) throw new Error("jsdom did not expose the frame document");
    patchFrameRangeRects(doc);
    doc.body.innerHTML = html;
    return { frame, doc };
  }

  it("finds text inside a same-origin iframe", async () => {
    document.body.innerHTML = "<p>外層頁面</p>";
    const { frame, doc } = addFrame("<p>內層的線索</p>");
    const matches = await search("綫");
    expect(texts(matches)).toEqual(["線"]);
    expect(matches[0]?.range.startContainer.ownerDocument).toBe(doc);
    expect(frame.contentDocument).toBe(doc);
  });

  it("walks nested same-origin frames in document order", async () => {
    document.body.innerHTML = "<p>甲</p>";
    const outer = addFrame("<p>乙</p>");
    const inner = outer.doc.createElement("iframe");
    outer.doc.body.appendChild(inner);
    const innerDoc = inner.contentDocument;
    if (!innerDoc) throw new Error("jsdom did not expose the nested frame");
    patchFrameRangeRects(innerDoc);
    innerDoc.body.innerHTML = "<p>丙</p>";
    expect(texts(await search(["甲", "乙", "丙"]))).toEqual(["甲", "乙", "丙"]);
  });

  it("ignores text in a display:none frame", async () => {
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.body.appendChild(frame);
    if (!frame.contentDocument) throw new Error("missing frame document");
    patchFrameRangeRects(frame.contentDocument);
    frame.contentDocument.body.innerHTML = "<p>隱藏的線索</p>";
    expect(await search("線索")).toEqual([]);
  });

  it("does not walk frames the page cannot access", async () => {
    document.body.innerHTML = "<p>外層</p>";
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    Object.defineProperty(frame, "contentDocument", {
      configurable: true,
      get: () => null,
    });
    expect(texts(await search("外層"))).toEqual(["外層"]);
  });
});

describe("style lookups", () => {
  it("resolves a shared ancestor's style once per search", async () => {
    document.body.innerHTML = `<div><p>${"x ".repeat(20)}</p></div>`;
    const spy = vi.spyOn(window, "getComputedStyle");
    try {
      await search("x");
      const bodyCalls = spy.mock.calls.filter(
        ([element]) => element === document.body,
      ).length;
      expect(bodyCalls).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("whitespace folding", () => {
  it("matches a phrase across a line break", async () => {
    document.body.innerHTML = "<p>hello\n      world</p>";
    const matches = await search("hello world");

    expect(matches.length).toBe(1);
    expect(matches[0]?.range.toString()).toBe("hello\n      world");
  });

  it("folds a run of spaces in the page", async () => {
    document.body.innerHTML = "<p>hello  world</p>";

    expect(texts(await search("hello world"))).toEqual(["hello  world"]);
  });

  it("keeps single-term matches on the original text", async () => {
    document.body.innerHTML = "<p>甲\n    乙</p>";

    expect(texts(await search("乙"))).toEqual(["乙"]);
  });
});

describe("duplicate copies", () => {
  it("counts a sticky header's copy of the page title once", async () => {
    document.body.innerHTML =
      '<header style="position:fixed;top:0;left:0;width:100%;overflow:hidden">' +
      "<h2>大模型排行調研</h2>" +
      "</header>" +
      "<main><h1>大模型排行調研</h1><p>正文內容</p></main>";

    const matches = await search("排行");

    expect(matches.length).toBe(1);
    expect(matches[0]?.range.toString()).toBe("排行");
  });

  it("keeps the copy that is currently on screen over the scrolled-away original", async () => {
    document.body.innerHTML =
      '<header style="position:fixed;top:0"><h2>排行標題</h2></header>' +
      "<main><h1>排行標題</h1></main>";

    const original = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function getBoundingClientRect() {
      const inHeader =
        (this.startContainer as Text).parentElement?.closest("header") != null;
      return new DOMRect(0, inHeader ? 10 : 5000, 40, 20);
    };

    try {
      const matches = await search("排行");
      expect(matches.length).toBe(1);
      expect(
        (matches[0]?.range.startContainer as Text).parentElement?.closest(
          "header",
        ),
      ).not.toBeNull();
    } finally {
      Range.prototype.getBoundingClientRect = original;
    }
  });

  it("keeps a pinned header's own text that is not duplicated in the flow", async () => {
    document.body.innerHTML =
      '<header style="position:fixed;top:0"><a href="/hot">排行</a></header>' +
      "<main><p>全站排行榜說明</p></main>";

    expect(texts(await search("排行"))).toEqual(["排行", "排行"]);
  });

  it("keeps repeated identical blocks that are all in the page flow", async () => {
    document.body.innerHTML = "<p>排行</p><p>排行</p>";

    expect(texts(await search("排行"))).toEqual(["排行", "排行"]);
  });

  it("only pairs as many copies as there are in-flow occurrences", async () => {
    document.body.innerHTML =
      '<header style="position:fixed;top:0"><h2>排行</h2></header>' +
      "<main><p>排行</p><p>排行</p></main>";

    // One header copy pairs with one flow occurrence; the other flow
    // occurrence is separate content and stays.
    expect(texts(await search("排行"))).toEqual(["排行", "排行"]);
  });

  it("does not fold two occurrences inside the same block", async () => {
    document.body.innerHTML =
      '<header style="position:fixed;top:0"><p>排行排行</p></header>';

    expect(texts(await search("排行"))).toEqual(["排行", "排行"]);
  });
});

describe("hidden documents", () => {
  function hideDocument(): void {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
  }

  function restoreDocument(): void {
    delete (document as { hidden?: unknown }).hidden;
  }

  function zeroRects(): () => void {
    const original = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function getClientRects(): DOMRectList {
      const list = [new DOMRect(0, 0, 0, 0)] as unknown as DOMRectList;
      (list as unknown as { item: (i: number) => DOMRect | null }).item = (
        i: number,
      ) => (i === 0 ? new DOMRect(0, 0, 0, 0) : null);
      return list;
    };
    return () => {
      Range.prototype.getClientRects = original;
    };
  }

  it("counts CSS-visible text when painted geometry is unavailable", async () => {
    document.body.innerHTML = "<p>如果</p>";
    hideDocument();
    const restoreRects = zeroRects();
    try {
      expect(texts(await search("如果"))).toEqual(["如果"]);
    } finally {
      restoreRects();
      restoreDocument();
    }
  });

  it("can retry without painted geometry when it is unavailable", async () => {
    document.body.innerHTML = "<p>如果</p>";
    const restoreRects = zeroRects();
    try {
      expect(await search("如果")).toEqual([]);
      expect(
        texts(await search("如果", { ignorePaintedGeometry: true })),
      ).toEqual(["如果"]);
    } finally {
      restoreRects();
    }
  });

  it("still skips display:none content while the document is hidden", async () => {
    document.body.innerHTML =
      '<p style="display:none">如果</p><p>如果</p>';
    hideDocument();
    const restoreRects = zeroRects();
    try {
      expect(texts(await search("如果"))).toEqual(["如果"]);
    } finally {
      restoreRects();
      restoreDocument();
    }
  });

  it("finishes while the page is hidden and timers are throttled", async () => {
    // Firefox Android clamps setTimeout to about one second in a background
    // tab, and the extension panel makes the page hidden. A search that
    // yielded through a timer crawled and the popup timed out. Make every
    // timer a no-op: only a non-timer task source can carry the search on.
    document.body.innerHTML = Array.from(
      { length: 400 },
      (_, i) => `<p>第 ${i} 段：線</p>`,
    ).join("");
    hideDocument();

    let clock = 0;
    const nowSpy = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (clock += 200));
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
    try {
      expect(texts(await search("線"))).toHaveLength(400);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      nowSpy.mockRestore();
      restoreDocument();
    }
  }, 5000);
});
