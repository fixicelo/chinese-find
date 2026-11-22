/**
 * Builds the build-time search normalization table.
 *
 * This is intentionally not a full union of every conversion candidate:
 * transitive candidate closure can merge unrelated characters (e.g. 岡/网).
 * It follows primary Simplified edges, bridges Traditional-only characters,
 * and resolves only safe reverse aliases.
 */

export type MappingTable = Record<string, string[]>;

/**
 * Errors in the source variant data, corrected on the way out.
 *
 * `char_converter` lists some characters on both sides of its own table: the
 * Simplified table says 机 → 几 and the Traditional one says 机 → 幾, although
 * 机 is itself 機's Simplified form. Left alone that converts 机 to the wrong
 * character and folds 機 into 幾's equivalence class, so searching 機 finds 幾.
 *
 * Seventy-five entries have that shape — a Simplified character simplified
 * again into something unrelated. Most of the other seventy-three are
 * legitimate: normalising an old or regional form really is what the table is
 * for (艸 → 草, 麤 → 粗, 悖 ↔ 誖), and structurally they look identical to the
 * errors, so no rule separates them. These are the ones where the two
 * characters are simply not the same word, checked one by one.
 *
 * Each entry drops the bogus Simplified target and points the Traditional
 * table at the character the key really came from.
 */
const VARIANT_DATA_ERRATA: Record<string, { drop: string; traditional: string }> =
  {
    // 机 is 機's Simplified form; 几 is 幾's.
    机: { drop: "几", traditional: "機" },
    // 冈 is 岡's; 罔 belongs with 网.
    冈: { drop: "罔", traditional: "岡" },
    // 垩 (白垩) is 堊's; 圣 is 聖's.
    垩: { drop: "圣", traditional: "堊" },
    // 园 (公園) is 園's; 圆 is 圓's.
    园: { drop: "圆", traditional: "園" },
    // 貳 (貳佰) is the financial form of two and its own character; 二 is
    // the numeral. The source data simplifies 貳 into 二, which folds the two
    // together and is why searching 貳 found 二.
    貳: { drop: "二", traditional: "貳" },
    贰: { drop: "二", traditional: "貳" },
    // 蓥 is 鎣's; 莹 is 瑩's.
    蓥: { drop: "莹", traditional: "鎣" },
    // 苁 (肉苁蓉) is 蓯's; 从 is 從's.
    苁: { drop: "从", traditional: "蓯" },
    // 忾 (同仇敵愾) is 愾's; 忔 is unrelated.
    忾: { drop: "忔", traditional: "愾" },
    // 鹾 is 鹺's; 盐 is 鹽's.
    鹾: { drop: "盐", traditional: "鹺" },
    // 叹 (嘆氣) is 嘆's; 又 is a different character.
    叹: { drop: "又", traditional: "嘆" },
    // 雠 is 讎's; 仇 is a different word.
    雠: { drop: "仇", traditional: "讎" },
    // The Simplified side is backwards or unrelated; only the entry has to go,
    // because the Traditional side already names the right character.
    龁: { drop: "齕", traditional: "齕" },
    薯: { drop: "𫉄", traditional: "藷" },
    // The Traditional side names a different character entirely, so converting
    // these gave a word that was not the one on the page.
    硷: { drop: "礆", traditional: "鹼" },
    䴘: { drop: "鷉", traditional: "鷈" },
    懞: { drop: "懜", traditional: "蒙" },
    // No separate Traditional form: leave the character alone.
    犮: { drop: "友", traditional: "犮" },
    砣: { drop: "堶", traditional: "砣" },
    噪: { drop: "喿", traditional: "噪" },
  };


/**
 * Search-only repairs for rare variants whose source table points at an
 * unrelated character.
 *
 * `char_converter` sometimes simplifies a variant into whatever character
 * shares its shape rather than the one it actually belongs to: 㑺 ("clever")
 * becomes 携 ("carry"), 刬 becomes 划, 叄 becomes 参, 嚙 ("gnaw") becomes 咬,
 * 礆 ("alkali") becomes 险, 鮝 ("dried fish") becomes 䲢, and 鷉 becomes 䴘
 * before 䴘 becomes 鷈. Folding a query through those edges silently answers
 * a different word.
 *
 * Each entry maps the character straight to the representative its real
 * relatives already use (俊, 铲, 三, 啮, 碱, 緪, 鲞, 鷈), which closes the
 * corresponding Unihan gap without touching the conversion tables.
 */
const SEARCH_FOLD_OVERRIDES: Record<string, string> = {
  "㑺": "俊",
  "刬": "铲",
  "叄": "三",
  "嚙": "啮",
  "礆": "碱",
  "絙": "緪",
  "𫄠": "緪",
  "鮝": "鲞",
  "鷉": "鷈",
};

