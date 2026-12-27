export class AuthError extends Error {}
export class OfflineError extends Error {}

async function call(method, path, body) {
  let r;
  try {
    r = await fetch(path, {
      method,
      credentials: 'same-origin',
      redirect: 'manual',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new OfflineError('連線失敗');
  }
  // Access 登入過期時會導向登入頁
  const ct = r.headers.get('content-type') || '';
  if (r.type === 'opaqueredirect' || r.status === 401 || (r.status === 403 && !ct.includes('application/json'))) throw new AuthError('登入已過期');
  if (!ct.includes('application/json')) {
    if (r.status === 503) throw new Error(await r.text());
    throw new AuthError('登入已過期');
  }
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

export const api = {
  whoami: () => call('GET', '/api/whoami'),
  getMeta: () => call('GET', '/api/meta'),
  setMeta: (m) => call('POST', '/api/meta', m),
  resetAll: () => call('DELETE', '/api/meta', { confirm: 'DELETE ALL' }),
  listBlobs: () => call('GET', '/api/blobs'),
  getBlob: (id) => call('GET', `/api/blobs/${id}`),
  addBlob: (b) => call('POST', '/api/blobs', b),
  delBlob: (id) => call('DELETE', `/api/blobs/${id}`),
  listJp: () => call('GET', '/api/jp/blobs'),
  getJp: (id) => call('GET', `/api/jp/blobs/${id}`),
  addJp: (b) => call('POST', '/api/jp/blobs', b),
  delJp: (id) => call('DELETE', `/api/jp/blobs/${id}`),
  putTickers: (tickers) => call('PUT', '/api/tickers', { tickers }),
  getTickers: () => call('GET', '/api/tickers'),
  quotes: () => call('GET', '/api/quotes'),
};
