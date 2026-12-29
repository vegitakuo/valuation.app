// 日股資料：檢查、合併版本、比較差異、計算。全部在手機端執行，不碰美股的資料與算法。
// 檔案格式 v1：{ formatVersion, market:'JP', version:'2026Q4', fixesVersion, dataDate, months:['2021-12',…],
//   topix, universe:{ listDate, counts }, sectorEps, stocks:[{ code, name, topix17, sector33, close, closeDate, eps, pe, history, splits, pb, … }] }
// 選填欄位：
//   history.stale：['2024-08',…]，沒讀到當季文件、沿用前一季以前財測的月份
//   pb：{ from:'2022-03', close:[…], bps:[…], old:[0|1,…], note }，每季一個值；old=1 是用較舊一期的淨值
//   sectorEps：{ asOf, cols:['26Q2',…], rows:[{ key, etf, v:[{ g, turn, gx, ex }|null,…] }], coverage }，key 是 TOPIX-17 日文名或 TOPIX
//   這些數字只存在加密的日股檔裡，和日股檔一樣只有擁有者讀得到，不寫進程式

// etf：東證掛牌、追蹤同一個 TOPIX-17 業種指數的 ETF 代號（JPX「業種別ETF」清單，2026-12-29 核對）
export const JP17 = [
  { ja: '食品', zh: '食品', etf: '1617', s33: ['水産・農林業', '食料品'] },
  { ja: 'エネルギー資源', zh: '能源資源', etf: '1618', s33: ['鉱業', '石油・石炭製品'] },
  { ja: '建設・資材', zh: '建設・建材', etf: '1619', s33: ['建設業', '金属製品', 'ガラス・土石製品'] },
  { ja: '素材・化学', zh: '原料・化學', etf: '1620', s33: ['繊維製品', 'パルプ・紙', '化学'] },
  { ja: '医薬品', zh: '醫藥品', etf: '1621', s33: ['医薬品'] },
  { ja: '自動車・輸送機', zh: '汽車・運輸設備', etf: '1622', s33: ['ゴム製品', '輸送用機器'] },
  { ja: '鉄鋼・非鉄', zh: '鋼鐵・非鐵金屬', etf: '1623', s33: ['鉄鋼', '非鉄金属'] },
  { ja: '機械', zh: '機械', etf: '1624', s33: ['機械'] },
  { ja: '電機・精密', zh: '電機・精密儀器', etf: '1625', s33: ['電気機器', '精密機器'] },
  { ja: '情報通信・サービスその他', zh: '資訊通信・服務', etf: '1626', s33: ['情報・通信業', 'その他製品', 'サービス業'] },
  { ja: '電力・ガス', zh: '電力・瓦斯', etf: '1627', s33: ['電気・ガス業'] },
  { ja: '運輸・物流', zh: '運輸・物流', etf: '1628', s33: ['陸運業', '海運業', '空運業', '倉庫・運輸関連業'] },
  { ja: '商社・卸売', zh: '商社・批發', etf: '1629', s33: ['卸売業'] },
  { ja: '小売', zh: '零售', etf: '1630', s33: ['小売業'] },
  { ja: '銀行', zh: '銀行', etf: '1631', s33: ['銀行業'] },
  { ja: '金融（除く銀行）', zh: '金融（銀行除外）', etf: '1632', s33: ['証券、商品先物取引業', '保険業', 'その他金融業'] },
  { ja: '不動産', zh: '不動產', etf: '1633', s33: ['不動産業'] },
];

const isNum = (v) => typeof v === 'number' && isFinite(v);
const isStr = (v) => typeof v === 'string';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const optNum = (v) => v == null || isNum(v);
const optStr = (v) => v == null || isStr(v);
const pos = (v) => (isNum(v) && v > 0 ? v : null);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const VERSION = /^20\d{2}Q[1-4]$/;
export const BIG_CHANGE = 0.3;

export const isJpFile = (o) => !!o && typeof o === 'object' && o.market === 'JP';