/** Repairs the raw variant tables using {@link VARIANT_DATA_ERRATA}. */
export function repairVariantTables(
  v2s: MappingTable,
  v2t: MappingTable,
): { v2s: MappingTable; v2t: MappingTable } {
  const simplified: MappingTable = {};
  for (const [key, candidates] of Object.entries(v2s)) {
    const errata = VARIANT_DATA_ERRATA[key];
    if (errata && candidates[0] === errata.drop) continue;
    simplified[key] = candidates;
  }

  const traditional: MappingTable = {};
  for (const [key, candidates] of Object.entries(v2t)) {
    const errata = VARIANT_DATA_ERRATA[key];
    if (!errata || candidates.includes(errata.traditional)) {
      traditional[key] = candidates;
      continue;
    }
    traditional[key] = [
      errata.traditional,
      ...candidates.filter((c) => c !== errata.drop),
    ];
  }

  return { v2s: simplified, v2t: traditional };
}

/**
 * Flattens the raw variant tables into the one-to-one tables the runtime uses
 * for page and input conversion.
 */
export function flattenConversionTables(
  v2s: MappingTable,
  v2t: MappingTable,
): { simplified: Record<string, string>; traditional: Record<string, string> } {
  const repaired = repairVariantTables(v2s, v2t);

  const first = (table: MappingTable): Record<string, string> => {
    const flat: Record<string, string> = {};
    for (const [key, candidates] of Object.entries(table)) {
      if (candidates[0]) flat[key] = candidates[0];
    }
    return flat;
  };

  return {
    simplified: first(repaired.v2s),
    traditional: first(repaired.v2t),
  };
}

function pickCycle(path: string[], start: number): string {
  let best = path[start] ?? "";
  for (let i = start + 1; i < path.length; i++) {
    const candidate = path[i];
    if (candidate !== undefined && candidate < best) best = candidate;
  }
  return best;
}

function directCanonical(mapping: MappingTable, char: string): string {
  const path: string[] = [];
  const seen = new Map<string, number>();
  let cur = char;
  while (true) {
    const hit = seen.get(cur);
    if (hit !== undefined) return pickCycle(path, hit);
    seen.set(cur, path.length);
    path.push(cur);
    const next = mapping[cur]?.[0];
    if (next == null || next === cur) return cur;
    cur = next;
  }
}

function bridgeCanonical(
  v2t: MappingTable,
  v2s: MappingTable,
  char: string,
): string {
  const path: string[] = [];
  const seen = new Map<string, number>();
  let cur = char;
  while (true) {
    if (v2s[cur]) return directCanonical(v2s, cur);
    const hit = seen.get(cur);
    if (hit !== undefined) return pickCycle(path, hit);
    seen.set(cur, path.length);
    path.push(cur);
    const next = v2t[cur]?.[0];
    if (next == null || next === cur) return cur;
    cur = next;
  }
}

function buildReverseAliases(
  v2s: MappingTable,
  v2t: MappingTable,
): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const mapping of [v2s, v2t]) {
    for (const [key, candidates] of Object.entries(mapping)) {
      if (candidates.length < 2 || candidates[0] !== key) continue;
      for (const candidate of candidates.slice(1)) {
        if (candidate && candidate !== key && aliases.has(candidate) === false) {
          aliases.set(candidate, key);
        }
      }
    }
  }
  return aliases;
}

export function buildSearchMap(
  rawV2s: MappingTable,
  rawV2t: MappingTable,
): Map<string, string> {
  const { v2s, v2t } = repairVariantTables(rawV2s, rawV2t);
  const aliases = buildReverseAliases(v2s, v2t);
  const memo = new Map<string, string>();
  const visiting = new Set<string>();

  const canonical = (char: string): string => {
    const override = SEARCH_FOLD_OVERRIDES[char];
    if (override !== undefined) {
      memo.set(char, override);
      return override;
    }
    const cached = memo.get(char);
    if (cached !== undefined) return cached;
    if (visiting.has(char)) return char;
    visiting.add(char);
    let result: string;
    try {
      if (v2s[char]) {
        result = directCanonical(v2s, char);
      } else if (v2t[char]) {
        result = bridgeCanonical(v2t, v2s, char);
      } else {
        const aliasKey = aliases.get(char);
        result = aliasKey ? canonical(aliasKey) : char;
      }
    } finally {
      visiting.delete(char);
    }
    memo.set(char, result);
    return result;
  };

  const nodes = new Set<string>();
  for (const mapping of [v2s, v2t]) {
    for (const [key, candidates] of Object.entries(mapping)) {
      nodes.add(key);
      for (const candidate of candidates) {
        if (candidate) nodes.add(candidate);
      }
    }
  }

  const searchMap = new Map<string, string>();
  for (const char of nodes) {
    const representative = canonical(char);
    if (representative !== char) {
      searchMap.set(char, representative);
    }
  }
  return searchMap;
}

/**
 * Serializes a search map as a compact JSON string of adjacent code points:
 * key1, value1, key2, value2, ...
 *
 * Every table key and representative is a single Unicode code point, so this
 * avoids the repeated JSON object syntax of the naive representation.
 */
export function serializeSearchMap(map: Map<string, string>): string {
  for (const [key, value] of map) {
    if (Array.from(key).length !== 1 || Array.from(value).length !== 1) {
      throw new Error("Search map keys and values must be single code points");
    }
  }
  const pairs = Array.from(map)
    .map(([key, value]) => `${key}${value}`)
    .join("");
  return JSON.stringify(pairs);
}
