import { describe, expect, it } from "vitest";
import { colorSettingInk } from "../src/shared/settings-logic";
import { mountHistoryMock } from "../src/entrypoints/onboarding/history-mock";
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

    const perRow = [...(host.shadowRoot?.querySelectorAll("li") ?? [])].map(
      (row) =>
        [...row.querySelectorAll("mark")].map((mark) => mark.textContent),
    );
    // 線 is the query; 綫 and 线 are the forms it also finds. The third row is
    // about all three at once, so all three are marked — marking only the 线 it
    // is listed under left the other two bare.
    expect(perRow).toEqual([["線"], ["綫"], ["線", "綫", "线"]]);
  });
});

describe("the guide's history card", () => {
  it("shows the same 清除 control and chips as the real popup", () => {
    const host = document.createElement("div");
    document.body.append(host);

    mountHistoryMock(host);

    const shadow = host.shadowRoot;
    expect(shadow?.querySelector(".recent-clear")?.textContent).toBe("清除");
    expect(shadow?.querySelectorAll(".recent-query").length).toBe(5);
  });
});

describe("the guide's example panels", () => {
  // Both cards show a real view. A real view is interactive, and a control
  // that looks pressable but does nothing is worse than one that plainly is
  // not — so both have to behave the same way: as a picture.
  const panels: Array<[string, (host: HTMLElement) => void]> = [
    ["search history", mountHistoryMock],
    ["side panel", mountSidebarMock],
  ];

  it.each(panels)("%s takes no clicks and no tab stops", (_name, mount) => {
    const host = document.createElement("div");
    document.body.append(host);

    mount(host);

    expect(host.style.pointerEvents).toBe("none");

    const focusable =
      'button, input, select, textarea, a[href], [tabindex], [contenteditable]';
    const reachable = [...(host.shadowRoot?.querySelectorAll(focusable) ?? [])]
      .filter((element) => (element as HTMLElement).tabIndex >= 0);
    expect(reachable).toEqual([]);
    // The panels do render controls; they are just not usable ones.
    expect((host.shadowRoot?.querySelectorAll(focusable) ?? []).length)
      .toBeGreaterThan(0);
  });
});

describe("the mock's theme", () => {
  // The shipped sheets switch colour tokens with `html.theme-dark`, which the
  // mount re-points at `:host(.theme-dark)`. Without the class on the host the
  // dark tokens never apply, while the media-query rules in the same sheets
  // do — which is how the guide's popup ended up looking different from the
  // real one.
  const withColorScheme = (dark: boolean) => {
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({
      matches: dark,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
  };

  it.each([
    [true, "theme-dark"],
    [false, "theme-light"],
  ])("follows a %s system", (dark, expected) => {
    withColorScheme(dark);
    const host = document.createElement("div");
    document.body.append(host);

    mountHistoryMock(host);

    expect(host.classList.contains(expected)).toBe(true);
  });
});
