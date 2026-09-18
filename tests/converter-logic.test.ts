import { describe, expect, it } from "vitest";
import { converters, ensureConverter } from "../src/shared/converter-logic";

describe("CharConverter", () => {
  it("uses the flattened one-to-one conversion tables", async () => {
    await ensureConverter("s");
    expect(converters.s?.convert("飛機轉換")).toBe("飞机转换");

    await ensureConverter("t");
    expect(converters.t?.convert("简体飞行")).toBe("簡體飛行");
  });
});
