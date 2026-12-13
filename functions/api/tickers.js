// 報價用代碼清單（明文，報價 Worker 需要讀取）
import { json, err, readJson } from '../../lib/http.js';

const SYM = /^[A-Z0-9.^-]{1,12}$/;

export async function onRequestGet({ env }) {
  const v = await env.KV.get('tickers', 'json');
  return json({ tickers: v || [] });
}

export async function onRequestPut({ request, env }) {
  let body;
  try {
    body = await readJson(request, 20000);
  } catch {
    return err('格式錯誤');
  }
  const list = body?.tickers;
  if (!Array.isArray(list) || list.length > 600) return err('清單錯誤');
  const clean = [...new Set(list.map((s) => String(s).toUpperCase().trim()))].filter((s) => SYM.test(s)).sort();
  await env.KV.put('tickers', JSON.stringify(clean));
  return json({ count: clean.length });
}