// ---------- 計算 ----------
export function percentile(sorted, p) {
  const k = (sorted.length - 1) * p;
  const i = Math.floor(k);
  return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (k - i);
}

// 每個月底的 PE；沒有股價、財測未公布或虧損的月份是 null
export function peSeries(s) {
  const h = s.history;
  if (!h) return null;
  return h.eps.map((e, i) => (pos(e) && pos(h.close[i]) ? h.close[i] / e : null));
}

// 有月底資料時用原始精度重算，沒有時用檔案裡的統計值
export function peStats(s) {
  const all = peSeries(s);
  if (all) {
    const v = all.filter((x) => x != null).sort((a, b) => a - b);
    if (!v.length) return null;
    return { p25: percentile(v, 0.25), median: percentile(v, 0.5), p75: percentile(v, 0.75), n: v.length, sorted: v };
  }
  const p = s.pe;
  return p && pos(p.median) && pos(p.p25) && pos(p.p75) ? { p25: p.p25, median: p.median, p75: p.p75, n: p.validMonths ?? null, sorted: null } : null;
}

// 每季 PB：少於 8 季不算統計；百分位是和同一家公司自己的各季比，0 是最低
export const PB_MIN = 8;
export function quarters(from, n) {
  const t = Number(from.slice(0, 4)) * 12 + Number(from.slice(5)) - 1;
  return Array.from({ length: n }, (_, i) => `${Math.floor((t + i * 3) / 12)}-${String(((t + i * 3) % 12) + 1).padStart(2, '0')}`);
}

export function pbStats(s) {
  const p = s.pb;
  if (!p) return null;
  const series = p.close.map((c, i) => (pos(c) && pos(p.bps[i]) ? c / p.bps[i] : null));
  const v = series.filter((x) => x != null).sort((a, b) => a - b);
  const cur = series[series.length - 1];
  const out = { quarters: quarters(p.from, series.length), series, old: p.old, n: v.length, cur, note: p.note || '', enough: v.length >= PB_MIN };
  if (!out.enough) return out;
  return { ...out, p25: percentile(v, 0.25), median: percentile(v, 0.5), p75: percentile(v, 0.75), low: v[0], high: v[v.length - 1], rank: cur == null ? null : v.filter((x) => x < cur).length / (v.length - 1) };
}

export function buildJp(s) {
  const eps = isNum(s.eps?.value) ? s.eps.value : null;
  const st = peStats(s);
  const price = pos(s.close);
  const v = pos(eps) && st ? { low: st.p25 * eps, median: st.median * eps, high: st.p75 * eps } : null;
  const cur = pos(eps) && price ? price / eps : null;
  return {
    raw: s,
    code: s.code,
    name: s.name,
    s17: s.topix17,
    s33: s.sector33,
    price,
    eps,
    loss: eps != null && eps <= 0,
    stats: st,
    v,
    cur,
    rank: cur && st?.sorted ? st.sorted.filter((x) => x <= cur).length / st.sorted.length : null,
    up: v && price ? v.median / price - 1 : null,
    pb: pbStats(s),
    where: v && price ? (price < v.low ? 'below' : price > v.high ? 'above' : 'in') : null,
    // 和公司前一次公布的財測比：同一年度才比較
    rev: isNum(s.eps?.previous?.value) && eps != null && s.eps.previous.fy === s.eps.period ? Math.sign(eps - s.eps.previous.value) : null,
  };
}

// ---------- 版本 ----------
// 完整檔加上修正檔；同一檔個股以編號最大的修正為準，原始完整檔不動
export function mergeVersion(base, fixes) {
  const map = new Map(base.stocks.map((s) => [s.code, s]));
  const before = new Map();
  let head = base;
  for (const f of fixes) {
    // 修正檔的月份範圍不同時，沒換到的個股記住自己原來的月份
    if (JSON.stringify(f.months) !== JSON.stringify(head.months)) {
      const own = head.months;
      const now = new Set(f.stocks.map((s) => s.code));
      for (const [c, s] of map) if (!now.has(c) && !s.months) map.set(c, { ...s, months: own });
      head = { ...head, months: f.months };
    }
    for (const s of f.stocks) {
      if (map.has(s.code) && !before.has(s.code)) before.set(s.code, map.get(s.code));
      map.set(s.code, s);
    }
    head = { ...head, dataDate: f.dataDate, topix: f.topix || head.topix, sectorEps: f.sectorEps || head.sectorEps, universe: f.universe || head.universe };
  }
  return { ...head, version: base.version, universe: head.universe, stocks: [...map.values()], before, base };
}

