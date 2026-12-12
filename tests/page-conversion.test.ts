import { afterEach, describe, expect, it } from "vitest";
import {
  canUndoPageConversion,
  convertPage,
  undoPageConversion,
} from "../src/entrypoints/content/page-conversion";

afterEach(() => {
  undoPageConversion();
  document.body.replaceChildren();
});

describe("convertPage", () => {
  it("converts the page and can restore the original text", async () => {
    document.body.innerHTML = "<p>國學</p>";

    expect(canUndoPageConversion()).toBe(false);
    await convertPage("simplified");

    expect(document.body.textContent).toBe("国学");
    expect(canUndoPageConversion()).toBe(true);

    expect(undoPageConversion()).toBe(true);
    expect(document.body.textContent).toBe("國學");
    expect(canUndoPageConversion()).toBe(false);
  });

  it("keeps the pre-conversion text when the page is converted again", async () => {
    document.body.innerHTML = "<p>國</p>";

    await convertPage("simplified");
    await convertPage("simplified");
    expect(document.body.textContent).toBe("国");

    undoPageConversion();
    expect(document.body.textContent).toBe("國");
  });

  it("does not convert scripts, preformatted text or the highlight layer", async () => {
    document.body.innerHTML =
      "<p>國</p><script>國</script><pre>國</pre><code>國</code>" +
      '<div id="chinese-find-highlight-container">國</div>';

    await convertPage("simplified");

    expect(document.querySelector("p")?.textContent).toBe("国");
    expect(document.querySelector("script")?.textContent).toBe("國");
    expect(document.querySelector("pre")?.textContent).toBe("國");
    expect(document.querySelector("code")?.textContent).toBe("國");
    expect(
      document.getElementById("chinese-find-highlight-container")?.textContent,
    ).toBe("國");
  });

  it("converts text inside open shadow roots", async () => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = "<span>國</span>";
    document.body.append(host);

    await convertPage("simplified");

    expect(shadow.textContent).toBe("国");
    undoPageConversion();
    expect(shadow.textContent).toBe("國");
  });

  it("reports nothing to undo on a fresh page", () => {
    expect(undoPageConversion()).toBe(false);
    expect(canUndoPageConversion()).toBe(false);
  });

  it("leaves unchanged text nodes out of the snapshot", async () => {
    document.body.innerHTML = "<p>plain ascii</p>";

    await convertPage("simplified");

    expect(canUndoPageConversion()).toBe(false);
  });

  it("reports nothing restored when every converted node was detached", async () => {
    document.body.innerHTML = "<p>國學</p>";
    await convertPage("simplified");
    expect(canUndoPageConversion()).toBe(true);

    // An SPA replaced the converted content before undo was pressed.
    document.body.replaceChildren();

    expect(undoPageConversion()).toBe(false);
    expect(canUndoPageConversion()).toBe(false);
  });
});
