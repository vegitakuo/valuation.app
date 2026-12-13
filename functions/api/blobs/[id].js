import { json, err, ensureSchema } from '../../../lib/http.js';

const UUID = /^[0-9a-f-]{36}$/;

export async function onRequestGet({ env, params }) {
  if (!UUID.test(params.id)) return err('id 錯誤');
  await ensureSchema(env.DB);
  const row = await env.DB.prepare('SELECT id, kind, label, created_at, iv, ct FROM blobs WHERE id = ?').bind(params.id).first();
  if (!row) return err('找不到', 404);
  return json(row);
}

export async function onRequestDelete({ env, params }) {
  if (!UUID.test(params.id)) return err('id 錯誤');
  await ensureSchema(env.DB);
  await env.DB.prepare('DELETE FROM blobs WHERE id = ?').bind(params.id).run();
  return json({ ok: true });
}