// 舊版本之後發生的分割：把舊 EPS、舊股價換算成現在的股數
export function splitFactor(newer, sinceDate) {
  return (newer?.splits || []).reduce((f, x) => (x.effective > sinceDate ? f * x.ratio : f), 1);
}

// prev 是 null 時（第一次上傳），和公司前一次公布的財測比較
export function diffJp(stocks, prev) {
  const old = prev ? new Map(prev.stocks.map((s) => [s.code, s])) : null;
  const rows = stocks.map((s) => {
    const o = old ? old.get(s.code) : null;
    if (old && !o) return { code: s.code, name: s.name, kind: 'added', before: null, after: s.eps?.value ?? null, change: null };
    const f = o ? splitFactor(s, o.closeDate) : 1;
    const before = o ? (isNum(o.eps?.value) ? o.eps.value / f : null) : s.eps?.previous?.value ?? null;
    const period = o ? o.eps?.period : s.eps?.previous?.fy;
    const after = isNum(s.eps?.value) ? s.eps.value : null;
    const change = isNum(before) && before > 0 && after != null ? after / before - 1 : null;
    let kind = 'na';
    if (isNum(before) && after != null) {
      if (period !== s.eps.period) kind = 'year';
      else kind = Math.abs(after - before) < 0.005 ? 'same' : after > before ? 'up' : 'down';
    }
    return { code: s.code, name: s.name, kind, before, after, change, split: f !== 1 ? f : null, big: change != null && Math.abs(change) > BIG_CHANGE };
  });
  const now = new Set(stocks.map((s) => s.code));
  const removed = prev ? prev.stocks.filter((s) => !now.has(s.code)).map((s) => ({ code: s.code, name: s.name })) : [];
  return { rows, removed };
}

