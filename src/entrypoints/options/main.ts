import "./style.css";
import {
  colorSettingInk,
  colorSettingToRgba,
  type ColorSetting,
  DEFAULT_SETTINGS,
  getSettings,
  subscribeToSettings,
  Theme,
  type UserSettings,
  updateSettings,
} from "../../shared/settings-logic";
import { debounce, shortcutKeyParts } from "../../shared/utils";
import { clearSearchHistory } from "../../shared/search-history";

const TERM_LABELS = ["詞 1（單詞）", "詞 2", "詞 3", "詞 4", "詞 5"];

const colorRow = (
  key: string,
  label: string,
  colorId: string,
  alphaId: string,
  valueId: string,
  extraClass = "",
) => `
            <div class="color-row${extraClass}">
              <span class="color-swatch">
                <span class="swatch-chip" data-swatch-chip="${key}" aria-hidden="true"></span>
                <input type="color" id="${colorId}" aria-label="${label}顏色" />
              </span>
              <span class="color-name">${label}</span>
              <input class="color-alpha" type="range" id="${alphaId}" min="0" max="1" step="0.05" aria-label="${label}不透明度" />
              <span id="${valueId}" class="color-alpha-value" aria-hidden="true"></span>
            </div>`;

const termColorRows = TERM_LABELS.map((label, i) =>
  colorRow(
    String(i),
    label,
    `term-color-${i}`,
    `term-alpha-${i}`,
    `term-alpha-value-${i}`,
  ),
).join("");

