import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildSearchMap,
  flattenConversionTables,
  serializeSearchMap,
} from "../src/shared/search-map-builder";

const require = createRequire(import.meta.url);
const v2s = JSON.parse(
  readFileSync(require.resolve("char_converter/src/data/v2s.json"), "utf8"),
);
const v2t = JSON.parse(
  readFileSync(require.resolve("char_converter/src/data/v2t.json"), "utf8"),
);
const canonical = (char: string) =>
  buildSearchMap(v2s, v2t).get(char) ?? char;

describe("buildSearchMap", () => {
  it("covers common Simplified and Traditional variants", () => {
    const pairs = [
      ["綫", "线"],
      ["線", "线"],
      ["飛", "飞"],
      ["發", "发"],
      ["髮", "发"],
      ["崗", "冈"],
      ["岗", "冈"],
      ["間", "间"],
      ["闲", "间"],
      ["伕", "夫"],
      ["揹", "背"],
      ["園", "园"],
      ["嘆", "叹"],
      ["貳", "贰"],
      ["堊", "垩"],
    ] as const;
    for (const [left, right] of pairs) {
      expect(canonical(left)).toBe(canonical(right));
    }
  });

  it("does not merge unrelated characters", () => {
    expect(canonical("岡")).not.toBe(canonical("网"));
    expect(canonical("冈")).not.toBe(canonical("网"));
    // Pairs the source data conflates, each of which is a different word.
    const unrelated = [
      ["园", "圆"],
      ["垩", "圣"],
      ["叹", "又"],
      ["雠", "仇"],
      ["犮", "友"],
      ["冈", "罔"],
    ] as const;
    for (const [left, right] of unrelated) {
      expect(canonical(left)).not.toBe(canonical(right));
    }
  });

  it("keeps a Simplified character out of an unrelated class", () => {
    // The source data maps 机 to 几, which used to drag 機 in with 幾.
    expect(canonical("機")).toBe(canonical("机"));
    expect(canonical("機")).not.toBe(canonical("幾"));
    expect(canonical("几")).toBe(canonical("幾"));
  });

  it("keeps primary multi-candidate direction", () => {
    expect(canonical("撡")).toBe(canonical("掺"));
    expect(canonical("撡")).not.toBe(canonical("操"));
  });

  it("serializes a compact JSON string of code-point pairs", () => {
    const serialized = serializeSearchMap(
      new Map([
        ["飛", "飞"],
        ["髮", "发"],
      ]),
    );
    expect(JSON.parse(serialized)).toBe("飛飞髮发");
  });
});

describe("flattenConversionTables", () => {
  const tables = flattenConversionTables(v2s, v2t);

  it("converts common characters in both directions", () => {
    expect(tables.simplified["飛"]).toBe("飞");
    expect(tables.simplified["髮"]).toBe("发");
    expect(tables.simplified["機"]).toBe("机");
    expect(tables.traditional["发"]).toBe("發");
    expect(tables.traditional["线"]).toBe("線");
    expect(tables.traditional["闲"]).toBe("閒");
  });

  it("corrects the source data's Simplified/Traditional contradictions", () => {
    // Each key is already a Simplified character, so it must not be simplified
    // again, and converting back must reach the character it came from.
    const corrections = [
      ["机", "機"],
      ["冈", "岡"],
      ["垩", "堊"],
      ["园", "園"],
      ["贰", "貳"],
      ["叹", "嘆"],
      ["雠", "讎"],
      ["苁", "蓯"],
      ["忾", "愾"],
    ] as const;
    for (const [key, traditional] of corrections) {
      expect(tables.simplified[key]).toBeUndefined();
      expect(tables.traditional[key]).toBe(traditional);
    }

    // Characters with no separate Traditional form keep their own entry.
    for (const self of ["犮", "砣", "噪"] as const) {
      expect(tables.simplified[self]).toBeUndefined();
      expect(tables.traditional[self]).toBe(self);
    }
  });

  it("leaves the rest of the source data alone", () => {
    // Legitimate variant cycles must not be rewritten by the correction.
    expect(tables.simplified["悖"]).toBe("誖");
    expect(tables.traditional["悖"]).toBe("誖");
    expect(tables.simplified["艸"]).toBe("草");
    expect(tables.traditional["艸"]).toBe("草");
  });
});
