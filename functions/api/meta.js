// 加密參數：salt（明文，本身不是秘密）與 verifier（用金鑰加密的固定字串，用來判斷密語是否正確）
import { json, err, readJson, ensureSchema, isB64 } from '../../lib/http.js';

export async function onRequestGet({ env }) {
  await ensureSchema(env.DB);
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'crypto'").first();
  return json(row ? JSON.parse(row.v) : {});
}

export async function onRequestPost({ request, env }) {
  await ensureSchema(env.DB);
  let body;
  try {
    body = await readJson(request, 4096);
  } catch {
    return err('格式錯誤');
  }
  const { salt, iterations, verifier } = body || {};
  if (!isB64(salt, 64) || !Number.isInteger(iterations) || iterations < 600000 || iterations > 5000000) return err('參數錯誤');
  if (!verifier || !isB64(verifier.iv, 32) || !isB64(verifier.ct, 512)) return err('參數錯誤');
  const v = JSON.stringify({ salt, iterations, verifier: { iv: verifier.iv, ct: verifier.ct } });
  const r = await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('crypto', ?)").bind(v).run();
  if (!r.meta.changes) return err('已設定過密語', 409);
  return json({ ok: true });
}

// 重設：刪除密語設定與全部加密資料（忘記密語時使用）
export async function onRequestDelete({ request, env }) {
  await ensureSchema(env.DB);
  let body;
  try {
    body = await readJson(request, 256);
  } catch {
    return err('格式錯誤');
  }
  if (body?.confirm !== 'DELETE ALL') return err('需要確認字串');
  await env.DB.batch([env.DB.prepare('DELETE FROM blobs'), env.DB.prepare('DELETE FROM jp_blobs'), env.DB.prepare("DELETE FROM meta WHERE k = 'crypto'")]);
  await env.KV.delete('tickers');
  return json({ ok: true });
}
