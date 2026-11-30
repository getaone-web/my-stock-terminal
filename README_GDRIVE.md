# Google 雲端硬碟多機同步設定教學（零程式基礎完整圖解版）

本教學專為**完全沒有寫程式經驗**的使用者設計，帶你一步一步把 **StockPulse TW-US** 連結到你自己的 Google 雲端硬碟，讓 **Mac 與 Windows 多台電腦**自動同步你的自選股清單與所有圖表畫線（趨勢線、斐波那契、固定範圍成交量分佈圖），而且內建**樂觀鎖防互蓋機制**，兩台電腦同時畫線也不會互相覆蓋！

---

## 開始前你只需要知道這 3 件事

1. **完全免費，不需要綁定信用卡**：整個過程使用 Google Cloud 免費方案即可完成，個人看盤同步用量微乎其微，不會產生任何費用，也**絕對不需要**輸入信用卡號。
2. **不設定也能正常看盤**：如果你現在懶得設定，StockPulse 會自動以「純本機模式」正常運作，所有自選股與畫線都會安全儲存在電腦本機，日後隨時想跨機同步再回來照本篇設定即可。
3. **檔案會存放在哪裡？**
   連結成功後，程式會自動在你的 Google 雲端硬碟中尋找（若不存在則自動建立）以下資料夾與檔案：
   ```text
   我的雲端硬碟（My Drive）
   └── 投資
       └── 股票市場
           ├── watchlist.json          ← 你的自選股清單與介面偏好設定
           └── drawings
               ├── 2330.TW.json        ← 台積電的專屬畫線紀錄
               ├── NVDA.json           ← NVIDIA 的專屬畫線紀錄
               └── ...                 ← 每檔股票獨立分檔，互不干擾
   ```

> **時間預估**：第一次設定約需 **5～8 分鐘**；之後新增第二台電腦（例如家裡 Windows + 外出 Mac）只需 **1 分鐘**，完全不用重新申請！

---

## 步驟一：免費建立 Google Cloud 專案（免綁信用卡）