// ---------- 上傳前檢查 ----------
export function validateJp(o) {
  const errors = [];
  const E = (m) => errors.push(m);
  if (o.formatVersion !== 1) E(`不支援的格式版本：${o.formatVersion}`);
  if (typeof o.version !== 'string' || !VERSION.test(o.version)) E('版本名稱要像 2026Q4');
  if (!DATE.test(o.dataDate || '')) E('缺少資料日');
  if (o.fixesVersion != null && o.fixesVersion !== o.version) E('修正檔的版本名稱和對應的版本不同');
  const months = Array.isArray(o.months) ? o.months : [];
  if (!Array.isArray(o.months) || months.some((m) => !isStr(m) || !MONTH.test(m))) E('月份清單格式錯誤');
  const t = o.topix;
  if (t != null && (!isObj(t) || !optNum(t.close) || !optNum(t.forecastPe) || !optStr(t.note) || (t.analystPe != null && !(isNum(t.analystPe.median) && isNum(t.analystPe.low) && isNum(t.analystPe.high))))) E('TOPIX 資料格式錯誤');
  const u = o.universe;
  if (u != null && (!isObj(u) || (u.counts != null && (!isObj(u.counts) || Object.values(u.counts).some((n) => !Number.isInteger(n) || n < 0))))) E('TOPIX 名單檔數格式錯誤');
  const g = o.sectorEps;
  if (g != null) {
    const cell = (c) => c === null || (isObj(c) && optNum(c.g) && optNum(c.gx) && (isNum(c.g) || c.turn === true) && (c.ex == null || (Array.isArray(c.ex) && c.ex.every(isStr))));
    if (!isObj(g) || !Array.isArray(g.cols) || !g.cols.length || !g.cols.every(isStr) || !Array.isArray(g.rows)) E('業種 EPS 增速格式錯誤');
    else
      for (const r of g.rows) {
        const id = isStr(r?.key) ? r.key : '（無名稱）';
        if (id !== 'TOPIX' && !JP17.some((x) => x.ja === id)) E(`業種 EPS 增速：「${id}」不在 TOPIX-17`);
        if (!Array.isArray(r?.v) || r.v.length !== g.cols.length || !r.v.every(cell)) E(`業種 EPS 增速：「${id}」的數字格式錯誤`);
      }
    if (isObj(g) && g.coverage != null && !(Array.isArray(g.coverage) && g.coverage.length === 2 && g.coverage.every(isNum))) E('業種 EPS 增速的涵蓋率格式錯誤');
  }
  if (!Array.isArray(o.stocks) || !o.stocks.length) {
    E('檔案裡沒有個股');
    return { errors, summary: null };
  }
  const seen = new Set();
  const sum = { total: o.stocks.length, noEps: [], loss: [], noPe: [], short: [], pb: 0, stale: 0, expected: null };
  for (const s of o.stocks) {
    const id = typeof s?.code === 'string' ? s.code : '（無代碼）';
    if (!/^[0-9][0-9A-Z]{3}$/.test(id)) {
      E(`${id}：代碼格式錯誤`);
      continue;
    }
    if (seen.has(id)) E(`${id}：代碼重複`);
    seen.add(id);
    if (typeof s.name !== 'string' || !s.name) E(`${id}：缺少名稱`);
    const ind = JP17.find((x) => x.ja === s.topix17);
    if (!ind) E(`${id}：業種「${s.topix17}」不在 TOPIX-17`);
    else if (!ind.s33.includes(s.sector33)) E(`${id}：33 業種「${s.sector33}」不屬於「${s.topix17}」`);
    if (!Number.isInteger(s.fyEndMonth) || s.fyEndMonth < 1 || s.fyEndMonth > 12) E(`${id}：決算月錯誤`);
    if (!optStr(s.peNote)) E(`${id}：PE 說明不是文字`);
    if (s.alerts != null && (!Array.isArray(s.alerts) || s.alerts.some((a) => !isStr(a?.title) || !isStr(a?.text)))) E(`${id}：提醒欄格式錯誤`);
    if (s.eps != null && !isObj(s.eps)) E(`${id}：EPS 格式錯誤`);
    if (!optStr(s.eps?.source)) E(`${id}：EPS 來源不是文字`);
    if (s.eps?.missingMonths != null && (!Array.isArray(s.eps.missingMonths) || s.eps.missingMonths.some((m) => !isStr(m) || !MONTH.test(m)))) E(`${id}：缺少的月份格式錯誤`);
    if (s.eps?.previous != null && !(isNum(s.eps.previous.value) && isStr(s.eps.previous.fy))) E(`${id}：前次財測格式錯誤`);
    if (s.close != null && !pos(s.close)) E(`${id}：收盤價錯誤`);
    if (s.close != null && !DATE.test(s.closeDate || '')) E(`${id}：缺少收盤價日期`);
    const e = s.eps?.value;
    if (e != null && !isNum(e)) E(`${id}：EPS 不是數字`);
    if (isNum(e) && !(s.eps.period === 'CY2027' || /^CY\d{4}$/.test(s.eps.period || '') || MONTH.test(s.eps.period || ''))) E(`${id}：缺少 EPS 的年度`);
    if (!Array.isArray(s.splits || []) || (s.splits || []).some((x) => !pos(x?.ratio) || !DATE.test(x.effective || ''))) E(`${id}：分割資料錯誤`);
    const p = s.pe;
    if (p && p.median != null && !(pos(p.p25) && p.p25 <= p.median && p.median <= p.p75)) E(`${id}：PE 順序錯誤`);
    const b = s.pb;
    if (b != null) {
      const n = b.close?.length;
      if (!isStr(b.from) || !MONTH.test(b.from) || !['close', 'bps', 'old'].every((k) => Array.isArray(b[k]) && b[k].length === n && b[k].every(optNum)) || !n || !optStr(b.note)) E(`${id}：每季 PB 格式錯誤`);
      else sum.pb++;
    }
    const h = s.history;
    if (h?.stale != null) {
      if (!Array.isArray(h.stale) || h.stale.some((m) => !months.includes(m))) E(`${id}：沿用舊財測的月份錯誤`);
      else if (h.stale.length) sum.stale++;
    }
    if (h) {
      if (!Array.isArray(h.close) || !Array.isArray(h.eps) || h.close.length !== months.length || h.eps.length !== months.length) {
        E(`${id}：月底資料不是 ${months.length} 個月`);
        continue;
      }
      if ([...h.close, ...h.eps].some((x) => x != null && !isNum(x))) {
        E(`${id}：月底資料有非數字`);
        continue;
      }
      // 用月底資料重算一次，和檔案裡的統計值核對
      const st = peStats(s);
      const n = st?.n || 0;
      if ((p?.validMonths || 0) !== n) E(`${id}：有效月數 ${p?.validMonths} 和重算的 ${n} 不同`);
      if (st) for (const [k, name] of [['p25', '第 25 百分位'], ['median', '中位數'], ['p75', '第 75 百分位']]) if (!isNum(p?.[k]) || Math.abs(p[k] - st[k]) > 0.0051) E(`${id}：PE ${name} ${p?.[k]} 和重算的 ${st[k].toFixed(2)} 不同`);
      if (n && n < months.length) sum.short.push({ code: id, n });
    }
    if (e == null) sum.noEps.push(id);
    else if (e <= 0) sum.loss.push(id);
    if (!(p && pos(p.median))) sum.noPe.push(id);
  }
  const counts = o.universe?.counts;
  if (counts) sum.expected = Object.values(counts).reduce((a, b) => a + b, 0);
  return { errors, summary: sum };
}

