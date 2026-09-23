import { describe, expect, it } from "vitest";
import { colorSettingInk } from "../src/shared/settings-logic";
import { mountSidebarMock } from "../src/entrypoints/onboarding/sidebar-mock";

describe("the guide's side panel mock", () => {
  it("paints its marks with an ink that reads on the highlight", () => {
    const host = document.createElement("div");
    document.body.append(host);

    mountSidebarMock(host);

    const marks = host.shadowRoot?.querySelectorAll("mark") ?? [];
    expect(marks.length).toBeGreaterThan(0);

    // The panel's own text turns near-white in dark mode, and the mock's
    // highlight is opaque yellow: leaving the colour inherited made the
    // matched characters disappear there.
    const ink = colorSettingInk({ hex: "#ffff00", alpha: 1 });
    expect(ink).toBe("#000");
    // Compare through the DOM, which normalises the colour as it serialises it.
    const probe = document.createElement("span");
    probe.style.color = ink ?? "";
    const expected = probe.style.color;

    for (const mark of marks) {
      expect((mark as HTMLElement).style.color).toBe(expected);
      expect((mark as HTMLElement).style.backgroundColor).not.toBe("");
    }
  });

  it("shows one word in three written forms", () => {
    const host = document.createElement("div");
    document.body.append(host);

    mountSidebarMock(host);

    const query = host.shadowRoot?.querySelector<HTMLInputElement>(
      "#sidebar-query",
    );
    expect(query?.value).toBe("線");

    const marked = [...(host.shadowRoot?.querySelectorAll("mark") ?? [])].map(
      (mark) => mark.textContent,
    );
    // 線 is the query; 綫 and 线 are the forms it also finds.
    expect(new Set(marked)).toEqual(new Set(["線", "綫", "线"]));
  });
});
