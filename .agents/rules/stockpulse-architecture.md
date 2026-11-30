---
trigger: always_on
description: StockPulse TW-US 純前端 SPA 架構、資料雙援、GIS 同步與台灣繁體中文介面規範
---

# StockPulse TW-US 專案開發規範

## 1. 純前端靜態網頁（Pure Frontend SPA）架構
- 線上運行版本（GitHub Pages）**不可依賴**本機 Python FastAPI 後端；所有資料抓取與技術指標運算皆須於 `frontend/src/` 完成。
- `frontend/vite.config.ts` 必須保留 `base: './'`，確保靜態資源在 GitHub Pages 子路徑（`/my-stock-terminal/`）下正常載入。

## 2. 免費資料源與快取原則
- 台美股報價、歷史 K 線與基本面採用 **FinMind REST API v4（支援瀏覽器 CORS 直連）** 搭配 **Yahoo Finance（透過 `frontend/src/services/corsProxy.ts` 多節點輪詢）** 雙援機制，並以 `frontend/src/services/localCache.ts`（`localStorage` TTL 快取）做降級保護。
- 禁止從瀏覽器直連不支援 CORS 的端點（例如 `openapi.twse.com.tw` 須設 `allowDirectFirst: false`）。

## 3. 雲端硬碟同步規範
- 透過 `frontend/src/services/googleDriveGis.ts` 載入 Google Identity Services（GIS）與 Drive REST API v3。
- 使用者於 `TopBar.tsx` 貼上「網頁應用程式」OAuth Client ID 後記憶於 `localStorage`，授權後自動讀寫雲端 `投資 / 股票市場 / watchlist.json`（涵蓋自選股清單、指標設定與畫線紀錄）。

## 4. 台灣繁體中文與深淺色 UI 規範
- 所有介面文字、指標名稱、參數標籤、錯誤提示與程式註解一律使用**台灣繁體中文**。
- 撰寫輸入框與互動元件的 Tailwind CSS 樣式時，若使用 `focus:bg-white` 等淺色狀態，**必須**同時補上對應的 `dark:focus:bg-[#0B1120]`，避免深色模式下白字配白底。
