/**
 * The 繁體／簡體／異體對照表, checked against Unicode's own records.
 *
 * `tests/fixtures/unihan-variants.json` records Unihan's `kSimplifiedVariant`
 * and `kZVariant` fields — the Unicode Consortium's register of
 * which characters are the Simplified and variant forms of which. Every pair
 * whose characters the shipped data knows about has to fold in the search map:
 * searching either half has to find the other, because that is the whole
 * promise of the extension.
 *
 * Three lists need care rather than a blanket assertion:
 *
 *   mustFold    asserted below, minus the gaps
 *   exceptions  the data maps the character to itself first, which is how it
 *               says "related, but a different word" (藉/借). Not folded, on
 *               purpose, and asserted to stay that way.
 *   gaps        should fold and does not. Listed explicitly so a new one fails
 *               the suite, and so the size of the hole stays visible.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { buildSearchMap } from "../src/shared/search-map-builder";

const require = createRequire(import.meta.url);
const v2s = JSON.parse(
  readFileSync(require.resolve("char_converter/src/data/v2s.json"), "utf8"),
);
const v2t = JSON.parse(
  readFileSync(require.resolve("char_converter/src/data/v2t.json"), "utf8"),
);
const searchMap = buildSearchMap(v2s, v2t);
const canonical = (char: string) => searchMap.get(char) ?? char;

type Fixture = {
  source: string;
  unicodeVersion: string;
  mustFold: [string, string][];
  exceptions: [string, string][];
  outOfScope: [string, string][];
};

const fixture: Fixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), "tests/fixtures/unihan-variants.json"),
    "utf8",
  ),
);

/**
 * Pairs Unihan relates and the shipped data does not fold. Each is a defect in
 * char_converter's tables: it simplifies the character into a different word
 * (儁 → 携), or it knows the right form but not as the primary one (鹼 → 碱 is
 * its standard Simplified form, so 硷 is missed), or it has no entry at all
 * (鷈). Closing them means extending the errata in search-map-builder.ts,
 * which is why they are pinned here rather than excused.
 */
const KNOWN_GAPS: ReadonlyArray<readonly [string, string]> = [
  ["儁", "㑺"],
  ["剗", "刬"],
  ["叄", "叁"],
  ["嚙", "啮"],
  ["懞", "蒙"],
  ["絙", "絚"],
  ["絚", "絙"],
  ["閑", "闲"],
  ["鮝", "鲞"],
  ["鷈", "䴘"],
  ["鹼", "硷"],
];

/** Typed by hand, for the words people actually search. */
const COMMON_PAIRS: ReadonlyArray<readonly [string, string]> = [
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
  ["進", "进"], ["遠", "远"], ["邊", "边"], ["裡", "里"], ["聲", "声"],
  ["醫", "医"], ["藥", "药"], ["廳", "厅"], ["鐵", "铁"], ["銀", "银"],
  ["錢", "钱"], ["飯", "饭"], ["麵", "面"], ["雞", "鸡"], ["豬", "猪"],
  ["葉", "叶"], ["樹", "树"], ["風", "风"], ["雲", "云"], ["陽", "阳"],
  ["陰", "阴"], ["驗", "验"], ["燈", "灯"], ["號", "号"], ["稱", "称"],
  ["種", "种"], ["積", "积"], ["極", "极"], ["樣", "样"], ["權", "权"],
  ["觀", "观"], ["歡", "欢"], ["歲", "岁"], ["歷", "历"], ["護", "护"],
  ["續", "续"], ["織", "织"], ["莊", "庄"], ["鄉", "乡"], ["親", "亲"],
];

describe("繁簡對照表", () => {
  describe("Unicode Unihan", () => {
    it("folds every relation it lists, apart from the known gaps", () => {
      const missed = fixture.mustFold.filter(
        ([traditional, simplified]) =>
          canonical(traditional) !== canonical(simplified),
      );
      expect(missed).toEqual(KNOWN_GAPS.map((pair) => [...pair]));
    });

    it("keeps the relations the data marks as different words apart", () => {
      expect(fixture.exceptions.length).toBeGreaterThan(0);
      for (const [traditional, simplified] of fixture.exceptions) {
        expect(
          canonical(traditional),
          `${traditional} and ${simplified} are different words`,
        ).not.toBe(canonical(simplified));
      }
    });

    it("was generated from a real Unihan release", () => {
      expect(fixture.source).toContain("unicode.org");
      expect(Number(fixture.unicodeVersion.split(".")[0])).toBeGreaterThan(15);
      // A fixture that quietly shrank would make the checks above vacuous.
      expect(fixture.mustFold.length).toBeGreaterThan(3900);
      expect(fixture.outOfScope.length).toBeGreaterThan(2900);
    });
  });

  describe("common characters", () => {
    it.each(COMMON_PAIRS)("%s ↔ %s", (traditional, simplified) => {
      expect(canonical(traditional)).toBe(canonical(simplified));
    });
  });

  describe("characters that are not the same word stay apart", () => {
    it.each([
      ["机", "几"], ["冈", "罔"], ["园", "圆"], ["垩", "圣"], ["叹", "又"],
      ["雠", "仇"], ["犮", "友"], ["忾", "忔"], ["蓥", "莹"], ["贰", "二"],
      ["貳", "二"], ["苁", "从"], ["鹾", "盐"], ["冈", "网"], ["撡", "操"],
    ] as const)("%s ≠ %s", (left, right) => {
      expect(canonical(left)).not.toBe(canonical(right));
    });
  });
});
