---
name: pine-script-to-ts
description: >-
  將 TradingView Pine Script 指標轉譯為 StockPulse TW-US 純前端 TypeScript 圖表指標模組，
  並整合至指標選單與圖表渲染的標準操作流程。
---

# Pine Script 轉譯至 StockPulse 前端指標模組指南

當使用者貼上 TradingView Pine Script 程式碼要求加入圖表指標時，依序執行以下步驟：

## 步驟 1：註冊指標中繼資料與實作運算邏輯
編輯 `frontend/src/services/indicatorEngine.ts`：
1. 在 `BUILTIN_AND_CUSTOM_INDICATORS` 陣列新增一筆 `IndicatorMetadata`：
   - `id`：簡短英文小寫底線識別碼（例如 `triple_supertrend`）
   - `name`：台灣繁體中文顯示名稱
   - `description`：簡短繁體中文說明
   - `category`: `'custom'`
   - `overlay`：`true`（疊加主圖）或 `false`（獨立副圖，需設 `pane_group`）
   - `default_params`：所有 `input.int` / `input.float` 的預設數值字典
2. 實作計算函式回傳 `IndicatorResult`：
   - 若指標線段需動態切換紅綠顏色（如 Supertrend），**每條線只建 1 筆 `IndicatorSeriesOutput`**，於 `data` 陣列每個點 `{ time, value, color }` 填入對應 Hex 色碼（多頭 `#22C55E`、空頭 `#EF4444`），`ChartWorkspace.tsx` 會自動逐點著色。
   - 若有 `plotshape` 買賣箭頭訊號，轉為 `IndicatorMarker`（`belowBar` + `arrowUp` 或 `aboveBar` + `arrowDown`）搭配精簡繁中文案。
3. 於 `computeIndicatorsPure()` 的 `switch (req.id)` 補上對應分支。

## 步驟 2：整合繁體中文參數選單
編輯 `frontend/src/components/chart/IndicatorMenu.tsx`：
1. 於 `PARAM_LABELS_ZH` 補上所有參數鍵名的台灣繁體中文標籤。
2. 檢查 `getParamStep(key)` 與 `getParamMin(key)`，確保小數倍數參數（如 `factor*` 設 `0.1`）步進與原版 Pine Script 一致。

## 步驟 3：編譯與發布驗證
1. 於 `frontend/` 執行 `npm run typecheck && npm run build` 確認零 TypeScript 錯誤。
2. 於本機預覽或瀏覽器實測勾選該指標，確認主／副圖線條、箭頭訊號、參數調整與圖例皆正常顯示。
3. 視需要執行 `git add`、`git commit` 與 `git push origin main`，觸發 `.github/workflows/deploy.yml` 自動更新 GitHub Pages。
