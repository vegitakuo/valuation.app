# 估值追蹤 App（Cloudflare Pages + D1 + KV + Access）

手機 PWA。估值資料在手機端加密後才上傳，伺服器只存密文；即時報價由排程 Worker 從 Yahoo Finance（非官方 spark 介面，免金鑰）取得。

## 架構

| 部分 | 位置 | 內容 |
|---|---|---|
| 前端 PWA | `public/` | 解鎖、解密、計算、畫面（全部在手機上執行） |
| API | `functions/` | 存取密文（D1）、代碼清單與報價（KV）；每個請求驗證 Access JWT |
| 報價排程 | `quote-worker/` | 每分鐘一輪，每次請求 20 支，171 支共 9 次請求 |

存放內容：

- D1：salt、驗證用密文、每筆上傳的密文與標籤（標籤是明文，例如「2026Q3 307-312期」）
- D1 `jp_blobs`：日股檔的密文、版本名稱（例如 2026Q4）與修正編號。只有擁有者能讀寫，唯讀帳號一律 403
- KV：`tickers` 代碼清單（明文）、`quotes` 報價
- 不存：密語、金鑰、任何估值數字的明文

加密：PBKDF2-SHA256 600,000 次 → AES-256-GCM，gzip 後加密，每次隨機 IV。

## 部署步驟

1. **D1**：Cloudflare 後台 → Storage & Databases → D1 → Create，名稱 `valuation`，複製 Database ID。
2. **KV**：Storage & Databases → KV → Create，名稱 `valuation-kv`，複製 Namespace ID。
3. **填入 ID**：`wrangler.toml` 的 `database_id`、KV `id`；`quote-worker/wrangler.toml` 的 KV `id`（同一個）。
4. **Pages**：Workers & Pages → Create → Pages → Connect to Git → 選此倉庫。
   - Build command：留空
   - Build output directory：`public`
5. **Access**：Zero Trust → Access → Applications → Add → Self-hosted。
   - Domain：`<專案名>.pages.dev` 與 `*.<專案名>.pages.dev`（預覽網址）
   - Policy：Allow，Include → Emails → 你的 email
   - 建好後複製 Application Audience (AUD) Tag；團隊網域（xxx.cloudflareaccess.com）在 Zero Trust → Settings 頁面
6. **填入 Access 參數**：`wrangler.toml` 的 `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`；`ALLOWED_EMAIL` 在 Pages 專案 Settings → Variables and Secrets 新增為 Secret（不寫進公開倉庫），多人用逗號分隔，第一個為擁有者（可上傳、刪除），其餘唯讀。三者缺一時網站一律回 503（拒絕存取）。
7. **報價 Worker**：Workers & Pages → Create → Worker → Import a repository → 同一倉庫，Root directory 設 `quote-worker`。
8. **驗證**：用無痕視窗開正式網址與一個預覽網址，都應停在 Access 登入頁。

## 手機使用

1. 開網址 → Access 登入 → 設定密語（至少 12 字元）。
2. 設定 → 上傳估值 JSON（含 `stocks` 陣列），再上傳板塊對照 JSON（`{"sectors": {"RTX": "工業"}}`）。
3. Safari「分享 → 加入主畫面」，或 Chrome「安裝應用程式」。

每季：上傳新一季 JSON，舊快照保留，可在「設定」切換，個股頁顯示歷次快照比較。

## 部署新版時

- 改過 `public/` 的檔案，要把 `public/sw.js` 的 `CACHE` 版本號加 1。開著舊版的手機要靠這個版本號變動，才會出現「App 有新版」提示。

## 日股

- 只有擁有者看得到「美股／日股」切換。日股資料、端點（`/api/jp/blobs`）與資料表（`jp_blobs`）都和美股分開。
- 不放進報價代碼清單，頁面只顯示檔案裡的收盤價。
- 上傳：設定 → 上傳資料，選 `market` 為 `JP` 的 JSON，先看檢查結果與 EPS 差異，按確認才加密上傳。
- 每季一個版本，同名版本不會覆蓋，也不用先刪舊檔。上傳同一季的檔案時逐項比對（`public/js/jpdiff.js`）：相同的略過，舊檔空白的補上，數字不同的用新值；只把有變動的個股另存成修正檔。
- 舊值留在原來的檔案裡，個股頁的「更正紀錄」列出舊值與現在用的值。刪除修正檔就整批撤回。資料日比 App 裡舊的檔案不能加入。
- 檔案格式見 `public/js/jp.js` 開頭。價值區間不存在檔案裡，由手機用 EPS × PE 計算；檔案的 PE 統計值會用月底資料重算核對。
- 每季 PB、沿用舊財測的月份、業種 EPS 增速都放在同一個加密的日股檔裡（選填欄位）。業種 EPS 增速只能給擁有者看，數字不要寫進程式、測試或這個公開倉庫。
- 資料表第一次使用時自動建立，同 `migrations/0001_jp_blobs.sql`；還原用 `0001_jp_blobs_down.sql`。

## 本機開發

```
echo LOCAL_DEV=1 > .dev.vars
npx wrangler pages dev --port 8788
```
`LOCAL_DEV=1` 只在 localhost 生效；正式環境不要設定。