const app = document.querySelector<HTMLDivElement>("#app");
if (app) {
  app.innerHTML = `
    <div class="options-shell">
      <header class="app-header">
        <div class="header-content">
          <h1 class="app-title">
            <img src="/icons/128.png" alt="" />
            <span>繁簡易搜</span>
            <span class="app-subtitle">設定</span>
          </h1>
          <div class="header-actions">
            <span id="save-status" class="save-status"></span>
            <button class="button" id="reset-all">全部重設</button>
          </div>
        </div>
      </header>
      <main class="main-content">
        <div class="settings-grid">
          <section class="options-card card-wide">
            <div class="card-head">
              <h2 class="card-title">高亮顏色</h2>
              <p class="card-intro">
                不透明度 100% 是實色底加對比字色，跟瀏覽器原生尋找一樣；調低就會透出頁面底色。
              </p>
            </div>
            <div class="preview-pane" id="preview-pane">
              <p>同時搜尋多個詞時，<span class="preview-highlight">第一個詞</span>、<span class="preview-highlight t1">第二個</span>、<span class="preview-highlight t2">第三個</span>、<span class="preview-highlight t3">第四個</span>與<span class="preview-highlight t4">第五個</span>各自配色；目前所在的是<span class="preview-highlight current">目前結果</span>。</p>
            </div>
            <div class="color-rows">
              ${termColorRows}
              ${colorRow("current", "目前結果", "current-color", "current-alpha", "current-alpha-value", " is-current")}
            </div>
          </section>

          <section class="options-card card-wide">
            <div class="card-head">
              <h2 class="card-title">搜尋</h2>
            </div>
            <div class="toggle-columns">
              <div class="toggle-group">
                <h3 class="group-title">比對方式</h3>
                <div class="field-group">
                  <div class="toggle-control">
                    <label for="match-variants">智慧繁簡／異體匹配</label>
                    <label class="switch"><input type="checkbox" id="match-variants" /><span class="slider"></span></label>
                  </div>
                  <p class="field-desc">自動匹配繁體、簡體與異體字（例：搜「飞机」可找到「飛機」）。關閉後只比對輸入的字。</p>
                </div>
                <div class="field-group">
                  <div class="toggle-control">
                    <label for="multi-term">空格分隔多詞</label>
                    <label class="switch"><input type="checkbox" id="multi-term" /><span class="slider"></span></label>
                  </div>
                  <p class="field-desc">最多 5 個詞，各自一種顏色。要搜含空格的整句，用引號包住（「…」或 “…”），或關閉此選項。</p>
                </div>
                <div class="field-group">
                  <div class="toggle-control">
                    <label for="match-case">區分大小寫</label>
                    <label class="switch"><input type="checkbox" id="match-case" /><span class="slider"></span></label>
                  </div>
                  <p class="field-desc">拉丁字母搜尋時區分大小寫。</p>
                </div>
              </div>
              <div class="toggle-group">
                <h3 class="group-title">找到之後</h3>
                <div class="field-group">
                  <div class="toggle-control">
                    <label for="keep-highlights">關閉視窗後保留高亮</label>
                    <label class="switch"><input type="checkbox" id="keep-highlights" /><span class="slider"></span></label>
                  </div>
                  <p class="field-desc" id="keep-highlights-desc">視窗關閉後高亮仍留在頁面上：Enter 跳下一個、Shift+Enter 上一個、Esc 清除。關閉則一關即清除。</p>
                </div>
                <div class="field-group">
                  <div class="toggle-control">
                    <label for="in-page-shortcuts">頁內快捷鍵</label>
                    <label class="switch"><input type="checkbox" id="in-page-shortcuts" /><span class="slider"></span></label>
                  </div>
                  <p class="field-desc">啟用 Enter / Shift+Enter / Esc 頁面按鍵。若與網站本身的快捷鍵衝突，可關閉。</p>
                </div>
                <div class="field-group">
                  <div class="toggle-control">
                    <label for="locate-pulse">跳轉定位動畫</label>
                    <label class="switch"><input type="checkbox" id="locate-pulse" /><span class="slider"></span></label>
                  </div>
                  <p class="field-desc">跳上一個／下一個時，用縮圈動畫指出目前結果。</p>
                </div>
              </div>
            </div>
          </section>

          <section class="options-card">
            <div class="card-head">
              <h2 class="card-title">介面</h2>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="show-hud">顯示頁內狀態列</label>
                <label class="switch"><input type="checkbox" id="show-hud" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">在頁面右下角顯示關鍵字與結果數，可直接跳上／下一個或關閉。預設關閉。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="save-history">儲存最近搜尋</label>
                <label class="switch"><input type="checkbox" id="save-history" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">關閉後不再記錄新的搜尋，已有的紀錄不會自動刪除。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="clear-history">搜尋紀錄</label>
                <button type="button" id="clear-history" class="button">清除</button>
              </div>
              <p class="field-desc">最近搜尋只存在這台裝置。</p>
            </div>
          </section>

          <section class="options-card">
            <div class="card-head">
              <h2 class="card-title">主題</h2>
              <p class="card-intro">搜尋視窗與本頁的配色。</p>
            </div>
            <fieldset class="theme-selector">
              <legend class="sr-only">選擇主題</legend>
              <div>
                <input type="radio" id="theme-system" name="theme" value="system" />
                <label for="theme-system">
                  <svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"></path></svg>
                  <span>跟隨系統</span>
                </label>
              </div>
              <div>
                <input type="radio" id="theme-light" name="theme" value="light" />
                <label for="theme-light">
                  <svg viewBox="0 0 24 24"><path d="M12 7a5 5 0 1 1-4.995 5.249A5.002 5.002 0 0 1 12 7Zm0-2a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm-8 9h2m14 0h2M12 2v2m0 16v2M4.222 4.222l1.414 1.414m12.728 12.728 1.414 1.414M4.222 19.778l1.414-1.414m12.728-12.728 1.414-1.414"></path></svg>
                  <span>淺色</span>
                </label>
              </div>
              <div>
                <input type="radio" id="theme-dark" name="theme" value="dark" />
                <label for="theme-dark">
                  <svg viewBox="0 0 24 24"><path d="M12 21a9 9 0 1 1 7.156-14.156A7 7 0 1 0 12 21Z"></path></svg>
                  <span>深色</span>
                </label>
              </div>
            </fieldset>
          </section>

          <section class="options-card card-wide" id="shortcut-card">
            <div class="card-head">
              <h2 class="card-title">快捷鍵</h2>
              <p class="card-intro">開啟搜尋視窗的按鍵組合。</p>
            </div>
            <div class="shortcut-row">
              <span class="shortcut-keys" id="shortcut-keys">讀取中…</span>
              <button class="button" id="open-shortcuts">變更</button>
            </div>
            <p class="field-desc" id="shortcut-status"></p>
          </section>

          <section class="options-card card-wide">
            <div class="card-head">
              <h2 class="card-title">新手導覽</h2>
              <p class="card-intro" id="guide-intro">釘選圖示、試一次搜尋，第一次使用時的步驟都在導覽裡。</p>
            </div>
            <div class="card-action-row">
              <span class="field-desc">看過也可以再看一次。</span>
              <button class="button" type="button" id="replay-guide">重看導覽</button>
            </div>
          </section>
    </div>
  `;
}

