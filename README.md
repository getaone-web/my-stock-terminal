# StockPulse TW-US｜台美股個人極簡看盤系統

**StockPulse TW-US** 是一套專為台股與美股投資人設計的**本機端個人看盤軟體**。介面融合 Google 財經的極簡無廣告質感與 TradingView 的專業互動圖表體驗，所有資料與畫線皆儲存在您自己的電腦中，並支援透過您的 **Google 雲端硬碟**在 Mac 與 Windows 之間自動安全同步。

---

## 核心特色

- **台美股整合看盤**：支援台灣上市（`.TW`）、上櫃（`.TWO`，如 `8299.TWO` 群聯）與美股（如 `NVDA`、`PLTR`、`AAPL`），搜尋框輸入代碼或中文名稱即可即時自動補完加入自選股。
- **台美股漲跌顏色自由切換**：內建「依市場習慣（台股紅漲綠跌、美股綠漲紅跌）」、「統一紅漲綠跌」、「統一綠漲紅跌」三種模式，並支援**深色（預設）與淺色**雙主題即時切換。
- **專業互動 K 線圖表（TradingView Lightweight Charts v5）**：
  - 支援**日線／週線／月線**切換，K 線、成交量與十字游標即時連動。
  - 內建手繪**趨勢線**、**斐波那契回撤線**、**固定範圍成交量分佈圖（FRVP）**與一鍵開關**可視範圍成交量分佈圖（VRVP）**，切換週期時畫線座標自動對齊交易日。
  - 內建 6 大常用技術指標：**SMA、EMA、Supertrend、MACD、RSI、KD**，並開放自由擴充由 TradingView Pine Script 轉譯的自訂指標外掛。
- **核心基本面與財經新聞**：右側可收合資訊面板提供本益比（PE）、預估本益比、EPS、總市值、營收年增率（YoY）、殖利率、52 週區間位階，以及最新 10 則相關財經新聞摘要。
- **盤中智慧輪詢與離線快取**：開盤時自動定時更新報價，休市時自動暫停輪詢省額度；所有資料均以 SQLite 本機快取，網路偶發異常時仍能平滑檢視最新快取資料。
- **Google 雲端硬碟多機防互蓋同步**：Mac 與 Windows 同步共用您的自選股、畫線與偏好設定；採用樂觀鎖衝突偵測，若兩台電腦同時修改，會跳出友善視窗讓您一鍵「自動合併」，絕不默默覆蓋心血。

---

## 事前準備（僅需安裝一次）

在首次啟動之前，請確認您的電腦已安裝以下兩套免費基礎工具（若已安裝可略過）：

