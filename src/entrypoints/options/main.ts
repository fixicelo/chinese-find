import "./style.css";
import {
  colorSettingToRgba,
  DEFAULT_SETTINGS,
  getSettings,
  subscribeToSettings,
  Theme,
  type UserSettings,
  updateSettings,
} from "../../shared/settings-logic";
import { debounce, formatShortcutKey } from "../../shared/utils";
import { clearSearchHistory } from "../../shared/search-history";

const TERM_LABELS = ["詞 1（單詞搜尋）", "詞 2", "詞 3", "詞 4", "詞 5"];

const termColorRows = TERM_LABELS.map(
  (label, i) => `
            <div class="field-group">
              <label for="term-color-${i}">${label}</label>
              <div class="color-control">
                <div class="color-picker-wrapper"><input type="color" id="term-color-${i}" /></div>
                <input type="range" id="term-alpha-${i}" min="0" max="1" step="0.05" />
                <span id="term-alpha-value-${i}" class="color-alpha-value"></span>
              </div>
            </div>`,
).join("");

const app = document.querySelector<HTMLDivElement>("#app");
if (app) {
  app.innerHTML = `
    <div class="options-shell">
      <header class="app-header">
        <div class="header-content">
          <h1 class="app-title">
            <img src="/icons/128.png" alt="繁簡易搜" />
            <span>繁簡易搜</span>
          </h1>
          <div class="header-actions">
            <span id="save-status" class="save-status"></span>
            <button class="button" id="reset-all">全部重設</button>
          </div>
        </div>
      </header>
      <main class="main-content">
        <div class="settings-grid">
          <section class="options-card">
            <h2 class="card-title">高亮顏色</h2>
            ${termColorRows}
            <div class="field-group">
              <label for="current-color">目前結果</label>
              <div class="color-control">
                <div class="color-picker-wrapper"><input type="color" id="current-color" /></div>
                <input type="range" id="current-alpha" min="0" max="1" step="0.05" />
                <span id="current-alpha-value" class="color-alpha-value"></span>
              </div>
            </div>
            <div class="field-group">
              <div class="preview-pane" id="preview-pane">
                <p>同時搜尋多個詞時，<span class="preview-highlight">第一個詞</span>、<span class="preview-highlight t1">第二個</span>、<span class="preview-highlight t2">第三個</span>、<span class="preview-highlight t3">第四個</span>與<span class="preview-highlight t4">第五個</span>各自配色；目前所在的是<span class="preview-highlight current">目前結果</span>。</p>
              </div>
            </div>
          </section>
          <section class="options-card">
            <h2 class="card-title">搜尋行為</h2>
            <div class="field-group">
              <div class="toggle-control">
                <label for="match-variants">智慧繁簡／異體匹配</label>
                <label class="switch"><input type="checkbox" id="match-variants" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">自動匹配繁體、簡體與異體字（例：搜「飞机」可找到「飛機」）。關閉後僅精確匹配輸入的字。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="match-case">區分大小寫</label>
                <label class="switch"><input type="checkbox" id="match-case" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">拉丁字母搜尋時區分大小寫。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="multi-term">空格分隔多詞</label>
                <label class="switch"><input type="checkbox" id="multi-term" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">以空格分隔最多 5 個詞，各自以不同顏色高亮。要搜含空格的整句，可用引號包住（「…」、"…" 或 “…”），或關閉此選項。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="keep-highlights">關閉視窗後保留高亮</label>
                <label class="switch"><input type="checkbox" id="keep-highlights" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">搜尋視窗關閉後，高亮仍留在頁面上：F3 或 Ctrl+G 跳下一個、Esc 清除。關閉此選項則視窗一關即清除。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="in-page-shortcuts">頁內快捷鍵</label>
                <label class="switch"><input type="checkbox" id="in-page-shortcuts" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">啟用 F3 / Ctrl+G / Esc 頁面按鍵。若與網站本身的快捷鍵衝突，可關閉。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="locate-pulse">跳轉定位動畫</label>
                <label class="switch"><input type="checkbox" id="locate-pulse" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">按上一個／下一個時，以縮圈動畫指向目前結果，方便在密集頁面中定位。</p>
            </div>
          </section>
          <section class="options-card">
            <h2 class="card-title">介面</h2>
            <div class="field-group">
              <div class="toggle-control">
                <label for="show-hud">顯示頁內狀態 HUD</label>
                <label class="switch"><input type="checkbox" id="show-hud" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">搜尋時在頁面右下角顯示關鍵字與目前結果數，可直接上/下一個或關閉。預設關閉。</p>
            </div>
            <div class="field-group">
              <div class="toggle-control">
                <label for="save-history">儲存最近搜尋</label>
                <label class="switch"><input type="checkbox" id="save-history" /><span class="slider"></span></label>
              </div>
              <p class="field-desc">關閉後不會再記錄新的搜尋，但不會自動刪除已存在的紀錄。</p>
            </div>
            <div class="field-group">
              <label for="clear-history">搜尋紀錄</label>
              <button type="button" id="clear-history" class="button">清除最近搜尋</button>
              <p class="field-desc">最近搜尋只儲存在本機，不會同步到其他裝置。</p>
            </div>
          </section>
          <section class="options-card">
            <h2 class="card-title">主題</h2>
            <div class="card-content">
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
            </div>
          </section>
          <section class="options-card">
            <h2 class="card-title">快捷鍵</h2>
            <div class="card-content">
              <p class="capture-hint shortcut-status" id="shortcut-status">目前快捷鍵：讀取中…</p>
              <p class="capture-hint">請前往瀏覽器的擴充功能快捷鍵設定頁面自訂快捷鍵。</p>
              <button class="button primary" id="open-shortcuts">開啟快捷鍵設定</button>
            </div>
          </section>
        </div>
      </main>
    </div>
  `;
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
  shortcutStatus: document.querySelector<HTMLElement>("#shortcut-status"),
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
    const color = s.matchHighlights[i] ?? DEFAULT_SETTINGS.matchHighlights[i];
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
  if (!dom.previewPane) return;
  s.matchHighlights.forEach((color, i) => {
    dom.previewPane?.style.setProperty(
      `--preview-term-${i}`,
      colorSettingToRgba(color),
    );
  });
  dom.previewPane.style.setProperty(
    "--preview-current-bg",
    colorSettingToRgba(s.currentHighlight),
  );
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
      showSaveStatus("儲存失敗!", true);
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
    newSettings.matchHighlights = termColorDom.map((refs, i) => ({
      hex: refs.color?.value ?? base.matchHighlights[i].hex,
      alpha: refs.alpha?.valueAsNumber ?? base.matchHighlights[i].alpha,
    }));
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
    if (!confirm("您確定要將所有設定重設為預設值嗎？")) return;

    // Drop pending edits so an older debounced partial cannot overwrite the
    // reset shortly after it is applied.
    flushSettings.cancel();
    pendingSettings = {};

    try {
      const settings = await updateSettings(DEFAULT_SETTINGS);
      hydrateUI(settings);
      showSaveStatus("已重設");
    } catch (err) {
      console.error("[ChineseFind] Failed to reset settings", err);
      showSaveStatus("重設失敗!", true);
    }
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
      setShortcutStatus(
        "此瀏覽器不讓擴充功能開啟快捷鍵頁面。請開啟 附加元件管理員（about:addons）→ 右上角齒輪選單 →「管理擴充套件快速鍵」。",
        "warning",
      );
    }
  });

  void refreshShortcutStatus();
  // The shortcut can be changed while this tab stays open.
  window.addEventListener("focus", () => void refreshShortcutStatus());
}

