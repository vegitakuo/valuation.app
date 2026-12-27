// 每個請求（含靜態頁面）都先驗證 Cloudflare Access 的 JWT。
// Access 規則是第一道；這裡是第二道，避免 Access 設定遺漏時資料外露。
// 未設定 ACCESS_TEAM_DOMAIN / ACCESS_AUD 時一律拒絕（fail closed）。

const certCache = { keys: null, at: 0 };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function decodePart(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

async function getKeys(team, force) {
  if (!force && certCache.keys && Date.now() - certCache.at < 3600_000) return certCache.keys;
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('certs fetch failed');
  const j = await r.json();
  certCache.keys = j.keys;
  certCache.at = Date.now();
  return j.keys;
}

async function verifyAccessJwt(token, env) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('bad token');
  const [h, p, s] = parts;
  const header = decodePart(h);
  const payload = decodePart(p);
  if (header.alg !== 'RS256') throw new Error('bad alg');
  let keys = await getKeys(env.ACCESS_TEAM_DOMAIN, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await getKeys(env.ACCESS_TEAM_DOMAIN, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('unknown kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('bad signature');
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < now) throw new Error('expired');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw new Error('bad aud');
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) throw new Error('bad iss');
  const email = String(payload.email || '').toLowerCase();
  if (!allowedEmails(env).includes(email)) throw new Error('email not allowed');
  return email;
}

// ALLOWED_EMAIL：逗號分隔，第一個是擁有者（可上傳、刪除），其餘為唯讀
function allowedEmails(env) {
  return String(env.ALLOWED_EMAIL || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function getToken(request) {
  const h = request.headers.get('Cf-Access-Jwt-Assertion');
  if (h) return h;
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? m[1] : null;
}

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  // 只有本機開發（localhost 且 .dev.vars 設 LOCAL_DEV=1）才跳過驗證
  const isLocalDev = env.LOCAL_DEV === '1' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');

  if (!isLocalDev) {
    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || env.ACCESS_AUD.startsWith('REPLACE') || !env.ALLOWED_EMAIL) {
      return new Response('Access 尚未設定，拒絕存取。', { status: 503 });
    }
    const token = getToken(request);
    if (!token) return new Response('未登入', { status: 401 });
    let email;
    try {
      email = await verifyAccessJwt(token, env);
    } catch (e) {
      return new Response('驗證失敗', { status: 403 });
    }
    context.data.email = email;
    context.data.isOwner = email === allowedEmails(env)[0];
  } else {
    context.data.email = 'local-dev';
    context.data.isOwner = true;
  }

  // 寫入（上傳、刪除、設定密語、同步代碼）只限擁有者
  if (url.pathname.startsWith('/api/') && request.method !== 'GET' && !context.data.isOwner) {
    return new Response(JSON.stringify({ error: '唯讀帳號，無法修改資料' }), {
      status: 403,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  // 日股資料只有擁有者能讀（各端點內另外再檢查一次）
  if (/^\/api\/jp(\/|$)/.test(url.pathname) && !context.data.isOwner) {
    return new Response(JSON.stringify({ error: '沒有權限' }), {
      status: 403,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  const res = await next();
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (url.pathname.startsWith('/api/')) out.headers.set('Cache-Control', 'no-store');
  return out;
}
