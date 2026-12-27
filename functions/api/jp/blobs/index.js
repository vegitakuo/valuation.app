// 日股加密檔：和美股分開存在 jp_blobs，只有擁有者能讀寫。
// 用獨立資料表而不是 blobs 的新 kind：舊版 App 與舊的部署網址共用同一個資料庫，查 blobs 時不會碰到日股。
import { json, err, readJson, ensureSchema, isB64 } from '../../../../lib/http.js';

const VERSION = /^20\d{2}Q[1-4]$/;
const MAX_CT = 1_500_000;

export async function onRequestGet({ env, data }) {
  if (!data.isOwner) return err('沒有權限', 403);
  await ensureSchema(env.DB);
  const { results } = await env.DB.prepare('SELECT id, version, fix, created_at, size FROM jp_blobs ORDER BY version DESC, fix ASC').all();
  return json({ items: results });
}

export async function onRequestPost({ request, env, data }) {
  if (!data.isOwner) return err('沒有權限', 403);
  await ensureSchema(env.DB);
  let body;
  try {
    body = await readJson(request, MAX_CT + 4096);
  } catch {
    return err('格式錯誤或檔案過大');
  }
  const { version, fix, iv, ct } = body || {};
  if (typeof version !== 'string' || !VERSION.test(version)) return err('版本名稱錯誤');
  if (!Number.isInteger(fix) || fix < 0 || fix > 99) return err('修正編號錯誤');
  if (!isB64(iv, 32) || !isB64(ct, MAX_CT)) return err('密文格式錯誤');
  const id = crypto.randomUUID();
  // 同一條 SQL 內檢查：同版本同編號不覆蓋；修正檔必須有對應的完整檔
  const r = await env.DB.prepare(
    `INSERT OR IGNORE INTO jp_blobs (id, version, fix, created_at, iv, ct, size)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
     WHERE ?3 = 0 OR EXISTS (SELECT 1 FROM jp_blobs WHERE version = ?2 AND fix = 0)`
  )
    .bind(id, version, fix, Date.now(), iv, ct, ct.length)
    .run();
  if (!r.meta.changes) return err(fix ? '找不到對應的完整檔，或這個修正編號已存在' : `${version} 已存在，不會覆蓋`, 409);
  return json({ id });
}
