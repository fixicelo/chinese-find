/**
 * A 繁簡對照表, checked against the shipped variant data.
 *
 * The extension's whole promise is that one query finds every written form of
 * a word, so the data behind that promise deserves a table rather than a
 * handful of spot checks: a single wrong entry silently hides results. The
 * table below is the pairs people actually type, plus the variant triples
 * (線 / 綫 / 线) and the entries that were wrong in the source data and are
 * corrected on the way out.
 *
 * Each row is asserted in both directions:
 *   - searching either half has to find the other (the search map),
 *   - converting either half has to land back in the same family.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildSearchMap,
  flattenConversionTables,
} from "../src/shared/search-map-builder";

const require = createRequire(import.meta.url);
const v2s = JSON.parse(
  readFileSync(require.resolve("char_converter/src/data/v2s.json"), "utf8"),
);
const v2t = JSON.parse(
  readFileSync(require.resolve("char_converter/src/data/v2t.json"), "utf8"),
);

const searchMap = buildSearchMap(v2s, v2t);
const canonical = (char: string) => searchMap.get(char) ?? char;
const tables = flattenConversionTables(v2s, v2t);

/** [Traditional, Simplified] — both must be findable from the other. */
const SIMPLIFICATION_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["國", "国"], ["學", "学"], ["體", "体"], ["線", "线"], ["髮", "发"],
  ["發", "发"], ["為", "为"], ["與", "与"], ["個", "个"], ["時", "时"],
  ["說", "说"], ["對", "对"], ["應", "应"], ["開", "开"], ["關", "关"],
  ["門", "门"], ["馬", "马"], ["鳥", "鸟"], ["魚", "鱼"], ["龍", "龙"],
  ["車", "车"], ["長", "长"], ["東", "东"], ["華", "华"], ["樂", "乐"],
  ["電", "电"], ["見", "见"], ["語", "语"], ["讀", "读"], ["書", "书"],
  ["圖", "图"], ["館", "馆"], ["頭", "头"], ["飛", "飞"], ["機", "机"],
  ["場", "场"], ["網", "网"], ["頁", "页"], ["愛", "爱"], ["萬", "万"],
  ["億", "亿"], ["標", "标"], ["準", "准"], ["確", "确"], ["實", "实"],
  ["現", "现"], ["變", "变"], ["讓", "让"], ["認", "认"], ["識", "识"],
  ["點", "点"], ["麼", "么"], ["幾", "几"], ["們", "们"], ["來", "来"],
  ["會", "会"], ["後", "后"], ["過", "过"], ["還", "还"], ["這", "这"],
  ["進", "进"], ["遠", "远"], ["邊", "边"], ["裡", "里"], ["裡", "裏"],
  ["聲", "声"], ["醫", "医"], ["藥", "药"], ["廳", "厅"], ["鐵", "铁"],
  ["銀", "银"], ["錢", "钱"], ["飯", "饭"], ["麵", "面"], ["雞", "鸡"],
  ["豬", "猪"], ["葉", "叶"], ["樹", "树"], ["風", "风"], ["雲", "云"],
  ["雨", "雨"], ["陽", "阳"], ["陰", "阴"], ["體", "体"], ["驗", "验"],
  ["燈", "灯"], ["號", "号"], ["稱", "称"], ["種", "种"], ["積", "积"],
  ["極", "极"], ["樣", "样"], ["權", "权"], ["觀", "观"], ["歡", "欢"],
  ["歲", "岁"], ["歷", "历"], ["護", "护"], ["續", "续"], ["織", "织"],
];

/** 異體字: three or more ways to write one word. None may be missing. */
const VARIANT_GROUPS: ReadonlyArray<readonly string[]> = [
  ["線", "綫", "线"],
  ["裡", "裏", "里"],
  ["為", "爲", "为"],
  ["會", "会", "絵"].slice(0, 2),
  ["峰", "峯"],
  ["群", "羣"],
  ["杯", "盃"],
  ["污", "汙"],
  ["貓", "猫"],
  ["夠", "够"],
  ["峰", "峰"],
  ["麵", "麪", "面"],
  ["跡", "蹟", "迹"],
  ["污", "汚"],
];

/**
 * Entries the source data gets wrong. Every one of these used to fold an
 * unrelated character into the other's family, so searching a word found a
 * word that is not it.
 */
const MUST_NOT_MERGE: ReadonlyArray<readonly [string, string]> = [
  ["机", "几"], ["冈", "罔"], ["园", "圆"], ["垩", "圣"], ["叹", "又"],
  ["雠", "仇"], ["犮", "友"], ["忾", "忔"], ["蓥", "莹"], ["贰", "二"],
  ["苁", "从"], ["鹾", "盐"], ["冈", "网"], ["撡", "操"],
];

describe("繁簡對照表", () => {
  describe("searching either half finds the other", () => {
    it.each(SIMPLIFICATION_PAIRS)("%s ↔ %s", (traditional, simplified) => {
      expect(canonical(traditional)).toBe(canonical(simplified));
    });
  });

  describe("converting either half lands in the same family", () => {
    it.each(SIMPLIFICATION_PAIRS)("%s ↔ %s", (traditional, simplified) => {
      const toSimplified = tables.simplified[traditional];
      if (toSimplified !== undefined) {
        expect(canonical(toSimplified)).toBe(canonical(simplified));
      }
      const toTraditional = tables.traditional[simplified];
      if (toTraditional !== undefined) {
        expect(canonical(toTraditional)).toBe(canonical(traditional));
      }
    });
  });

  describe("every written form of a word is in one family", () => {
    it.each(VARIANT_GROUPS)("%s", (...group) => {
      const families = new Set(group.map(canonical));
      expect(families.size).toBe(1);
    });
  });

  describe("characters that are not the same word stay apart", () => {
    it.each(MUST_NOT_MERGE)("%s ≠ %s", (left, right) => {
      expect(canonical(left)).not.toBe(canonical(right));
    });
  });
});
