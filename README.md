# 繁簡易搜 Chinese-Find

繁體中文｜[English](./README.en.md)

增強瀏覽器的中文搜尋功能。輸入關鍵字，即可找到頁面上所有對應的繁體、簡體及異體寫法。比如：搜尋「線」可找到「線」、「线」、「綫」。

**📥 安裝**：[Chrome](https://chrome.google.com/webstore/detail/ggdpaigngdljdilmcbdeeffahjpmgema)｜[Edge](https://microsoftedge.microsoft.com/addons/detail/peebdkhlndmpmhdlgalnkcmkklipockf)｜[Firefox](https://addons.mozilla.org/addon/chinese-find/)

## ✨ 功能

- **繁簡異體寫法**：同一關鍵字同時匹配繁體、簡體及異體寫法
- **多關鍵字搜尋**：以空格分隔（至多五個），各以不同顏色標示；以引號（`「…」` 或 `"…"`）括住則視為單一詞組
- **整頁繁簡轉換**：透過右鍵選單或視窗按鈕，一鍵轉換整頁文字
- **可自訂**：高亮顏色與快捷鍵行為（想改為`Ctrl+F`？）皆可於設定頁調整
- **非侵入式高亮**：不修改原始網頁結構達到高亮效果，確保網頁功能穩定不受影響
- **開源**：所有程式碼皆公開於 GitHub，可供審查

## 📖 使用方式

1. 按 `Ctrl+Shift+F` 或點選工具列圖示開啟搜尋視窗
2. 輸入關鍵字，`Enter` 跳至下一個結果
3. 關閉視窗後高亮保留，可直接在頁面上繼續操作

| 按鍵 | 功能 |
| --- | --- |
| `Ctrl+Shift+F` | 開啟搜尋視窗（可於瀏覽器快捷鍵設定變更） |
| `Enter` / `Shift+Enter` | 視窗內：下一個／上一個 |
| `F3` 或 `Ctrl+G` | 頁面上：下一個（加 `Shift` 反向） |
| `Esc` | 頁面上：清除高亮 |


## 🙏 特別鳴謝

本專案的核心功能，使用了 [**CHAR**](https://github.com/yukiyuqichen/CHAR) 函式庫。特此感謝其開發團隊製作了 NPM 包。

## 📄 授權

本專案採用 MIT 授權。
