// 估值計算：全部在手機端執行
export const SECTORS = [
  { name: '資訊科技', etf: 'XLK' },
  { name: '通訊服務', etf: 'XLC' },
  { name: '非必需消費品', etf: 'XLY' },
  { name: '必需消費品', etf: 'XLP' },
  { name: '能源', etf: 'XLE' },
  { name: '金融', etf: 'XLF' },
  { name: '醫療保健', etf: 'XLV' },
  { name: '工業', etf: 'XLI' },
  { name: '原材料', etf: 'XLB' },
  { name: '房地產', etf: 'XLRE' },
  { name: '公用事業', etf: 'XLU' },
];
export const UNCLASSIFIED = '未分類';
const TOL = 0.005;

const num = (v) => (typeof v === 'number' && isFinite(v) && v !== 0 ? v : null);

export function parseSupport(str) {
  if (!str) return { zones: [], note: '' };
  const zones = [];
  const re = /([\d.]+)\s*-\s*([\d.]+)\s*\??\s*(超強|強|中|小)?/g;
  let m;
  while ((m = re.exec(str))) {
    const lo = parseFloat(m[1]);
    const hi = parseFloat(m[2]);
    if (isFinite(lo) && isFinite(hi)) zones.push({ lo: Math.min(lo, hi), hi: Math.max(lo, hi), label: m[3] || '' });
  }
  const note = (str.match(/[（(]([^)）]+)[)）]/) || [])[1] || '';
  zones.sort((a, b) => b.hi - a.hi);
  return { zones, note };
}

// 價值區間：檔案值優先；缺值且有 PE 與 EPS 時以 PE × EPS 推算並標記
function valueRange(given, pe, eps, medianOnly) {
  const g = given || {};
  const out = { low: num(g.low), high: num(g.high), median: num(g.median) ?? num(medianOnly), derived: [], issues: [] };
  if (pe && eps) {
    const calc = { low: pe.low * eps, high: pe.high * eps, median: pe.median * eps };
    for (const k of ['low', 'high', 'median']) {
      if (!isFinite(calc[k]) || !pe[k]) continue;
      if (out[k] == null) {
        out[k] = calc[k];
        out.derived.push(k);
      } else if (Math.abs(out[k] / calc[k] - 1) > TOL) {
        out.issues.push(`${k === 'low' ? '下限' : k === 'high' ? '上限' : '中位'} ${fmt(out[k])} ≠ PE×EPS ${fmt(calc[k])}`);
      }
    }
  }
  return out.low == null && out.high == null && out.median == null ? null : out;
}

