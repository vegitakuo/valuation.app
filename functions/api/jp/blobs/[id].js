import { json, err, ensureSchema } from '../../../../lib/http.js';

const UUID = /^[0-9a-f-]{36}$/;

export async function onRequestGet({ env, params, data }) {
  if (!data.isOwner) return err('沒有權限', 403);
  if (!UUID.test(params.id)) return err('id 錯誤');
  await ensureSchema(env.DB);
  const row = await env.DB.prepare('SELECT id, version, fix, created_at, iv, ct FROM jp_blobs WHERE id = ?').bind(params.id).first();
  if (!row) return err('找不到', 404);
  return json(row);
}

export async function onRequestDelete({ env, params, data }) {
  if (!data.isOwner) return err('沒有權限', 403);
  if (!UUID.test(params.id)) return err('id 錯誤');
  await ensureSchema(env.DB);
  // 完整檔底下還有修正檔時不能單獨刪除
  const r = await env.DB.prepare(
    `DELETE FROM jp_blobs WHERE id = ?1
     AND NOT (fix = 0 AND EXISTS (SELECT 1 FROM jp_blobs f WHERE f.version = jp_blobs.version AND f.fix > 0))`
  )
    .bind(params.id)
    .run();
  if (!r.meta.changes) {
    const row = await env.DB.prepare('SELECT id FROM jp_blobs WHERE id = ?').bind(params.id).first();
    return row ? err('請先刪除這個版本的修正檔', 409) : err('找不到', 404);
  }
  return json({ ok: true });
}