/**
 * Firefox Android has no extension shortcut editor, so that card is noise
 * there, and the desktop copy about Enter/Esc and pinning the toolbar icon
 * does not describe anything a phone can do. The `is-android` class also lets
 * the stylesheet make the same call.
 */
const isAndroid = /Android/i.test(navigator.userAgent);
if (isAndroid) {
  document.documentElement.classList.add("is-android");

  const keepDesc = document.getElementById("keep-highlights-desc");
  if (keepDesc) {
    keepDesc.textContent =
      "面板關閉後高亮仍留在頁面上；再開啟面板即可用 ↑ ↓ 切換結果。關閉則一關即清除。";
  }
  const guideIntro = document.getElementById("guide-intro");
  if (guideIntro) {
    guideIntro.textContent = "第一次使用時的步驟都在導覽裡，包括在面板中搜尋。";
  }
}

// --- DOM Element Selection ---
const termColorDom = TERM_LABELS.map((_, i) => ({
  color: document.querySelector<HTMLInputElement>(`#term-color-${i}`),
  alpha: document.querySelector<HTMLInputElement>(`#term-alpha-${i}`),
  alphaValue: document.querySelector<HTMLSpanElement>(`#term-alpha-value-${i}`),
}));

const dom = {
  themeSystem: document.querySelector<HTMLInputElement>("#theme-system"),
  themeLight: document.querySelector<HTMLInputElement>("#theme-light"),
  themeDark: document.querySelector<HTMLInputElement>("#theme-dark"),
  previewPane: document.getElementById("preview-pane"),
  currentColor: document.querySelector<HTMLInputElement>("#current-color"),
  currentAlpha: document.querySelector<HTMLInputElement>("#current-alpha"),
  currentAlphaValue: document.querySelector<HTMLSpanElement>(
    "#current-alpha-value",
  ),
  matchVariants: document.querySelector<HTMLInputElement>("#match-variants"),
  matchCase: document.querySelector<HTMLInputElement>("#match-case"),
  multiTerm: document.querySelector<HTMLInputElement>("#multi-term"),
  keepHighlights:
    document.querySelector<HTMLInputElement>("#keep-highlights"),
  inPageShortcuts: document.querySelector<HTMLInputElement>(
    "#in-page-shortcuts",
  ),
  showHud: document.querySelector<HTMLInputElement>("#show-hud"),
  saveSearchHistory:
    document.querySelector<HTMLInputElement>("#save-history"),
  locatePulse: document.querySelector<HTMLInputElement>("#locate-pulse"),
  clearHistory: document.querySelector<HTMLButtonElement>("#clear-history"),
  openShortcuts: document.querySelector<HTMLButtonElement>("#open-shortcuts"),
  replayGuide: document.querySelector<HTMLButtonElement>("#replay-guide"),
  shortcutKeys: document.querySelector<HTMLElement>("#shortcut-keys"),
  shortcutStatus: document.querySelector<HTMLElement>("#shortcut-status"),
  swatchChips: new Map<string, HTMLElement>(
    Array.from(document.querySelectorAll<HTMLElement>("[data-swatch-chip]")).map(
      (chip) => [chip.dataset.swatchChip ?? "", chip],
    ),
  ),
  resetAll: document.querySelector<HTMLButtonElement>("#reset-all"),
  saveStatus: document.getElementById("save-status"),
};

