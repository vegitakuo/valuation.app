// 報價來源：Yahoo Finance spark 介面（非官方、免金鑰）。
// 每次最多 20 支；免費方案每次執行對外請求上限 50，171 支約 9 次請求，每分鐘可全部更新一輪。
// 美東盤中 09:25–16:15 每分鐘跑；其他時間每 30 分鐘跑一次。結果存成 KV 的一個 key（每次執行寫 1 次）。

const PER_REQUEST = 20;
const CONCURRENCY = 3;
const MAX_REQUESTS = 40;
const EXTRA = ['^GSPC', 'SPY'];
const UA = 'Mozilla/5.0 (compatible; valuation-app)';

export function etClock(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { weekday: get('weekday'), minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

export function shouldRun(date) {
  const { weekday, minutes } = etClock(date);
  const weekdayOpen = !['Sat', 'Sun'].includes(weekday);
  const inSession = weekdayOpen && minutes >= 9 * 60 + 25 && minutes <= 16 * 60 + 15;
  return inSession || date.getUTCMinutes() % 30 === 0;
}

// Yahoo 代碼：BRK.B → BRK-B
const toYahoo = (s) => s.replace(/\./g, '-');

async function fetchBatch(symbols) {
  const url = `https://query1.finance.yahoo.com/v8/finance/spark?range=1d&interval=1d&symbols=${symbols.map((s) => encodeURIComponent(toYahoo(s))).join(',')}`;
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (r.status === 429) return { rateLimited: true };
  if (!r.ok) return { error: `HTTP ${r.status}` };
  const body = await r.json();
  const out = {};
  for (const s of symbols) {
    const q = body[toYahoo(s)];
    const closes = (q?.close || []).filter((v) => typeof v === 'number');
    const c = closes[closes.length - 1];
    if (!c) continue;
    const pc = typeof q.chartPreviousClose === 'number' ? q.chartPreviousClose : q.previousClose;
    const ts = (q.timestamp || [])[q.timestamp.length - 1];
    out[s] = {
      c,
      pc: pc ?? null,
      d: pc ? c - pc : null,
      dp: pc ? (c / pc - 1) * 100 : null,
      t: ts || Math.floor(Date.now() / 1000),
    };
  }
  return { quotes: out };
}

export async function run(env, now = new Date()) {
  const state = (await env.KV.get('quotes', 'json')) || { quotes: {}, missing: {} };
  // 盤外時段每 30 分鐘一次；但從未執行過或超過 30 分鐘沒執行（例如剛部署、排程漏跑）時立即執行
  const stale = !state.lastRun || now.getTime() - state.lastRun > 30 * 60_000;
  if (!shouldRun(now) && !stale) return { skipped: 'off hours' };
  const tickers = (await env.KV.get('tickers', 'json')) || [];
  const all = [...new Set([...EXTRA, ...tickers])];
  state.quotes ||= {};
  const missing = {};

  const batches = [];
  for (let i = 0; i < all.length && batches.length < MAX_REQUESTS; i += PER_REQUEST) batches.push(all.slice(i, i + PER_REQUEST));

  let ok = 0;
  let errors = 0;
  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    const group = batches.slice(i, i + CONCURRENCY);
    const res = await Promise.all(group.map((b) => fetchBatch(b).catch((e) => ({ error: String(e) }))));
    res.forEach((r, j) => {
      if (r.quotes) {
        for (const s of group[j]) {
          if (r.quotes[s]) {
            state.quotes[s] = r.quotes[s];
            ok++;
          } else missing[s] = 'no-data';
        }
      } else {
        errors++;
        for (const s of group[j]) missing[s] = r.rateLimited ? 'rate-limited' : r.error;
      }
    });
  }

  const keep = new Set(all);
  for (const s of Object.keys(state.quotes)) if (!keep.has(s)) delete state.quotes[s];
  state.missing = missing;
  state.source = 'Yahoo Finance';
  state.total = all.length;
  if (ok) state.updated = Date.now();
  state.lastRun = now.getTime();
  state.lastErrors = errors;
  await env.KV.put('quotes', JSON.stringify(state));
  return { ok, errors, requests: batches.length };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env, new Date(event.scheduledTime)).then((r) => console.log(JSON.stringify(r))));
  },
};
