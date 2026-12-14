# 估值追蹤 App（Cloudflare Pages + D1 + KV + Access）

手機 PWA。估值資料在手機端加密後才上傳，伺服器只存密文；即時報價由排程 Worker 從 Finnhub 取得。

## 架構

| 部分 | 位置 | 內容 |
|---|---|---|
| 前端 PWA | `public/` | 解鎖、解密、計算、畫面（全部在手機上執行） |
| API | `functions/` | 存取密文（D1）、代碼清單與報價（KV）；每個請求驗證 Access JWT |
| 報價排程 | `quote-worker/` | 每分鐘抓 45 支，約 4 分鐘輪完全部代碼 |

存放內容：

- D1：salt、驗證用密文、每筆上傳的密文與標籤（標籤是明文，例如「2026Q3 307-312期」）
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
   部署後到該 Worker 的 Settings → Variables and Secrets → 新增 Secret `FINNHUB_KEY`（Finnhub 免費金鑰）。
8. **驗證**：用無痕視窗開正式網址與一個預覽網址，都應停在 Access 登入頁。

## 手機使用

1. 開網址 → Access 登入 → 設定密語（至少 12 字元）。
2. 設定 → 上傳估值 JSON（含 `stocks` 陣列），再上傳板塊對照 JSON（`{"sectors": {"RTX": "工業"}}`）。
3. Safari「分享 → 加入主畫面」，或 Chrome「安裝應用程式」。

每季：上傳新一季 JSON，舊快照保留，可在「設定」切換，個股頁顯示歷次快照比較。

## 本機開發

```
echo LOCAL_DEV=1 > .dev.vars
npx wrangler pages dev --port 8788
```
`LOCAL_DEV=1` 只在 localhost 生效；正式環境不要設定。