let currentSettings: UserSettings | null = null;

// --- Core Logic ---

function hydrateUI(s: UserSettings) {
  if (!s) return;
  currentSettings = s;

  applyTheme(s.theme);
  // Theme
  if (dom.themeSystem) dom.themeSystem.checked = s.theme === Theme.System;
  if (dom.themeLight) dom.themeLight.checked = s.theme === Theme.Light;
  if (dom.themeDark) dom.themeDark.checked = s.theme === Theme.Dark;

  // Colors
  termColorDom.forEach((refs, i) => {
    const color =
      s.matchHighlights[i] ?? DEFAULT_SETTINGS.matchHighlights[i] ?? {
        hex: "#ffff00",
        alpha: 1,
      };
    if (refs.color) refs.color.value = color.hex;
    if (refs.alpha) refs.alpha.value = color.alpha.toString();
    if (refs.alphaValue) refs.alphaValue.textContent = formatAlpha(color.alpha);
  });
  if (dom.currentColor) dom.currentColor.value = s.currentHighlight.hex;
  if (dom.currentAlpha)
    dom.currentAlpha.value = s.currentHighlight.alpha.toString();
  if (dom.currentAlphaValue)
    dom.currentAlphaValue.textContent = formatAlpha(s.currentHighlight.alpha);

  // Behavior toggles
  if (dom.matchVariants) dom.matchVariants.checked = s.matchVariants;
  if (dom.matchCase) dom.matchCase.checked = s.matchCase;
  if (dom.multiTerm) dom.multiTerm.checked = s.multiTerm;
  if (dom.keepHighlights) dom.keepHighlights.checked = s.keepHighlights;
  if (dom.inPageShortcuts) dom.inPageShortcuts.checked = s.inPageShortcuts;
  if (dom.showHud) dom.showHud.checked = s.showHud;
  if (dom.saveSearchHistory)
    dom.saveSearchHistory.checked = s.saveSearchHistory;
  if (dom.locatePulse) dom.locatePulse.checked = s.locatePulse;

  updatePreview(s);
}

function updatePreview(s: UserSettings) {
  /** A chip is the highlight's colour, and doubles as the picker. */
  const paintChip = (key: string, color: ColorSetting) => {
    const chip = dom.swatchChips.get(key);
    if (chip) chip.style.background = colorSettingToRgba(color);
  };

  s.matchHighlights.forEach((color, i) => {
    dom.previewPane?.style.setProperty(
      `--preview-term-${i}`,
      colorSettingToRgba(color),
    );
    dom.previewPane?.style.setProperty(
      `--preview-term-ink-${i}`,
      colorSettingInk(color) ?? "inherit",
    );
    paintChip(String(i), color);
  });

  dom.previewPane?.style.setProperty(
    "--preview-current-bg",
    colorSettingToRgba(s.currentHighlight),
  );
  dom.previewPane?.style.setProperty(
    "--preview-current-ink",
    colorSettingInk(s.currentHighlight) ?? "inherit",
  );
  paintChip("current", s.currentHighlight);
}

function applyTheme(theme: Theme) {
  document.documentElement.classList.remove("theme-light", "theme-dark");
  if (theme === Theme.Light) {
    document.documentElement.classList.add("theme-light");
  } else if (theme === Theme.Dark) {
    document.documentElement.classList.add("theme-dark");
  }
}

// --- Settings Save Queue ---

/** Pending partial updates accumulated between debounced persists. */
let pendingSettings: Partial<UserSettings> = {};

const flushSettings = debounce(() => {
  const partial = pendingSettings;
  pendingSettings = {};
  if (Object.keys(partial).length === 0) return;

  updateSettings(partial)
    .then(() => showSaveStatus("已儲存"))
    .catch((err) => {
      console.error("[ChineseFind] Failed to save settings", err);
      showSaveStatus("儲存失敗！", true);
    });
}, 300);

