// 每分鐘執行一次，每次抓 BATCH 支（免費方案每次執行對外請求上限 50），
// 輪流更新全部代碼；結果存成 KV 的一個 key（每次執行只寫 1 次 KV）。
// 美東盤中 09:25–16:15 每分鐘跑；其他時間每 30 分鐘跑一次。

const BATCH = 45;
const CONCURRENCY = 5;
const EXTRA = ['SPY', '^GSPC'];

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

async function fetchQuote(sym, key) {
  const r = await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym)}`, {
    headers: { 'X-Finnhub-Token': key },
  });
  if (r.status === 429) return { rateLimited: true };
  if (!r.ok) return { error: r.status };
  const q = await r.json();
  if (!q || typeof q.c !== 'number' || q.c === 0) return { error: 'no-data' };
  return { quote: { c: q.c, d: q.d, dp: q.dp, pc: q.pc, t: q.t } };
}

export async function run(env, now = new Date()) {
  if (!env.FINNHUB_KEY) return { skipped: 'no key' };
  if (!shouldRun(now)) return { skipped: 'off hours' };

  const tickers = (await env.KV.get('tickers', 'json')) || [];
  const all = [...new Set([...EXTRA, ...tickers])];
  const state = (await env.KV.get('quotes', 'json')) || { updated: 0, cursor: 0, quotes: {}, missing: {} };
  state.missing ||= {};

  let cursor = state.cursor % all.length;
  const batch = [];
  for (let i = 0; i < Math.min(BATCH, all.length); i++) batch.push(all[(cursor + i) % all.length]);

  let done = 0;
  let limited = false;
  for (let i = 0; i < batch.length && !limited; i += CONCURRENCY) {
    const group = batch.slice(i, i + CONCURRENCY);
    const res = await Promise.all(group.map((s) => fetchQuote(s, env.FINNHUB_KEY)));
    res.forEach((r, j) => {
      const sym = group[j];
      if (r.rateLimited) limited = true;
      else if (r.quote) {
        state.quotes[sym] = r.quote;
        delete state.missing[sym];
        done++;
      } else {
        state.missing[sym] = r.error;
        done++;
      }
    });
  }

  const keep = new Set(all);
  for (const s of Object.keys(state.quotes)) if (!keep.has(s)) delete state.quotes[s];
  for (const s of Object.keys(state.missing)) if (!keep.has(s)) delete state.missing[s];
  state.cursor = (cursor + done) % all.length;
  state.updated = Date.now();
  state.total = all.length;
  await env.KV.put('quotes', JSON.stringify(state));
  return { done, limited };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env, new Date(event.scheduledTime)));
  },
};
