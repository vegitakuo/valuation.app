-- 日股加密檔。App 第一次收到日股請求時會自動建立，這個檔案供手動執行與查核。
-- 不更動 meta、blobs 兩張表。
CREATE TABLE IF NOT EXISTS jp_blobs (id TEXT PRIMARY KEY, version TEXT NOT NULL, fix INTEGER NOT NULL, created_at INTEGER NOT NULL, iv TEXT NOT NULL, ct TEXT NOT NULL, size INTEGER NOT NULL, UNIQUE (version, fix));