/**
 * Queues a settings change. Different partials made within the debounce
 * window are merged instead of overwriting each other.
 */
function queueSettingsSave(partial: Partial<UserSettings>): void {
  pendingSettings = { ...pendingSettings, ...partial };
  flushSettings();
}

// --- Event Listeners Setup ---

function setupListeners() {
  const onColorChange = () => {
    const newSettings: Partial<UserSettings> = {};

    const base = currentSettings ?? DEFAULT_SETTINGS;
    newSettings.matchHighlights = termColorDom.map((refs, i) => {
      const fallback = base.matchHighlights[i] ?? { hex: "#ffff00", alpha: 1 };
      return {
        hex: refs.color?.value ?? fallback.hex,
        alpha: refs.alpha?.valueAsNumber ?? fallback.alpha,
      };
    });
    if (dom.currentColor && dom.currentAlpha) {
      newSettings.currentHighlight = {
        hex: dom.currentColor.value,
        alpha: dom.currentAlpha.valueAsNumber,
      };
    }
    updatePreview({ ...base, ...newSettings });
    queueSettingsSave(newSettings);
  };

  const onThemeChange = () => {
    let theme = Theme.System;
    if (dom.themeLight?.checked) theme = Theme.Light;
    if (dom.themeDark?.checked) theme = Theme.Dark;
    queueSettingsSave({ theme });
  };

  const onBehaviorChange = () => {
    const partial: Partial<UserSettings> = {};
    if (dom.matchVariants) partial.matchVariants = dom.matchVariants.checked;
    if (dom.matchCase) partial.matchCase = dom.matchCase.checked;
    if (dom.multiTerm) partial.multiTerm = dom.multiTerm.checked;
    if (dom.keepHighlights)
      partial.keepHighlights = dom.keepHighlights.checked;
    if (dom.inPageShortcuts)
      partial.inPageShortcuts = dom.inPageShortcuts.checked;
    if (dom.showHud) partial.showHud = dom.showHud.checked;
    if (dom.saveSearchHistory)
      partial.saveSearchHistory = dom.saveSearchHistory.checked;
    if (dom.locatePulse) partial.locatePulse = dom.locatePulse.checked;
    queueSettingsSave(partial);
  };

  dom.themeSystem?.addEventListener("change", onThemeChange);
  dom.themeLight?.addEventListener("change", onThemeChange);
  dom.themeDark?.addEventListener("change", onThemeChange);

  for (const refs of termColorDom) {
    refs.color?.addEventListener("input", onColorChange);
    refs.alpha?.addEventListener("input", onColorChange);
  }
  dom.currentColor?.addEventListener("input", onColorChange);
  dom.currentAlpha?.addEventListener("input", onColorChange);

  dom.matchVariants?.addEventListener("change", onBehaviorChange);
  dom.matchCase?.addEventListener("change", onBehaviorChange);
  dom.multiTerm?.addEventListener("change", onBehaviorChange);
  dom.keepHighlights?.addEventListener("change", onBehaviorChange);
  dom.inPageShortcuts?.addEventListener("change", onBehaviorChange);
  dom.showHud?.addEventListener("change", onBehaviorChange);
  dom.saveSearchHistory?.addEventListener("change", onBehaviorChange);
  dom.locatePulse?.addEventListener("change", onBehaviorChange);

  dom.clearHistory?.addEventListener("click", () => {
    void clearSearchHistory().then(() => showSaveStatus("已清除紀錄"));
  });

  dom.resetAll?.addEventListener("click", async () => {
    if (!confirm("要將所有設定回復預設值嗎？")) return;

    // Drop pending edits so an older debounced partial cannot overwrite the
    // reset shortly after it is applied.
    flushSettings.cancel();
    pendingSettings = {};

    try {
      const settings = await updateSettings(DEFAULT_SETTINGS);
      hydrateUI(settings);
      showSaveStatus("已還原");
    } catch (err) {
      console.error("[ChineseFind] Failed to reset settings", err);
      showSaveStatus("還原失敗！", true);
    }
  });
  dom.replayGuide?.addEventListener("click", () => {
    void browser.tabs.create({
      url: browser.runtime.getURL(
        "/onboarding.html" as Parameters<typeof browser.runtime.getURL>[0],
      ),
    });
  });

  dom.openShortcuts?.addEventListener("click", async () => {
    // Firefox refuses tabs.create for privileged about: pages; it has a
    // dedicated API instead (Firefox 137+). Feature-detect it first so
    // Chrome keeps using its shortcuts page URL.
    const commands = browser.commands as typeof browser.commands & {
      openShortcutSettings?: () => Promise<void>;
    };
    if (typeof commands?.openShortcutSettings === "function") {
      await commands.openShortcutSettings();
      return;
    }
    try {
      await browser.tabs.create({
        url: "chrome://extensions/shortcuts",
        active: true,
      });
    } catch {
      // Older Firefox: neither API nor privileged URL is available.
      if (dom.shortcutStatus) {
        dom.shortcutStatus.textContent =
          "此瀏覽器不讓擴充功能開啟快捷鍵頁面。請從 附加元件管理員（about:addons）→ 齒輪選單 →「管理擴充套件快捷鍵」設定。";
        dom.shortcutStatus.classList.add("is-warning");
      }
    }
  });

  void refreshShortcutStatus();
  // The shortcut can be changed while this tab stays open.
  window.addEventListener("focus", () => void refreshShortcutStatus());
}