1. 用瀏覽器打開 **Google Cloud Console**：👉 [https://console.cloud.google.com/](https://console.cloud.google.com/)
2. 登入你平常存放股票資料的 **Google 帳號**。
   - 如果是第一次進入，畫面可能會跳出服務條款視窗，勾選同意並按「同意並繼續（Agree and continue）」即可。
   - **如果上方跳出「免費試用 / 啟用帳單」橫幅，請直接略過不要點，完全不需要綁信用卡。**
3. 點擊畫面最上方（Google Cloud 標誌右側）的**專案下拉選單（Select a project）**。
4. 在彈出的視窗右上角，點擊 **「新增專案（New Project）」**。
5. 填寫專案名稱，例如：`StockPulse-Sync`（位置 / Location 維持預設「無機構 / No organization」即可）。
6. 點擊 **「建立（Create）」**，等待約 5～10 秒建立完成。
7. 建立完成後，點擊右上角通知鈴鐺裡的 **「選取專案（Select Project）」**，確認畫面最上方的專案名稱已經切換成 `StockPulse-Sync`。

---

## 步驟二：啟用 Google Drive API

接下來要幫這個專案打開存取 Google 雲端硬碟的開關：

1. 點擊左上角的三條橫線選單（導覽選單），選擇 **「API 和服務（APIs & Services）」→「程式庫（Library）」**。
2. 在中間的搜尋欄輸入：`Google Drive API`，按 Enter。
3. 在搜尋結果中點擊 **「Google Drive API」**（藍色／彩色雲端硬碟圖示那一個）。
4. 點擊藍色的 **「啟用（Enable）」** 按鈕，等待幾秒鐘跳轉到管理頁面即代表啟用成功。

---

## 步驟三：設定 OAuth 同意畫面，並切換為「正式版」永久解除 7 天過期限制

> **⭐ 本步驟最關鍵！**
> Google 預設會把新應用程式放在「測試模式（Testing）」，在測試模式下你的登入憑證**每 7 天就會強制過期**（屆時會跳出授權過期錯誤要求重登）。只要照下面教學切換為 **`In production`（正式版）**，就能**永久免除 7 天重登的麻煩**！

Google 目前正在陸續將介面更新為「Google Auth Platform」，以下同時提供新版與舊版按鈕名稱方便對照：

### 3-1. 完成基本資訊設定
1. 點擊左上角選單，進入 **「Google Auth Platform」**（若側邊欄仍顯示舊版，請點 **「API 和服務（APIs & Services）」→「OAuth 同意畫面（OAuth consent screen）」**）。
2. 如果看到 **「開始使用（Get Started）」** 按鈕，點擊它開始精靈設定：
   - **應用程式資訊（App Information）**：
     - 應用程式名稱（App name）：輸入 `StockPulse TW-US`
     - 使用者支援電子郵件（User support email）：下拉選擇你自己的 Gmail
   - **目標對象（Audience / User Type）**：
     - 選擇 **「外部（External）」**（個人一般 `@gmail.com` 帳號只能選外部）
   - **聯絡資訊（Contact Information）**：
     - 輸入你自己的 Gmail 信箱
   - **完成（Finish）**：
     - 勾選同意 Google API 政策 → 點擊 **「繼續（Continue）」→「建立（Create）」**。

### 3-2. ⭐ 切換為 `In production`（正式版）解除 7 天過期限制
1. 在左側選單點擊 **「目標對象（Audience）」**（舊版介面在 **「OAuth 同意畫面（OAuth consent screen）」** 最上方）。
2. 找到 **「發佈狀態（Publishing status）」** 區塊，目前會顯示「測試中（Testing）」。
3. 點擊下方的 **「發佈應用程式（Publish App）」** 按鈕。
4. 跳出確認視窗詢問是否要推送至正式環境（Push to production）時，直接點擊 **「確認（Confirm）」**。
5. 確認發佈狀態已變成 **「正式版（In production）」**！

> **💡 安心說明：需要送審 Google 官方驗證嗎？**
> **完全不需要！** 切換成 `In production` 後，頁面上可能會出現提示要你「準備驗證（Prepare for verification）」——**請直接忽略，千萬不用送審**。
> 因為這個小工具只有你自己使用，不對外公開給陌生人，只要處於 `In production` 狀態，你的 Refresh Token 就會**長期有效不再 7 天過期**；唯一的差別只是首次登入時 Google 會顯示一次「尚未驗證」提醒頁（步驟六會教你點兩下通過）。

---

## 步驟四：新增 `.../auth/drive` 雲端硬碟權限範圍

1. 在 Google Auth Platform 左側選單點擊 **「資料存取（Data Access）」**（舊版介面在 OAuth 同意畫面的 **「編輯應用程式（Edit App）」→「範圍（Scopes）」**）。
2. 點擊 **「新增或移除範圍（Add or remove scopes）」**。
3. 在右側展開的清單中，在篩選欄位輸入 `auth/drive`，勾選以下這一項：
   - **`https://www.googleapis.com/auth/drive`**（說明通常為「查看、編輯、建立及刪除您所有的 Google 雲端硬碟檔案」）
   - （如果在清單裡沒看到，也可以拉到最下方「手動新增範圍（Manually add scopes）」，直接貼上 `https://www.googleapis.com/auth/drive` 後點「新增至表格（Add to table）」）
4. 點擊左下角的 **「更新（Update）」**，回到主畫面後記得按最下方的 **「儲存（Save）」**！

> **為什麼要選 `.../auth/drive` 而不是較小的 `drive.file`？**
> 因為 Google 的 `drive.file` 權限有一個限制：**它完全看不見你原本就在雲端硬碟建好的資料夾**。如果你原本就已經有 `投資 / 股票市場` 資料夾，或是未來要從第二台電腦找到第一台電腦的資料夾，使用 `.../auth/drive` 才能正確定位既有的 **`投資 / 股票市場`** 資料夾。
> 請放心，**StockPulse 完全只在你自己的電腦上執行**，沒有任何第三方伺服器，程式碼只會讀寫 `投資 / 股票市場` 底下的 `watchlist.json` 與 `drawings/*.json`，絕對不會動到你雲端硬碟裡的其他文件或照片。

---

## 步驟五：建立「電腦版應用程式」憑證並放入 `.secrets/credentials.json`

1. 在 Google Auth Platform 左側選單點擊 **「用戶端（Clients）」**（舊版介面為 **「API 和服務（APIs & Services）」→「憑證（Credentials）」**）。
2. 點擊上方 **「建立用戶端（Create client）」**（舊版為 **「+ 建立憑證（+ Create Credentials）」→「OAuth 用戶端 ID（OAuth client ID）」**）。
3. **應用程式類型（Application type）**：下拉選擇 **「電腦版應用程式（Desktop app）」**。
   - ⚠️ **務必選「電腦版應用程式（Desktop app）」**，不要選網頁應用程式（Web application），否則會出現 `redirect_uri_mismatch` 錯誤！
4. 名稱（Name）：輸入 `StockPulse Desktop`，點擊 **「建立（Create）」**。
5. 建立完成後會跳出視窗，點擊右下角的 **「下載 JSON（Download JSON）」**（如果不小心關掉了，也可以在用戶端清單最右邊點下載圖示再下載一次）。
6. 找到剛下載的檔案（檔名通常長得像 `client_secret_123456789-xxxx.apps.googleusercontent.com.json`），將它**重新命名為**：
   ```text
   credentials.json
   ```
7. 將重新命名後的 `credentials.json` 放進專案內的 **`.secrets`** 資料夾：
   ```text
   stockpulse-tw-us/
   └── .secrets/
       └── credentials.json    ← 放在這裡！
   ```

### 找不到 `.secrets` 資料夾怎麼辦？
因為資料夾名稱開頭有個小數點（`.`），系統預設可能會隱藏它：
- **Mac 使用者**：打開 Finder 進入 `stockpulse-tw-us` 資料夾，同時按下鍵盤 **`Command + Shift + .`（句號）**，隱藏的 `.secrets` 資料夾就會立刻現身！
- **Windows 使用者**：打開檔案總管進入 `stockpulse-tw-us` 資料夾，點擊上方選單 **「檢視（View）」→「顯示（Show）」→ 勾選「隱藏的項目（Hidden items）」**（Windows 10 在上方「檢視」頁籤直接勾選「隱藏的項目」）。
  - ⚠️ **Windows 特別提醒**：順便在同一個選單勾選 **「副檔名（File name extensions）」**，確認檔名真的是 `credentials.json`，而不是不小心變成 `credentials.json.json`！

---

## 步驟六：首次登入授權（如何通過「Google 尚未驗證此應用程式」畫面）

1. 啟動 StockPulse TW-US（Mac 雙擊 `start_mac.command`、Windows 雙擊 `start_win.bat`）。
2. 在看盤畫面右上角，點擊 **「連結 Google 雲端硬碟」**（或同步狀態按鈕）。
3. 電腦會自動用瀏覽器打開 Google 登入頁面，選擇你的 Google 帳號。
4. 這時螢幕會出現一個三角形驚嘆號警告頁：**「Google 尚未驗證這個應用程式（Google hasn't verified this app）」**。
   - **別緊張！這是完全正常的！** 因為這個憑證是你剛才在步驟五自己申請的個人小工具，沒有提交給 Google 商業團隊審核。
   - 請照這 3 下點擊即可安全通過：
     1. 點擊左下角不起眼的灰色字 **「進階（Advanced）」**。
     2. 展開後，點擊最下方的連結 **「前往 StockPulse TW-US（不安全） / Go to StockPulse TW-US (unsafe)」**。
     3. 在下一個權限確認頁，勾選允許 Google 雲端硬碟存取，並點擊 **「繼續（Continue）」**。
5. 當瀏覽器出現英文字 **`The authentication flow has completed. You may close this window.`** 時，代表授權大功告成！直接關閉該瀏覽器分頁即可。
6. 回到 StockPulse 畫面，右上角同步燈號會變成**綠色「已同步」**，系統也已經自動在 `.secrets/` 產生 `token.json`，並自動定位（或建立）你雲端硬碟的 **`投資 / 股票市場 / drawings`** 資料夾！

---

## 步驟七：Mac + Windows 第二台電腦共用同步設定（1 分鐘搞定）

如果你同時有公司 Windows 電腦與家裡 Mac 筆電，想讓兩台電腦共用同一份自選股與畫線：

1. **完全不用重做步驟一到步驟五！**
2. 把第一台電腦裡已經放好的 **`.secrets/credentials.json`** 檔案，透過安全的方式（例如 USB 隨身碟、AirDrop 或私密傳輸）複製到第二台電腦的 **`stockpulse-tw-us/.secrets/credentials.json`**。
   - ⚠️ **只需要複製 `credentials.json`，不需要複製 `token.json`**，讓每台電腦各自登入產生自己的 `token.json` 最穩定。
3. 在第二台電腦啟動 StockPulse，點擊右上角 **「連結 Google 雲端硬碟」**，用**同一個 Google 帳號**登入並照步驟六點「進階 → 前往 → 繼續」。
4. 登入完成後，第二台電腦就會自動找到雲端既有的 `投資 / 股票市場` 資料夾，自動把第一台電腦的自選股與所有畫線同步下來！

### 兩台電腦同時改到同一檔股票會互蓋嗎？
**不會！** StockPulse 內建「樂觀鎖防互蓋保護」：
- 每次上傳前都會先核對 Google 雲端硬碟該檔案的最新修改時間（`modifiedTime`）。
- 如果你在 Mac 畫了一條台積電趨勢線，忘記同步又跑去 Windows 畫了另一條斐波那契線，系統會立刻攔截覆蓋並彈出**「同步衝突解決視窗」**。
- 只要點擊 **「自動合併（推薦）」**，程式就會以每條畫線的獨立編號智慧合併，**把 Mac 和 Windows 畫的所有線條 100% 完整保留下來**！

---

## 常見問題排解（FAQ）

### Q1：畫面提示「Google 授權已過期（auth_expired / invalid_grant）」怎麼辦？
- **最常見原因**：步驟三忘記將 OAuth 同意畫面從「測試中（Testing）」切換成 **「正式版（In production）」**，導致 7 天後憑證被 Google 自動撤銷。
- **解決方式**：
  1. 先回到 Google Cloud Console →「Google Auth Platform」→「目標對象（Audience）」，確認發佈狀態已按 **「發佈應用程式（Publish App）」** 成為 `In production`。
  2. 回到 StockPulse 點擊右上角 **「重新授權 Google 雲端硬碟」** 重新登入一次（如果仍有問題，可先手動刪除 `.secrets/token.json` 後再點授權）。

### Q2：我的雲端硬碟資料夾名稱不是「投資 / 股票市場」，可以自訂嗎？
可以！在專案根目錄將 `.env.example` 複製一份並改名為 `.env`，用記事本打開修改這兩行後重啟程式即可：
```env
GDRIVE_ROOT_FOLDER=投資
GDRIVE_SUB_FOLDER=股票市場
```
例如想存到 `理財 / 台美股看盤`，就改成 `GDRIVE_ROOT_FOLDER=理財` 與 `GDRIVE_SUB_FOLDER=台美股看盤`。

### Q3：點授權時瀏覽器跳出「錯誤 400：redirect_uri_mismatch」？
這代表步驟五建立憑證時選成了「網頁應用程式（Web application）」。請回到 Google Cloud Console 的「用戶端（Clients）」頁面，重新建立一個類型為 **「電腦版應用程式（Desktop app）」** 的憑證，下載覆蓋 `.secrets/credentials.json` 即可解決。

### Q4：網路斷線或沒有網路時，會不會遺失我剛畫的線？
**絕對不會。** 你在圖表上畫的每一條線與增刪的自選股，都會第一時間安全寫入電腦本機（`data/local_state/`），即使完全斷網也能照常看盤與畫線；等網路恢復後再點「同步」按鈕，系統就會自動把本機未上傳的修改補傳至雲端。

---

## 🔒 資安保護提醒

- **`.secrets/credentials.json`** 與 **`.secrets/token.json`** 相當於你個人 Google 雲端硬碟的鑰匙，**絕對不要**傳給陌生人、貼到公開論壇或上傳到公開的 GitHub 儲存庫。
- 本專案的 `.gitignore` 已經預設將整個 `.secrets/` 資料夾排除在版本控制之外，保護你的憑證不會意外外流。
- 如果你日後不再使用同步功能，隨時可以到 [Google 帳號第三方存取權管理](https://myaccount.google.com/permissions) 移除 `StockPulse TW-US` 的授權，並刪除本機 `.secrets/token.json`。
