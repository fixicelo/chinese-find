/**
 * Small per-tab status HUD shown while a page search is active.
 *
 * The HUD lives in a closed shadow root so page styles cannot leak in or out.
 * It is created lazily on the first non-empty search result.
 */

export type ResultHudState = {
  keyword: string;
  count: number;
  index: number;
};

type HudCallbacks = {
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
};

let host: HTMLDivElement | null = null;
let keywordEl: HTMLSpanElement | null = null;
let counterEl: HTMLSpanElement | null = null;
let hudRoot: HTMLElement | null = null;
let callbacks: HudCallbacks | null = null;

const HUD_STYLES = `
:host { all: initial; }
.hud {
  align-items: center;
  background: rgba(15, 23, 42, 0.94);
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 999px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.28);
  color: #e5e7eb;
  display: flex;
  font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  gap: 6px;
  padding: 6px 8px 6px 12px;
  pointer-events: auto;
}
.hud[hidden] { display: none; }
.keyword {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.counter {
  /* The extension's teal, readable on the pill's dark surface. */
  color: #8ed0da;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
button {
  all: unset;
  border-radius: 999px;
  cursor: pointer;
  display: grid;
  height: 22px;
  place-items: center;
  width: 22px;
}
button:hover {
  background: rgba(148, 163, 184, 0.25);
}
/* The reset above removes the browser's focus ring, so draw one. */
button:focus-visible {
  background: rgba(148, 163, 184, 0.25);
  outline: 2px solid currentColor;
  outline-offset: 1px;
}
@media (forced-colors: active) {
  .hud {
    background: Canvas;
    border-color: CanvasText;
    box-shadow: none;
    color: CanvasText;
  }
  .counter { color: CanvasText; }
}
`;

function ensureHud(): void {
  if (host !== null) return;

  host = document.createElement("div");
  host.id = "chinese-find-hud";
  host.style.cssText =
    "all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; pointer-events: none;";

  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = HUD_STYLES;

  hudRoot = document.createElement("div");
  hudRoot.className = "hud";
  hudRoot.hidden = true;
  hudRoot.setAttribute("role", "status");
  hudRoot.setAttribute("aria-live", "polite");

  keywordEl = document.createElement("span");
  keywordEl.className = "keyword";
  counterEl = document.createElement("span");
  counterEl.className = "counter";

  const createButton = (
    action: string,
    label: string,
    text: string,
    onClick: () => void,
  ): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = action;
    button.setAttribute("aria-label", label);
    button.title = label;
    button.textContent = text;
    button.addEventListener("click", onClick);
    return button;
  };

  hudRoot.append(
    keywordEl,
    counterEl,
    createButton("prev", "上一個結果", "↑", () => callbacks?.onPrevious()),
    createButton("next", "下一個結果", "↓", () => callbacks?.onNext()),
    createButton("close", "清除搜尋", "×", () => callbacks?.onClose()),
  );

  shadow.append(style, hudRoot);
  document.documentElement.appendChild(host);
}

export function initResultHud(nextCallbacks: HudCallbacks): void {
  callbacks = nextCallbacks;
}

export function updateResultHud(state: ResultHudState): void {
  if (state.count === 0) {
    hideResultHud();
    return;
  }

  ensureHud();

  if (keywordEl !== null) {
    const keyword =
      state.keyword.length > 24
        ? `${state.keyword.slice(0, 24)}…`
        : state.keyword;
    keywordEl.textContent = keyword;
  }
  if (counterEl !== null) {
    counterEl.textContent = `${state.index + 1}/${state.count}`;
  }
  hudRoot?.removeAttribute("hidden");
}

export function hideResultHud(): void {
  hudRoot?.setAttribute("hidden", "");
}