1. **Python 3.10 以上版本**
   - 前往官網下載：[https://www.python.org/downloads/](https://www.python.org/downloads/)
   - **Windows 使用者特別注意**：安裝精靈第一頁底部請務必勾選 **「Add python.exe to PATH」**，再點擊 Install Now。
2. **Node.js（LTS 長期支援版）**
   - 前往官網下載：[https://nodejs.org/](https://nodejs.org/)
   - 選擇左側標示 **LTS** 的版本下載並一路點擊「下一步」安裝即可。

---

## 一鍵啟動方式

首次啟動時，腳本會自動建立獨立的 Python 虛擬環境並安裝必要套件（約需 1–3 分鐘），之後每次啟動僅需數秒。

### Mac 使用者

1. 打開 `stockpulse-tw-us` 專案資料夾，直接**雙擊 `start_mac.command`**。
2. 服務就緒後，系統會自動用預設瀏覽器開啟 `http://localhost:5173`。
3. 看盤結束後，在終端機視窗按 **`Ctrl + C`** 或直接關閉該終端機視窗，即可自動清理並停止前後端服務。

> **若雙擊 `start_mac.command` 時出現「無法打開，因為無法驗證開發者」或權限不足**：
> - 方法一：對 `start_mac.command` 按「右鍵」→ 點選「打開（Open）」→ 再次點選「打開」。
> - 方法二：開啟「終端機（Terminal）」，輸入以下指令賦予執行權限後再雙擊：
>   ```bash
>   chmod +x /路徑/到/stockpulse-tw-us/start_mac.command
>   ```

### Windows 使用者

1. 打開 `stockpulse-tw-us` 專案資料夾，直接**雙擊 `start_win.bat`**。
2. 服務就緒後，系統會自動開啟預設瀏覽器進入 `http://localhost:5173`。
3. 看盤結束後，回到黑色啟動視窗按**任意鍵**，即可自動安全關閉前後端背景視窗。

---

## 介面快速操作指南

| 區域 | 常用操作說明 |
| --- | --- |
| **左欄｜自選股** | 頂部搜尋框輸入 `2330`、`台積`、`8299`、`NVDA` 等即可加入並切換查看；上方可篩選「全部 / 台股 / 美股」；滑鼠移到清單列右側可點擊垃圾桶移除。 |
| **頂部導覽列** | 切換 **日線 / 週線 / 月線**、切換 **漲跌紅綠規則**、切換 **深淺色主題**、查看／執行 **Google 雲端硬碟同步**，以及一鍵收合右側面板釋放最大看圖空間。 |
| **中欄｜互動圖表** | 點選工具列畫出趨勢線、斐波那契、FRVP 或切換 VRVP 與技術指標；選中畫線後可拖曳端點微調，按 `Delete` 或 `Backspace` 刪除，繪製中按 `Escape` 取消。畫線完成後會自動儲存並同步。 |
| **右欄｜基本面與新聞** | 切換「基本面」查看 2×2 核心財務指標與 52 週位階，切換「財經新聞」瀏覽最新 10 則相關報導並點擊開啟原文。 |

---

## 選填設定：FinMind Token 與 Google 雲端硬碟同步

### 1. 提高台股歷史資料額度（選填）

不設定任何金鑰也能直接使用本系統；若您想提高台股歷史 K 線與月營收查詢額度，可至 [FinMind](https://finmindtrade.com/) 免費註冊並複製 Token：

1. 將專案根目錄的 `.env.example` 複製一份並重新命名為 `.env`。
2. 在 `.env` 中填入您的 Token：
   ```env
   FINMIND_TOKEN=貼上您的FinMind_Token
   ```
3. 重新啟動看盤軟體即可生效。

### 2. 開啟 Google 雲端硬碟多機自動同步（Mac + Windows）

在尚未設定 Google 憑證前，StockPulse 會以**純本機模式**正常運作，所有自選股與畫線皆保存在本機 `data/local_state/`。

若希望在公司／家裡的 Mac 與 Windows 電腦間自動同步至您 Google 雲端硬碟的 **`投資 / 股票市場`** 資料夾，請參考我們為完全零程式基礎使用者準備的圖文步驟手冊：

👉 **詳細設定教學請見：[README_GDRIVE.md](./README_GDRIVE.md)**

完成設定並將憑證存入 `.secrets/credentials.json` 後，點擊介面右上角的雲端狀態鈕即可完成連結。當兩台電腦同時修改同一檔畫線或自選股時，系統會自動攔截並跳出衝突解決視窗，選擇 **「自動合併（推薦）」** 即可完整保留雙方心血。

---

## 進階擴充：用 AI 將 TradingView Pine Script 轉譯為專屬指標外掛

StockPulse 支援**零前端修改**的 Python 指標外掛機制！只要將轉譯好的 `.py` 檔案放進 `backend/custom_indicators/` 資料夾並重啟後端，前端的「技術指標」選單就會自動出現該指標，連參數調整與買賣箭頭訊號都一併支援。

系統已內建一份範例檔 `backend/custom_indicators/example_ema_cross.py` 供參考。

### 一鍵請 AI 幫您轉譯的提示詞範本

只要從 TradingView 複製您喜歡的公開指標（Pine Script 程式碼），搭配下方提示詞貼給 ChatGPT、Claude 或 Gemini，將生成的 `.py` 檔案存進 `backend/custom_indicators/`（例如 `my_strategy.py`）再重啟即可使用：

````markdown
請幫我把以下 TradingView Pine Script 指標轉譯成 StockPulse TW-US 的 Python 自訂指標外掛，並遵守以下嚴格規格：

1. 檔案需放在 `backend/custom_indicators/`，檔名請幫我取一個簡短的英文小寫名稱（例如 `my_indicator.py`）。
2. 開頭加上 `from __future__ import annotations`。
3. 類別必須繼承 `from app.indicators.base import BaseIndicator`，並使用以下 Pydantic 模型回傳結果：
   `from app.models.schemas import IndicatorHistogramPoint, IndicatorLinePoint, IndicatorMarker, IndicatorResult, IndicatorSeriesOutput`
4. 類別需定義以下屬性：
   - `id: str`（唯一英文小寫識別碼，例如 `"my_ema_cross"`）
   - `name: str`（台灣繁體中文顯示名稱）
   - `description: str`（簡短繁體中文說明）
   - `overlay: bool`（`True` 疊加在主 K 線圖上；`False` 顯示在獨立副圖）
   - `default_params: dict[str, int | float]`（可調參數預設值，全部為數字型別）
5. 實作方法 `compute(self, df: pd.DataFrame, params: dict) -> IndicatorResult`：
   - 輸入 `df` 包含欄位：`time`（字串 `YYYY-MM-DD`）、`open`、`high`、`low`、`close`、`volume`（浮點數）。
   - 使用 `pandas` 與 `numpy` 計算，並將 `NaN` 轉為 `None`（不要直接輸出 `float('nan')`）。
   - 折線請輸出 `IndicatorSeriesOutput(key=..., label=..., series_type="line", color="#38BDF8", line_width=2, line_style="solid", data=[IndicatorLinePoint(time=..., value=...)])`。
   - 柱狀圖請輸出 `series_type="histogram"` 搭配 `IndicatorHistogramPoint(time=..., value=..., color=...)`。
   - 買賣箭頭訊號請輸出 `IndicatorMarker(time=..., position="belowBar"|"aboveBar", color=..., shape="arrowUp"|"arrowDown"|"circle", text="買"|"賣")`。
   - 若為副圖且有超買／超賣水平參考線，請填入 `reference_lines=[...]` 與 `pane_group=self.id`。

以下是我想轉譯的 Pine Script 程式碼：
```pinescript
（請在此貼上 TradingView Pine Script 程式碼）
```
````

---

## 常見問題排解（FAQ）

- **啟動後瀏覽器顯示「無法連線至本機後端服務」？**
  - 初次啟動或剛開機時後端可能需要幾秒鐘初始化，請稍候 3–5 秒後點擊畫面上的「重新連線」。
  - Mac 使用者可檢查 `data/logs/backend.log` 確認是否有套件缺失或連接埠 `8000` 被其他程式佔用。
- **為什麼休市期間報價沒有一直跳動？**
  - 為了避免過度消耗免費公開行情額度，系統會自動判斷台北與紐約交易所開休市時間（自動處理美股夏令／冬令時）；休市期間會暫停自動輪詢，您隨時可點左側清單上方的「重新整理」手動更新。
- **部分冷門股票的基本面欄位顯示 `—`？**
  - 免費公開資料源偶有缺漏特定財務比率（如部分上櫃股或 ETF 無本益比／營收年增率），系統會自動以 `—` 呈現且不影響其他看盤功能。
- **如何完整備份我的自選股與畫線？**
  - 除了啟用 Google 雲端硬碟自動同步外，您也可以隨時直接複製整個 `data/local_state/` 資料夾作為本機備份。

---

## 資料來源與免責聲明

- **行情與新聞來源**：台灣證券交易所（TWSE）、櫃買中心、FinMind、Yahoo Finance 與 Google News 公開資訊。
- **免責聲明**：本系統僅供個人研究與看盤輔助使用，所有報價、基本面、技術指標與新聞資訊皆可能存在延遲或誤差，不構成任何投資建議；投資決策請自行評估風險並以券商正式下單系統報價為準。
