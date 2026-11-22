import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSearchInputController } from "../src/shared/search-input";

function setup() {
  const input = document.createElement("input");
  document.body.append(input);
  const onSearch = vi.fn();
  const onNavigate = vi.fn();
  const onClear = vi.fn();
  const onInput = vi.fn();
  const controller = createSearchInputController({
    input,
    debounceMs: 200,
    getActiveQuery: () => "",
    hasResults: () => false,
    onSearch,
    onNavigate,
    onClear,
    onInput,
  });
  return { input, controller, onSearch, onNavigate, onClear, onInput };
}

function pressKey(input: HTMLInputElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { cancelable: true, ...init });
  input.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createSearchInputController", () => {
  it("does not search raw IME composition text and searches the committed text once", () => {
    const { input, onSearch, onInput } = setup();

    input.dispatchEvent(new Event("compositionstart"));
    input.value = "xian";
    input.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(500);

    expect(onSearch).not.toHaveBeenCalled();
    expect(onInput).not.toHaveBeenCalled();

    input.value = "線";
    input.dispatchEvent(new Event("compositionend"));
    // Chrome fires the final input after compositionend; the debounce must
    // collapse both schedules into one search.
    input.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(200);

    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledWith("線", false);
    expect(onInput).toHaveBeenLastCalledWith("線");
  });

  it("cancels a pending debounced search when composition starts", () => {
    const { input, onSearch } = setup();

    input.value = "間";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new Event("compositionstart"));
    vi.advanceTimersByTime(200);

    expect(onSearch).not.toHaveBeenCalled();
  });

  it("leaves Enter to the IME while composing", () => {
    const { input, onSearch, onNavigate } = setup();
    input.value = "線";

    const event = pressKey(input, { key: "Enter", isComposing: true });

    expect(event.defaultPrevented).toBe(false);
    expect(onSearch).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("treats keyCode 229 as composing even without isComposing", () => {
    const { input, onSearch } = setup();
    input.value = "線";

    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      cancelable: true,
    });
    Object.defineProperty(event, "keyCode", { value: 229 });
    input.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(onSearch).not.toHaveBeenCalled();
  });

  it("searches on Enter once composition has finished", () => {
    const { input, onSearch } = setup();
    input.value = "線";

    const event = pressKey(input, { key: "Enter" });

    expect(event.defaultPrevented).toBe(true);
    expect(onSearch).toHaveBeenCalledWith("線", true);
  });

  it("does not clear the query when Escape cancels an IME candidate", () => {
    const { input, onClear } = setup();

    const event = pressKey(input, { key: "Escape", isComposing: true });

    expect(event.defaultPrevented).toBe(false);
    expect(onClear).not.toHaveBeenCalled();
  });
});