export function fmt(v, d) {
  if (v == null || !isFinite(v)) return '—';
  const digits = d ?? (Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 100 ? 1 : 2);
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function pct(v, d = 1) {
  if (v == null || !isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${(v * 100).toFixed(d)}%`;
}

function epsTrend(seq) {
  const vals = (seq || []).filter((v) => typeof v === 'number');
  if (vals.length < 2) return { vals, dir: 0, streak: 0, change: null };
  const diffs = [];
  for (let i = 1; i < vals.length; i++) diffs.push(Math.sign(vals[i] - vals[i - 1]));
  const last = diffs[diffs.length - 1];
  let streak = 0;
  for (let i = diffs.length - 1; i >= 0 && diffs[i] === last && last !== 0; i--) streak++;
  const first = vals[0];
  const change = first !== 0 ? (vals[vals.length - 1] - first) / Math.abs(first) : null;
  return { vals, dir: last, streak, change };
}

function supportStatus(price, zones) {
  if (price == null || !zones.length) return null;
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (price >= z.lo && price <= z.hi) return { kind: 'in', index: i, zone: z, text: `位於第${i + 1}道支撐 ${z.label}` };
  }
  if (price > zones[0].hi) {
    const d = price / zones[0].hi - 1;
    return { kind: 'above', index: 0, zone: zones[0], dist: d, text: `高於第1道支撐 ${(d * 100).toFixed(1)}%` };
  }
  const lowest = zones[zones.length - 1];
  if (price < lowest.lo) return { kind: 'below', index: zones.length - 1, zone: lowest, text: '跌破全部支撐' };
  for (let i = 0; i < zones.length - 1; i++) {
    if (price < zones[i].lo && price > zones[i + 1].hi) return { kind: 'between', index: i + 1, zone: zones[i + 1], text: `第${i + 1}、${i + 2}道支撐之間` };
  }
  return null;
}

// 把檔案中的一筆個股轉成畫面用的模型
export function buildStock(s, sectorMap, quote) {
  const pe = s.pe_range_median && num(s.pe_range_median.median) ? s.pe_range_median : null;
  const eps26 = num(s.eps_fy26_latest);
  const eps27 = num(s.eps_fy27_latest);
  const v26 = valueRange(s.price_range_fy26, pe, eps26);
  const v27 = valueRange(s.price_range_fy27, pe, eps27, s.median_price_fy27);
  const live = quote && num(quote.c);
  const price = live ?? num(s.market_price);
  const sup = parseSupport(s.support);
  const base = s.ticker_base || s.ticker;
  const issues = [...(v26?.issues || []), ...(v27?.issues || []), ...(s.cross_check_issues || [])];
  const flags = [];
  if (s.ticker_uncertain) flags.push('代碼待確認');
  if (!pe) flags.push('無PE');
  if (s.note) flags.push(s.note);
  for (const n of s.recheck_notes || []) flags.push(n);
  if (sup.note) flags.push(`支撐：${sup.note}`);
  const fyEnd = Number(s.fiscal_year_end_month);
  const fyLabel = !fyEnd ? '財年未填' : fyEnd === 12 ? '自然年' : `財年${s.fiscal_year_end_month}月截止`;
  return {
    raw: s,
    ticker: s.ticker,
    base,
    episode: s.episode,
    sector: sectorMap?.[base] || sectorMap?.[s.ticker] || UNCLASSIFIED,
    fyLabel,
    pe,
    eps26,
    eps27,
    v26,
    v27,
    price,
    priceSource: live ? 'live' : price != null ? 'file' : 'none',
    quote: live ? quote : null,
    filePrice: num(s.market_price),
    support: sup,
    supStatus: supportStatus(price, sup.zones),
    trend: epsTrend(s.eps_fy26_sequence),
    up26: price && v26?.median ? v26.median / price - 1 : null,
    up27: price && v27?.median ? v27.median / price - 1 : null,
    pos26: price && v26?.low != null && v26?.high != null ? (price - v26.low) / (v26.high - v26.low) : null,
    issues,
    flags,
  };
}

// 一檔格式有誤時只標示這一檔，不讓整頁打不開
export function safeBuild(s, sectorMap, quote) {
  try {
    return buildStock(s, sectorMap, quote);
  } catch (e) {
    const text = (v) => (typeof v === 'string' && v ? v : null);
    const ticker = text(s?.ticker) || '（無代碼）';
    const m = buildStock({ ticker, ticker_base: text(s?.ticker_base) || ticker, fiscal_year_end_month: s?.fiscal_year_end_month }, sectorMap, quote);
    return { ...m, episode: s?.episode, flags: [`資料格式錯誤，沒有計算（${e.message}）`] };
  }
}

export const FILTERS = [
  { id: 'below26low', label: '低於26價值下限', test: (m) => m.price != null && m.v26?.low != null && m.price < m.v26.low },
  { id: 'below26mid', label: '低於26中位', test: (m) => m.up26 != null && m.up26 > 0 },
  { id: 'below27mid', label: '低於27中位', test: (m) => m.up27 != null && m.up27 > 0 },
  { id: 'inSupport', label: '位於支撐區', test: (m) => m.supStatus?.kind === 'in' },
  { id: 'brokeAll', label: '跌破全部支撐', test: (m) => m.supStatus?.kind === 'below' },
  { id: 'epsUp', label: 'EPS 最新上修', test: (m) => m.trend.dir > 0 },
  { id: 'epsDown', label: 'EPS 最新下修', test: (m) => m.trend.dir < 0 },
  { id: 'issues', label: '數據有疑點', test: (m) => m.issues.length > 0 || m.flags.length > 0 },
];

export const SORTS = [
  { id: 'up26', label: '距26中位', fn: (a, b) => (b.up26 ?? -Infinity) - (a.up26 ?? -Infinity) },
  { id: 'up27', label: '距27中位', fn: (a, b) => (b.up27 ?? -Infinity) - (a.up27 ?? -Infinity) },
  { id: 'sup', label: '距第1道支撐', fn: (a, b) => (a.supStatus?.dist ?? (a.supStatus ? -1 : Infinity)) - (b.supStatus?.dist ?? (b.supStatus ? -1 : Infinity)) },
  { id: 'chg', label: '今日漲跌', fn: (a, b) => (b.quote?.dp ?? -Infinity) - (a.quote?.dp ?? -Infinity) },
  { id: 'ticker', label: '代碼', fn: (a, b) => a.ticker.localeCompare(b.ticker) },
];

// 312 板塊表：依 ETF 代碼對應
export function sectorGrowth(ep312) {
  const map = {};
  for (const row of ep312?.sector_eps_growth_raw_rows || []) {
    const code = (row[0].match(/[A-Z]{2,5}$/) || [])[0];
    if (code) map[code] = row;
  }
  return map;
}