// ---------- 文字 ----------
export function periodText(p) {
  if (!p) return '—';
  if (p.startsWith('CY')) return `${p.slice(2)} 曆年`;
  return `${p.slice(2, 4)}/${Number(p.slice(5))} 期`;
}

export const mText = (m) => `${m.slice(0, 4)}/${Number(m.slice(5, 7))}`;
export const dText = (d) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '—');

export function missingText(eps) {
  const m = eps?.missingMonths || [];
  if (!m.length) return '';
  const [a, b] = [m[0], m[m.length - 1]];
  const span = a === b ? `${a.slice(0, 4)} 年 ${Number(a.slice(5))} 月` : `${a.slice(0, 4)} 年 ${Number(a.slice(5))} 到 ${Number(b.slice(5))} 月`;
  return `${periodText(eps.period)}不含 ${span}。`;
}

// 連續月份寫成「2024/8 到 2024/10」
export function monthRuns(list, months) {
  const ix = list.map((m) => months.indexOf(m)).sort((a, b) => a - b);
  const runs = [];
  for (const i of ix) {
    const l = runs[runs.length - 1];
    if (l && l[1] === i - 1) l[1] = i;
    else runs.push([i, i]);
  }
  return runs;
}

// 沒有 PE 的月份與原因
export function gapText(s, months) {
  const h = s.history;
  if (!h) return '';
  const why = h.eps.map((e, i) => (e == null ? '公司沒有公布財測' : e <= 0 ? '財測是虧損' : h.close[i] == null ? '沒有股價' : ''));
  const runs = [];
  why.forEach((w, i) => {
    if (!w) return;
    const last = runs[runs.length - 1];
    if (last && last.w === w && last.b === i - 1) last.b = i;
    else runs.push({ w, a: i, b: i });
  });
  return runs.length ? `${runs.map((r) => `${r.a === r.b ? mText(months[r.a]) : `${mText(months[r.a])} 到 ${mText(months[r.b])}`} ${r.w}`).join('，')}。` : '';
}
