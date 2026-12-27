export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function err(message, status = 400) {
  return json({ error: message }, status);
}

export async function readJson(request, maxBytes) {
  const text = await request.text();
  if (text.length > maxBytes) throw new Error('payload too large');
  return JSON.parse(text);
}

let schemaReady = false;
export async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
    db.prepare(
      'CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, iv TEXT NOT NULL, ct TEXT NOT NULL, size INTEGER NOT NULL)'
    ),
    // 日股：同 migrations/0001_jp_blobs.sql
    db.prepare(
      'CREATE TABLE IF NOT EXISTS jp_blobs (id TEXT PRIMARY KEY, version TEXT NOT NULL, fix INTEGER NOT NULL, created_at INTEGER NOT NULL, iv TEXT NOT NULL, ct TEXT NOT NULL, size INTEGER NOT NULL, UNIQUE (version, fix))'
    ),
  ]);
  schemaReady = true;
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
export function isB64(s, maxLen) {
  return typeof s === 'string' && s.length > 0 && s.length <= maxLen && B64.test(s);
}