// --- Keyboard shortcut status ---

/**
 * Shows the shortcut the browser actually assigned. The manifest only carries
 * a suggestion, and Chrome drops it when something else owns the combination,
 * so the assigned keys are worth showing rather than assuming.
 */
async function refreshShortcutStatus(): Promise<void> {
  const keys = dom.shortcutKeys;
  const status = dom.shortcutStatus;

  try {
    const commands = await browser.commands.getAll();
    const command = commands.find(
      (entry) =>
        entry.name === "_execute_action" ||
        entry.name === "_execute_browser_action",
    );
    const shortcut = command?.shortcut ?? "";

    if (keys) {
      if (shortcut) {
        keys.replaceChildren(
          ...shortcutKeyParts(shortcut).map((part) => {
            const cap = document.createElement("kbd");
            cap.textContent = part;
            return cap;
          }),
        );
      } else {
        keys.textContent = "未設定";
      }
      keys.classList.toggle("is-unset", shortcut.length === 0);
    }

    if (status) {
      status.textContent = shortcut
        ? "可以到瀏覽器的擴充功能快捷鍵頁面改成其他組合。"
        : "目前沒有快捷鍵：建議的組合可能與其他擴充功能衝突，請按「變更」指定。";
      status.classList.toggle("is-warning", shortcut.length === 0);
    }
  } catch (error) {
    console.error("[ChineseFind] Failed to read commands", error);
    if (keys) keys.textContent = "未設定";
    if (status) status.textContent = "";
  }
}

let saveStatusTimeout: number;
function showSaveStatus(message: string, isError = false) {
  if (!dom.saveStatus) return;
  dom.saveStatus.textContent = message;
  dom.saveStatus.classList.toggle("error", isError);
  dom.saveStatus.classList.add("visible");
  clearTimeout(saveStatusTimeout);
  saveStatusTimeout = window.setTimeout(
    () => dom.saveStatus?.classList.remove("visible"),
    2000,
  );
}

function formatAlpha(alpha: number): string {
  return `${Math.round(alpha * 100)}%`;
}

// --- Initialization ---
async function main() {
  const settings = await getSettings();
  hydrateUI(settings);
  setupListeners();
  subscribeToSettings((newSettings) => {
    hydrateUI(newSettings);
    showSaveStatus("已更新");
  });
}

void main();
