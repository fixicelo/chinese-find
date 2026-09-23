import { describe, expect, it } from "vitest";
import { majorVersion, shouldOpenGuide } from "../src/shared/version";

describe("majorVersion", () => {
  it("reads the leading number", () => {
    expect(majorVersion("3.0.0")).toBe(3);
    expect(majorVersion("2.10.4")).toBe(2);
    expect(majorVersion("0.20.27")).toBe(0);
    expect(majorVersion(undefined)).toBe(0);
    expect(majorVersion("nonsense")).toBe(0);
  });
});

describe("shouldOpenGuide", () => {
  it("opens on a fresh install", () => {
    expect(shouldOpenGuide({ reason: "install" }, "3.0.0")).toBe(true);
  });

  it("opens when an update crosses a major version", () => {
    expect(
      shouldOpenGuide({ reason: "update", previousVersion: "2.0.0" }, "3.0.0"),
    ).toBe(true);
    expect(
      shouldOpenGuide({ reason: "update", previousVersion: "1.9.9" }, "2.0.0"),
    ).toBe(true);
  });

  it("stays quiet for anything smaller", () => {
    expect(
      shouldOpenGuide({ reason: "update", previousVersion: "3.0.0" }, "3.0.1"),
    ).toBe(false);
    expect(
      shouldOpenGuide({ reason: "update", previousVersion: "3.0.0" }, "3.1.0"),
    ).toBe(false);
    expect(
      shouldOpenGuide({ reason: "update", previousVersion: "2.0.0" }, "2.1.0"),
    ).toBe(false);
  });

  it("stays quiet for reasons that are not an install or an update", () => {
    expect(shouldOpenGuide({ reason: "chrome_update" }, "3.0.0")).toBe(false);
    expect(shouldOpenGuide({ reason: "shared_module_update" }, "3.0.0")).toBe(
      false,
    );
  });
});
