import { describe, expect, it } from "vitest";
import { isAndroidFirefox } from "../src/entrypoints/onboarding/platform";

describe("isAndroidFirefox", () => {
  it("recognises Firefox on Android", () => {
    expect(
      isAndroidFirefox(
        "Mozilla/5.0 (Android 14; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0",
      ),
    ).toBe(true);
  });

  it("recognises the Fennec user agent", () => {
    expect(
      isAndroidFirefox(
        "Mozilla/5.0 (Android 13; Mobile; rv:109.0) Gecko/109.0 Fennec/109.0",
      ),
    ).toBe(true);
  });

  it("leaves desktop Firefox on the desktop guide", () => {
    expect(
      isAndroidFirefox(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:143.0) Gecko/20100101 Firefox/143.0",
      ),
    ).toBe(false);
  });

  it("does not claim Android Chrome has Firefox's extension menu", () => {
    expect(
      isAndroidFirefox(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36",
      ),
    ).toBe(false);
  });

  it("leaves Firefox on iOS alone", () => {
    expect(
      isAndroidFirefox(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/129.0 Mobile/15E148 Safari/605.1.15",
      ),
    ).toBe(false);
  });
});
