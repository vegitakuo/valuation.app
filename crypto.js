// 手機端加密：PBKDF2-SHA256 (600,000 次) 推導 AES-256-GCM 金鑰
// 伺服器只拿到 salt、iv 與密文；密語與金鑰不離開手機。
const enc = new TextEncoder();
const dec = new TextDecoder();
export const ITERATIONS = 600000;
const VERIFIER = 'valuation-app-verifier-v1';

export function toB64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(s);
}

export function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomB64(n) {
  return toB64(crypto.getRandomValues(new Uint8Array(n)));
}

export async function deriveKey(passphrase, saltB64, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: fromB64(saltB64), iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false, // 不可匯出
    ['encrypt', 'decrypt']
  );
}

async function pipe(bytes, stream) {
  const s = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

export async function encryptJson(key, obj) {
  const raw = enc.encode(JSON.stringify(obj));
  let flag = 0;
  let body = raw;
  if (typeof CompressionStream !== 'undefined') {
    body = await pipe(raw, new CompressionStream('gzip'));
    flag = 1;
  }
  const payload = new Uint8Array(body.length + 1);
  payload[0] = flag;
  payload.set(body, 1);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, payload));
  return { iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptJson(key, { iv, ct }) {
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct)));
  const body = pt.subarray(1);
  const raw = pt[0] === 1 ? await pipe(body, new DecompressionStream('gzip')) : body;
  return JSON.parse(dec.decode(raw));
}

export async function makeVerifier(key) {
  return encryptJson(key, { v: VERIFIER });
}

export async function checkVerifier(key, verifier) {
  try {
    const o = await decryptJson(key, verifier);
    return o?.v === VERIFIER;
  } catch {
    return false;
  }
}
