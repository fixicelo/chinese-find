import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** Parses without scripts running; the environment is already jsdom. */
const parse = (html: string): Document =>
  new DOMParser().parseFromString(html, "text/html");

const ENTRYPOINT_HTML = [
  "src/entrypoints/onboarding/index.html",
  "src/entrypoints/popup/index.html",
  "src/entrypoints/options/index.html",
  "src/entrypoints/sidepanel/index.html",
];

/** Every attribute name in the document, including on nested elements. */
function attributeNames(document: Document): string[] {
  const names: string[] = [];
  for (const element of document.querySelectorAll("*")) {
    for (const attribute of element.attributes) names.push(attribute.name);
  }
  return names;
}

describe.each(ENTRYPOINT_HTML)("%s", (path) => {
  const html = readFileSync(resolve(process.cwd(), path), "utf8");
  const document = parse(html);

  it("parses without swallowing markup into a tag", () => {
    // A comment written inside a tag turns into attribute names like "<!--"
    // and "bundled": the browser keeps going and the element silently loses
    // its real attributes.
    const suspicious = attributeNames(document).filter(
      (name) => name.includes("<") || name.includes(">") || name.includes("!"),
    );
    expect(suspicious).toEqual([]);
  });

  it("has balanced comments", () => {
    const opens = html.match(/<!--/g)?.length ?? 0;
    const closes = html.match(/-->/g)?.length ?? 0;
    expect(closes).toBe(opens);
  });
});

describe("the guide's Android branch", () => {
  const html = readFileSync(
    resolve(process.cwd(), "src/entrypoints/onboarding/index.html"),
    "utf8",
  );
  const document = parse(html);

  it("ships a phone-only section, hidden until the platform check runs", () => {
    const guide = document.getElementById("android-guide");
    expect(guide).not.toBeNull();
    expect(guide?.hasAttribute("hidden")).toBe(true);
    expect(guide?.getAttribute("aria-labelledby")).toBe("android-guide-title");
    expect(guide?.querySelectorAll("ol li").length).toBe(3);
  });

  it("marks the cards that need a desktop browser", () => {
    const desktopOnly = document.querySelectorAll(".feature-card.desktop-only");
    expect(desktopOnly.length).toBeGreaterThanOrEqual(2);
    expect(
      document.querySelector(".mini-shortcut.desktop-only"),
    ).not.toBeNull();
  });

  it("shows page conversion through the popup instead of a right-click menu", () => {
    expect(document.querySelector(".android-convert")).not.toBeNull();
    expect(
      document.querySelectorAll(".android-only-block").length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("the guide's cross-promotion row", () => {
  const html = readFileSync(
    resolve(process.cwd(), "src/entrypoints/onboarding/index.html"),
    "utf8",
  );
  const document = parse(html);
  const link = document.querySelector("[data-store-link]");

  it("links to the other extension in every store", () => {
    expect(link).not.toBeNull();
    for (const store of ["chrome", "edge", "firefox"]) {
      const url = link?.getAttribute(`data-${store}`);
      expect(url, `data-${store}`).toMatch(/^https:\/\//);
      expect(url).toContain("pinyin-annotator");
    }
  });

  it("opens the store in a new tab", () => {
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toContain("noopener");
    expect(link?.getAttribute("href")).toMatch(/^https:\/\//);
  });
});
