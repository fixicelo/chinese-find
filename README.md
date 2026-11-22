# 繁簡易搜 Chinese-Find

繁體中文｜[English](./README.en.md)

輸入一次關鍵字，就能找到頁面上所有寫法：繁體、簡體、異體。搜「線」，也會找到「线」和「綫」。

**安裝**：[Chrome](https://chromewebstore.google.com/detail/chinese-find/ggdpaigngdljdilmcbdeeffahjpmgema)｜[Edge](https://microsoftedge.microsoft.com/addons/detail/peebdkhlndmpmhdlgalnkcmkklipockf)｜[Firefox](https://addons.mozilla.org/addon/chinese-find/)

## 功能

- **繁簡異體一起找**：一個關鍵字匹配所有寫法
- **多關鍵字**：空格分隔最多 5 個詞，各有一種顏色；整句可用引號包住（`「…」`、`"…"`）
- **側邊欄完整列表**：所有結果與上下文一覽，點一下跳過去
- **整頁繁簡轉換**：右鍵選單或搜尋視窗，一鍵轉換整頁文字
- **選取文字右鍵搜尋**：選取後按右鍵，直接搜尋它的各種寫法
- **可自訂**：顏色、快捷鍵、頁內狀態列、主題都在設定頁
- **不干擾網頁**：高亮不修改頁面內容，網頁功能不受影響
- **開源**：程式碼公開於 GitHub

## 使用方式

1. 按 `Alt+Shift+F`，或點工具列圖示（可在瀏覽器的擴充功能快捷鍵設定變更）
2. 輸入關鍵字，`Enter` 跳下一個
3. 關閉視窗後高亮仍在，可繼續在頁面上操作

| 按鍵 | 功能 |
| --- | --- |
| `Alt+Shift+F` | 開啟搜尋視窗（可變更） |
| `Enter` / `Shift+Enter` | 視窗內：下一個／上一個 |
| `F3` 或 `Ctrl+G` | 頁面上：下一個（加 `Shift` 反向） |
| `Esc` | 頁面上：清除高亮 |

第一次安裝會開啟新手指南，帶你釘選圖示、試一次搜尋。

## 已知限制

- **PDF**：瀏覽器的內建 PDF 檢視器不允許擴充功能讀取頁面，請下載後開啟，或改搜尋原始網頁。
- **瀏覽器內部頁面**：`chrome://`、`edge://`、擴充功能商店等頁面無法使用。
- **本機檔案**：`file://` 頁面需先在擴充功能設定中開啟「允許存取檔案網址」。
- **嵌入框（iframe）**：同源嵌入框的內容會一併搜尋；跨網域嵌入框受瀏覽器限制無法讀取，找不到結果時彈出視窗會提示未搜尋的部分。

## 隱私

不對外連線，不收集任何資料。設定與搜尋紀錄只存在這台裝置；搜尋紀錄可關閉，也可隨時清除。詳見[隱私政策](./PRIVACY-POLICY.md)。

## 特別鳴謝

繁簡與異體字資料來自 [**CHAR**](https://github.com/yukiyuqichen/CHAR)，感謝其開發團隊。

## 授權

本專案採用 MIT 授權。
