// 加密資料區塊：伺服器只存密文，無法讀取內容
import { json, err, readJson, ensureSchema, isB64 } from '../../../lib/http.js';

const KINDS = new Set(['episode', 'sectors']);
const MAX_CT = 1_500_000;

export async function onRequestGet({ env }) {
  await ensureSchema(env.DB);
  const { results } = await env.DB.prepare('SELECT id, kind, label, created_at, size FROM blobs ORDER BY created_at DESC').all();
  return json({ items: results });
}

export async function onRequestPost({ request, env }) {
  await ensureSchema(env.DB);
  let body;
  try {
    body = await readJson(request, MAX_CT + 4096);
  } catch {
    return err('格式錯誤或檔案過大');
  }
  const { kind, label, iv, ct } = body || {};
  if (!KINDS.has(kind)) return err('kind 錯誤');
  if (typeof label !== 'string' || label.length < 1 || label.length > 60) return err('標籤需 1–60 字');
  if (!isB64(iv, 32) || !isB64(ct, MAX_CT)) return err('密文格式錯誤');
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO blobs (id, kind, label, created_at, iv, ct, size) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, kind, label, Date.now(), iv, ct, ct.length)
    .run();
  return json({ id });
}