// --- Keyboard shortcut status ---

function setShortcutStatus(message: string, tone: "muted" | "ok" | "warning") {
  const el = dom.shortcutStatus;
  if (!el) return;
  el.textContent = message;
  el.classList.toggle("is-ok", tone === "ok");
  el.classList.toggle("is-warning", tone === "warning");
}

/**
 * Shows the shortcut the browser actually assigned. The manifest only carries
 * a suggestion: Chrome drops it when it clashes with an existing shortcut or
 * another extension, and the command then silently has none.
 */
async function refreshShortcutStatus(): Promise<void> {
  if (!dom.shortcutStatus) return;

  try {
    const commands = await browser.commands.getAll();
    const actionCommand = commands.find(
      (command) =>
        command.name === "_execute_action" ||
        command.name === "_execute_browser_action",
    );
    const shortcut = actionCommand?.shortcut ?? "";

    if (shortcut) {
      setShortcutStatus(`目前快捷鍵：${formatShortcutKey(shortcut)}`, "ok");
    } else {
      setShortcutStatus(
        "目前沒有快捷鍵。建議的按鍵可能與其他擴充功能或瀏覽器快捷鍵衝突，請按下方按鈕手動指定。",
        "warning",
      );
    }
  } catch (error) {
    console.error("[ChineseFind] Failed to read commands", error);
    setShortcutStatus("", "muted");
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
    showSaveStatus("設定已同步");
  });
}

void main();
