// 日股畫面：只回傳 HTML 字串。不用 inline style（CSP），顏色與間距由 styles.css 的 jp- class 控制。
import { fmt, pct } from './calc.js';
import { esc } from './charts.js';
import { corrections } from './jpdiff.js';
import { JP17, PB_MIN, buildJp, peSeries, splitFactor, periodText, missingText, gapText, monthRuns, mText, dText } from './jp.js';

const yen = (v) => (v == null || !isFinite(v) ? '—' : `¥${v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 1 })}`);
const yen0 = (v) => (v == null ? '—' : `¥${fmt(v, 0)}`);
const gap = (v, d = 1) => (v == null ? '<b>—</b>' : `<b class="${v > 0 ? 'jp-up' : v < 0 ? 'jp-down' : ''}">${esc(pct(v, d))}</b>`);
const zh17 = (ja) => JP17.find((x) => x.ja === ja)?.zh || ja;
const empty = (t) => `<p class="hint">${esc(t)}</p>`;

export const JP_SORTS = [
  { id: 'up', label: '距中位', fn: (a, b) => (b.up ?? -Infinity) - (a.up ?? -Infinity) },
  { id: 'pe', label: '現價 PE', fn: (a, b) => (a.cur ?? Infinity) - (b.cur ?? Infinity) },
  { id: 'code', label: '代碼', fn: (a, b) => a.code.localeCompare(b.code) },
];
export const JP_FILTERS = [
  { id: 'below', label: '低於價值下限', test: (m) => m.where === 'below' },
  { id: 'belowMid', label: '低於中位價', test: (m) => m.up != null && m.up > 0 },
  { id: 'above', label: '高於價值上限', test: (m) => m.where === 'above' },
  { id: 'epsUp', label: 'EPS 最新上修', test: (m) => m.rev === 1 },
  { id: 'epsDown', label: 'EPS 最新下修', test: (m) => m.rev === -1 },
  { id: 'pb1', label: 'PB 低於 1', test: (m) => m.pb?.cur != null && m.pb.cur < 1 },
  { id: 'short', label: 'PE 月數不足', test: (m) => !m.stats || (m.raw.history && m.stats.n < m.raw.history.eps.length) },
  { id: 'noValue', label: '沒有估值', test: (m) => !m.v },
];

const hasValue = (m) => !!m.v;
const median = (arr) => {
  const v = arr.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = Math.floor(v.length / 2);
  return v.length % 2 ? v[i] : (v[i - 1] + v[i]) / 2;
};

// ---------- 小元件 ----------
function peTag(m, months) {
  const st = m.stats;
  if (!st) return '<span class="tag jp-warn">沒有 PE</span>';
  const kind = { monthly: '月底 PE', yearend: '年底 PE', actual: '實績 PE' }[m.raw.pe?.basis] || 'PE';
  const unit = m.raw.pe?.basis === 'yearend' ? '個年底' : '個月';
  const short = m.raw.history && st.n < months.length;
  return `<span class="tag ${short ? 'jp-warn' : ''}">${kind}・${st.n ?? '—'} ${unit}</span>`;
}

const epsTag = (m) => (m.eps == null ? '<span class="tag jp-warn">沒有財測</span>' : `<span class="tag ${m.loss ? 'jp-warn' : ''}">${esc(m.raw.eps.source || '公司財測')}・${esc(periodText(m.raw.eps.period))}${m.loss ? '・虧損' : ''}</span>`);

const staleTag = (m) => (m.raw.history?.stale?.length ? ` <span class="tag jp-warn">沿用舊財測 ${m.raw.history.stale.length} 個月</span>` : '');

function rangeBar(m) {
  if (!m.v || !m.price) return '';
  const W = 320;
  const lo = Math.min(m.v.low, m.price);
  const hi = Math.max(m.v.high, m.price);
  const x = (v) => (8 + ((v - lo) / (hi - lo || 1)) * (W - 16)).toFixed(1);
  return `<svg class="jp-range" viewBox="0 0 ${W} 22" role="img" aria-label="價值區間 ${fmt(m.v.low, 0)} 到 ${fmt(m.v.high, 0)}，中位 ${fmt(m.v.median, 0)}，股價 ${fmt(m.price, 0)}">
    <line class="axis" x1="0" x2="${W}" y1="11" y2="11"/><rect class="jp-band" x="${x(m.v.low)}" y="6" width="${(x(m.v.high) - x(m.v.low)).toFixed(1)}" height="10" rx="4"/>
    <line class="jp-mid" x1="${x(m.v.median)}" x2="${x(m.v.median)}" y1="3" y2="19"/><line class="jp-price-ring" x1="${x(m.price)}" x2="${x(m.price)}" y1="1" y2="21"/><line class="jp-price" x1="${x(m.price)}" x2="${x(m.price)}" y1="1" y2="21"/></svg>`;
}

const LEGEND = '<div class="legend jp-legend"><span><i class="sw jp-sw-band"></i>價值區間</span><span><i class="sw jp-sw-mid"></i>中位價</span><span><i class="sw jp-sw-price"></i>股價</span></div>';

function row(m, all) {
  const months = m.raw.months || all;
  return `<a class="row" href="#/jp/t/${m.code}">
    <div class="r1"><span class="tk">${esc(m.code)}</span><span class="jp-name">${esc(m.name)}</span><span class="px">${esc(yen(m.price))}</span></div>
    ${rangeBar(m)}
    <div class="jp-line"><span>距中位價${m.v ? ` ${esc(yen0(m.v.median))}` : ''}</span><span>${gap(m.up)}</span></div>
    <div class="jp-line"><span>現價 PE／5 年中位</span><span>${esc(fmt(m.cur, 1))}／${esc(fmt(m.stats?.median, 1))}</span></div>
    ${m.pb?.cur != null ? `<div class="jp-line"><span>目前 PB${m.pb.enough ? '／5 年中位' : ''}</span><span>${esc(fmt(m.pb.cur, 2))}${m.pb.enough ? `／${esc(fmt(m.pb.median, 2))}` : ''}</span></div>
    ` : ''}<div class="jp-tags">${epsTag(m)} ${peTag(m, months)}${staleTag(m)}</div>
  </a>`;
}

const chips = (items, on, attr) => items.map((x) => `<button class="chip ${on(x) ? 'on' : ''}" ${attr}="${esc(x.id)}">${esc(x.label)}</button>`).join('');
const sortBar = (sort) => `<div class="chips" role="group" aria-label="排序">${chips(JP_SORTS, (x) => x.id === sort, 'data-jpsort')}</div>`;
const sorted = (list, sort) => [...list].sort((JP_SORTS.find((x) => x.id === sort) || JP_SORTS[0]).fn);

// ---------- 走勢圖 ----------
const W = 330;
const LX = 34;
const RX = 322;

function ticks(lo, hi, n) {
  const raw = (hi - lo) / n || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= raw);
  const out = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(+t.toFixed(6));
  return out;
}

const runsOf = (arr, test) => {
  const out = [];
  arr.forEach((v, i) => {
    if (!test(v)) return;
    const l = out[out.length - 1];
    if (l && l[1] === i - 1) l[1] = i;
    else out.push([i, i]);
  });
  return out;
};

function frame(months, lo, hi, T, B, year = (m) => m.endsWith('-01')) {
  const n = months.length;
  const x = (i) => LX + ((RX - LX) * i) / Math.max(1, n - 1);
  const y = (v) => B - ((v - lo) / (hi - lo)) * (B - T);
  let g = ticks(lo, hi, 4)
    .map((t) => `<line class="grid" x1="${LX}" x2="${RX}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="jp-tick" x="${LX - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${esc(String(t))}</text>`)
    .join('');
  months.forEach((m, i) => {
    if (year(m, i)) g += `<text class="jp-tick" x="${x(i).toFixed(1)}" y="${B + 17}">${m.slice(0, 4)}</text>`;
  });
  return { x, y, g };
}

function label(x, y, text) {
  const left = x > W / 2;
  return `<text class="jp-val" x="${(left ? x - 8 : x + 8).toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${left ? 'end' : 'start'}">${esc(text)}</text>`;
}

function peChart(m, months) {
  const s = peSeries(m.raw);
  const st = m.stats;
  if (!s || !st) return '';
  const T = 18;
  const B = 130;
  const hi = st.sorted[st.sorted.length - 1] * 1.08;
  const { x, y, g } = frame(months, 0, hi, T, B);
  let o = g;
  o += `<rect class="jp-band soft" x="${LX}" width="${RX - LX}" y="${y(st.p75).toFixed(1)}" height="${(y(st.p25) - y(st.p75)).toFixed(1)}"/><line class="jp-mid dash" x1="${LX}" x2="${RX}" y1="${y(st.median).toFixed(1)}" y2="${y(st.median).toFixed(1)}"/>`;
  for (const [a, b] of runsOf(s, (v) => v == null)) {
    const w = Math.max(3, x(b) - x(a));
    o += `<rect class="jp-gap" x="${x(a).toFixed(1)}" width="${w.toFixed(1)}" y="${T}" height="${B - T}"/>`;
    if (w >= 50) o += `<text class="jp-tick" x="${((x(a) + x(b)) / 2).toFixed(1)}" y="${T + 40}" text-anchor="middle">${b - a + 1} 個月</text><text class="jp-tick" x="${((x(a) + x(b)) / 2).toFixed(1)}" y="${T + 56}" text-anchor="middle">沒有 PE</text>`;
  }
  for (const [a, b] of runsOf(s, (v) => v != null)) {
    const pts = [];
    for (let i = a; i <= b; i++) pts.push(`${x(i).toFixed(1)},${y(s[i]).toFixed(1)}`);
    o += a === b ? `<circle class="jp-dot" cx="${x(a).toFixed(1)}" cy="${y(s[a]).toFixed(1)}" r="2"/>` : `<polyline class="sparkline" points="${pts.join(' ')}"/>`;
  }
  const max = s.indexOf(st.sorted[st.sorted.length - 1]);
  let last = s.length - 1;
  while (last > 0 && s[last] == null) last--;
  const dot = (i) => `<circle class="jp-dot" cx="${x(i).toFixed(1)}" cy="${y(s[i]).toFixed(1)}" r="4"/>`;
  if (last - max > 8) o += dot(max) + label(x(max), y(s[max]) + 4, `${s[max].toFixed(1)}（${mText(months[max])}）`);
  const falling = last > 3 && (s[last - 3] ?? s[last]) > s[last];
  o += `${dot(last)}<text class="jp-val" x="${RX}" y="${Math.min(B - 4, y(s[last]) + (falling ? 18 : -10)).toFixed(1)}" text-anchor="end">${s[last].toFixed(1)}</text>`;
  return `<svg class="jp-chart" viewBox="0 0 ${W} 152" role="img" aria-label="${esc(m.name)} ${months.length} 個月底的 PE，最新 ${s[last].toFixed(1)}，中位 ${st.median.toFixed(1)}">${o}</svg>`;
}

function epsChart(m, months) {
  const s = m.raw.history?.eps;
  if (!s) return '';
  const v = s.filter((x) => x != null);
  if (!v.length) return '';
  const T = 18;
  const B = 122;
  const lo = Math.min(0, ...v) * 1.1;
  const { x, y, g } = frame(months, lo, Math.max(...v, 0.01) * 1.14, T, B);
  let o = '';
  const half = (RX - LX) / Math.max(1, months.length - 1) / 2;
  for (const [a, b] of monthRuns(m.raw.history.stale || [], months)) {
    const l = Math.max(LX, x(a) - half);
    const w = (Math.min(RX, x(b) + half) - l).toFixed(1);
    o += `<rect class="jp-stale" x="${l.toFixed(1)}" width="${w}" y="${T}" height="${B - T}"/><rect class="jp-stale-bar" x="${l.toFixed(1)}" width="${w}" y="${B}" height="3"/>`;
  }
  o += g;
  if (lo < 0) o += `<line class="axis" x1="${LX}" x2="${RX}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>`;
  for (const [a, b] of runsOf(s, (z) => z != null)) {
    let d = `M${x(a).toFixed(1)},${y(s[a]).toFixed(1)}`;
    for (let i = a + 1; i <= b; i++) d += `H${x(i).toFixed(1)}V${y(s[i]).toFixed(1)}`;
    o += `<path class="sparkline" d="${d}"/>`;
  }
  const min = s.indexOf(Math.min(...v));
  let last = s.length - 1;
  while (last > 0 && s[last] == null) last--;
  // 前一個月沒有財測時，標在左邊的空白處，不壓到線
  const open = min > 6 && s[min - 1] == null;
  if (last - min > 8) o += `<text class="jp-val" x="${(x(min) + (open ? -5 : 2)).toFixed(1)}" y="${(y(s[min]) + (open ? 2 : -7)).toFixed(1)}" text-anchor="${open ? 'end' : 'start'}">${esc(fmt(s[min], 1))}</text>`;
  o += `<circle class="jp-dot" cx="${x(last).toFixed(1)}" cy="${y(s[last]).toFixed(1)}" r="4"/><text class="jp-val" x="${RX}" y="${(y(s[last]) - 9).toFixed(1)}" text-anchor="end">${esc(fmt(s[last], 2))}</text>`;
  return `<svg class="jp-chart" viewBox="0 0 ${W} 144" role="img" aria-label="${esc(m.name)} 公司財測 EPS，最新 ${esc(fmt(s[last], 2))}">${o}</svg>`;
}

// 每季 PB；空心圓是用較舊一期淨值的季度
function pbChart(m) {
  const p = m.pb;
  const s = p.series;
  const T = 18;
  const B = 122;
  const { x, y, g } = frame(p.quarters, 0, Math.max(...s.filter((v) => v != null), p.p75 || 0) * 1.14, T, B, (q, i) => q.endsWith('-03') || i === 0);
  let o = g;
  if (p.enough) o += `<rect class="jp-band soft" x="${LX}" width="${RX - LX}" y="${y(p.p75).toFixed(1)}" height="${(y(p.p25) - y(p.p75)).toFixed(1)}"/><line class="jp-mid dash" x1="${LX}" x2="${RX}" y1="${y(p.median).toFixed(1)}" y2="${y(p.median).toFixed(1)}"/>`;
  for (const [a, b] of runsOf(s, (v) => v == null)) o += `<rect class="jp-gap" x="${Math.max(LX, x(a) - 5).toFixed(1)}" width="${(Math.min(RX, x(b) + 5) - Math.max(LX, x(a) - 5)).toFixed(1)}" y="${T}" height="${B - T}"/>`;
  for (const [a, b] of runsOf(s, (v) => v != null)) if (b > a) o += `<polyline class="sparkline" points="${s.slice(a, b + 1).map((v, i) => `${x(a + i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>`;
  s.forEach((v, i) => {
    if (v != null) o += `<circle class="${p.old[i] ? 'jp-dot-old' : 'jp-dot'}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${p.old[i] ? 3.5 : 3}"/>`;
  });
  const last = s.length - 1;
  if (s[last] != null) o += `<text class="jp-val" x="${RX}" y="${(y(s[last]) + (s[last - 1] > s[last] ? 17 : -9)).toFixed(1)}" text-anchor="end">${esc(fmt(s[last], 2))}</text>`;
  return `<svg class="jp-chart" viewBox="0 0 ${W} 144" role="img" aria-label="${esc(m.name)} ${s.length} 季的 PB，最新 ${esc(fmt(s[last], 2))}${p.enough ? `，中位 ${esc(fmt(p.median, 2))}` : ''}">${o}</svg>`;
}

function pbPanel(m) {
  const p = m.pb;
  if (!p) return '';
  const list = (test) => p.quarters.filter((q, i) => test(i)).map(mText).join('、');
  const old = list((i) => p.series[i] != null && p.old[i]);
  const none = list((i) => p.series[i] == null);
  const N = p.series.length;
  const kv = p.enough
    ? `<tr><th>5 年中位</th><td>${esc(fmt(p.median, 2))}</td></tr><tr><th>5 年 PB 區間</th><td>${esc(fmt(p.p25, 2))}–${esc(fmt(p.p75, 2))}</td></tr><tr><th>5 年最低–最高</th><td>${esc(fmt(p.low, 2))}–${esc(fmt(p.high, 2))}</td></tr>`
    : '';
  const lines = [
    p.enough ? `百分位是和這家公司自己近 5 年有值的 ${p.n} 季比，0 是最低。` : `只有 ${p.n} 季有值，少於 ${PB_MIN} 季，不算中位數與百分位。`,
    'PB 是季末收盤價除以當天已公布的最新一期每股淨值。',
    old && `空心圓沒讀到上一季的財報，用更早一期的淨值：${old}。`,
    none && `沒有值的季度：${none}。`,
    p.note,
  ].filter(Boolean);
  return `<section class="panel"><h3>每季 PB <span class="tag ${p.n < N ? 'jp-warn' : ''}">${p.n}／${N} 季</span></h3>${pbChart(m)}<table class="kv"><tbody>
      <tr><th>目前 PB</th><td>${esc(fmt(p.cur, 2))}${p.rank != null ? `（第 ${Math.round(p.rank * 100)} 百分位）` : ''}</td></tr>${kv}</tbody></table>${lines.map((t) => `<p class="hint">${esc(t)}</p>`).join('')}</section>`;
}

// 各版本的中位價；EPS 的年度算法不同（單一決算期／曆年換算）時分段，不連線
function trendChart(points) {
  const v = points.filter((p) => p.mid != null);
  if (v.length < 2) return '';
  const T = 24;
  const B = 96;
  const lo = Math.min(...v.map((p) => p.mid));
  const hi = Math.max(...v.map((p) => p.mid));
  const x = (i) => 40 + ((W - 80) * i) / (points.length - 1);
  const y = (n) => (hi === lo ? (T + B) / 2 : B - ((n - lo) / (hi - lo)) * (B - T));
  let o = '';
  points.forEach((p, i) => {
    const q = points[i - 1];
    if (q && q.mid != null && p.mid != null && q.basis === p.basis) o += `<line class="sparkline" x1="${x(i - 1).toFixed(1)}" y1="${y(q.mid).toFixed(1)}" x2="${x(i).toFixed(1)}" y2="${y(p.mid).toFixed(1)}"/>`;
  });
  const every = Math.ceil(points.length / 6);
  points.forEach((p, i) => {
    const show = (points.length - 1 - i) % every === 0;
    if (p.mid != null) o += `<circle class="jp-dot" cx="${x(i).toFixed(1)}" cy="${y(p.mid).toFixed(1)}" r="4"/>${show ? `<text class="jp-val" x="${x(i).toFixed(1)}" y="${(y(p.mid) - 10).toFixed(1)}" text-anchor="middle">${esc(fmt(p.mid, 0))}</text>` : ''}`;
    if (show) o += `<text class="jp-tick" x="${x(i).toFixed(1)}" y="${B + 22}" text-anchor="middle">${esc(p.version)}</text>`;
  });
  return `<svg class="jp-chart" viewBox="0 0 ${W} 124" role="img" aria-label="各版本中位價 ${esc(points.map((p) => `${p.version} ${fmt(p.mid, 0)}`).join('，'))}">${o}</svg>`;
}

// ---------- 頁面 ----------
function topixCard(t) {
  if (!t) return '';
  const a = t.analystPe;
  return `<div class="card"><div class="c-head"><span class="c-name">TOPIX</span><span class="c-etf">東證股價指數</span><span class="px">${esc(fmt(t.close, 2))}</span></div>
    <div class="c-stats"><div><b>${esc(fmt(t.forecastPe, 2))}</b><small>公司財測 PE</small></div>
    <div><b>${esc(fmt(a?.median, 1))}</b><small>分析師目標 PE 中位數</small></div>
    <div><b>${a ? `${esc(fmt(a.low, 1))}–${esc(fmt(a.high, 1))}` : '—'}</b><small>分析師目標 PE 範圍</small></div></div></div>`;
}

export function jpHome(ver, olderOnly) {
  const d = ver.data;
  const ms = d.stocks.map(buildJp);
  const counts = d.universe?.counts || {};
  const have = JP17.filter((x) => ms.some((m) => m.s17 === x.ja));
  const none = JP17.filter((x) => !have.includes(x));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const of = (ja, n) => (counts[ja] ? `${n}／${counts[ja]} 檔` : `${n} 檔`);
  const cards = have
    .map((x) => {
      const l = ms.filter((m) => m.s17 === x.ja);
      return `<a class="card" href="#/jp/s/${encodeURIComponent(x.ja)}"><div class="c-head"><span class="c-name">${esc(x.zh)}</span><span class="c-etf">${esc(x.ja)}</span><span class="c-n">${of(x.ja, l.filter(hasValue).length)}</span></div>
      <div class="c-stats"><div>${gap(median(l.map((m) => m.up)))}<small>距中位${l.length > 1 ? '（中位數）' : ''}</small></div>
      <div><b>${esc(fmt(median(l.map((m) => m.cur)), 1))}</b><small>現價 PE${l.length > 1 ? '（中位數）' : ''}</small></div>
      <div><b>${esc(fmt(median(l.map((m) => m.stats?.median)), 1))}</b><small>5 年 PE 中位</small></div></div></a>`;
    })
    .join('');
  const rest = none.length ? `<div class="card"><div class="c-head"><span class="c-name">還沒有估值的 ${none.length} 業種</span></div>${none.map((x) => `<div class="jp-ind"><span>${esc(x.zh)}</span><small>${of(x.ja, 0)}</small></div>`).join('')}</div>` : '';
  const gone = olderOnly.length ? `<div class="card"><div class="c-head"><span class="c-name">這一版沒有的個股</span><span class="c-n">${olderOnly.length} 檔</span></div><p class="hint">只在其他版本出現，不列入業種統計。</p>${olderOnly.map((s) => `<a class="jp-ind" href="#/jp/t/${s.code}"><span>${esc(s.code)} ${esc(s.name)}</span><small>看走勢 ›</small></a>`).join('')}</div>` : '';
  return `<div class="cards jp-one">${topixCard(d.topix)}</div><h2 class="sec-title">${total ? `TOPIX ${total}` : '日股'} <small>17 業種・有估值 ${ms.filter(hasValue).length} 檔</small></h2><div class="cards">${cards}${rest}${gone}</div>`;
}

export function jpSector(ver, ja, sort, s33) {
  const x = JP17.find((k) => k.ja === ja);
  const all = ver.data.stocks.map(buildJp).filter((m) => m.s17 === ja);
  const subs = (x?.s33 || []).filter((n) => all.some((m) => m.s33 === n));
  const list = sorted(all.filter((m) => !s33 || m.s33 === s33), sort);
  const sub = subs.length > 1 ? `<div class="chips" role="group" aria-label="33 業種">${chips([{ id: '', label: '全部' }, ...subs.map((n) => ({ id: n, label: n }))], (c) => c.id === (s33 || ''), 'data-jp33')}</div>` : '';
  return `<a class="back" href="#/jp">‹ 業種</a><h2 class="sec-title">${esc(x?.zh || ja)} <small>${list.length} 檔${subs.length === 1 ? `・${esc(subs[0])}` : ''}</small></h2>${sub}${list.length > 1 ? sortBar(sort) : ''}${list.length ? LEGEND : ''}<div class="list">${list.map((m) => row(m, ver.data.months)).join('') || empty('這個業種還沒有個股')}</div>`;
}

export function jpFilter(ver, filters, sort) {
  const ms = ver.data.stocks.map(buildJp);
  // 這一版沒有 PB 資料時不顯示也不套用 PB 條件
  const usable = JP_FILTERS.filter((f) => f.id !== 'pb1' || ms.some((m) => m.pb));
  const active = usable.filter((f) => filters.has(f.id));
  const list = sorted(ms.filter((m) => active.every((f) => f.test(m))), sort);
  return `<h2 class="sec-title">日股個股 <small>${list.length}／${ms.length} 檔</small></h2><div class="chips wrap" role="group" aria-label="條件">${chips(usable, (f) => filters.has(f.id), 'data-jpfilter')}</div>${sortBar(sort)}${LEGEND}<div class="list">${list.map((m) => row(m, ver.data.months)).join('') || empty('沒有符合條件的個股')}</div>`;
}

// 業種 EPS 增速：和去年同期比。null 是公司還沒公布；turn 是前年虧損、今年轉盈，不算百分比
function growthPanel(g) {
  if (!g) return '';
  const num = (v) => `<span class="${v < 0 ? 'jp-down' : ''}">${esc(fmt(v, 1))}</span>`;
  const cell = (c) => (c ? `<td class="num">${c.turn ? '轉盈' : num(c.g)}${c.gx != null ? `<small class="jp-etf">※${esc(fmt(c.gx, 1))}</small>` : ''}</td>` : '<td class="num jp-q">?</td>');
  const name = (r) => (r.key === 'TOPIX' ? 'TOPIX' : zh17(r.key));
  const rows = g.rows.map((r) => `<tr${r.key === 'TOPIX' ? ' class="jp-total"' : ''}><td>${esc(name(r))}${r.etf ? `<small class="jp-etf">ETF ${esc(r.etf)}</small>` : ''}</td>${r.v.map(cell).join('')}</tr>`).join('');
  const ex = g.rows.flatMap((r) => r.v.map((c, i) => (c?.ex?.length && r.key !== 'TOPIX' ? `${name(r)} ${g.cols[i]}：${c.ex.join('、')}` : ''))).filter(Boolean);
  return `
    <section class="panel"><h3>業種 EPS 增速 %</h3><div class="scroll"><table class="grid-t"><thead><tr><th>業種</th>${g.cols.map((c) => `<th class="num">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">和去年同期比。26 全年是公司財測對上年度實績。</p><p class="hint">「?」是公司還沒公布，也查不到免費公開的單季預估。</p>
    <p class="hint">※ 是排除個別公司一次性損益後的增速。</p>${ex.length ? `<details><summary>排除了哪些公司</summary>${ex.map((t) => `<p class="hint">${esc(t)}</p>`).join('')}</details>` : ''}
    <p class="hint">EPS 由成分股財報加總${g.coverage ? `，讀到的公司占各業種權重 ${esc(fmt(g.coverage[0], 0))}% 到 ${esc(fmt(g.coverage[1], 0))}%` : ''}。只有你看得到。</p></section>`;
}

export function jpMarket(ver) {
  const t = ver.data.topix;
  const ms = ver.data.stocks.map(buildJp);
  const counts = ver.data.universe?.counts || {};
  const rows = JP17.map((x) => {
    const l = ms.filter((m) => m.s17 === x.ja && m.v);
    return `<tr><td>${esc(x.zh)}<small class="jp-etf">ETF ${x.etf}</small></td><td class="num">${l.length}／${counts[x.ja] ?? '—'}</td><td class="num">${l.length ? gap(median(l.map((m) => m.up))) : '—'}</td><td class="num">${esc(fmt(median(l.map((m) => m.stats.median)), 1))}</td></tr>`;
  }).join('');
  return `<h2 class="sec-title">TOPIX</h2><div class="cards jp-one">${topixCard(t)}</div>${t?.note ? `<p class="hint jp-note">${esc(t.note)}</p>` : ''}
    <section class="panel"><h3>17 業種</h3><div class="scroll"><table class="grid-t"><thead><tr><th>業種</th><th class="num">有估值／名單</th><th class="num">距中位</th><th class="num">5 年 PE 中位</th></tr></thead><tbody>${rows}</tbody></table></div><p class="hint">一個業種有多檔時取中位數。</p><p class="hint">PE 是業種內個股的中位數，不是 ETF 的 PE。</p></section>${growthPanel(ver.data.sectorEps)}`;
}

const WHERE = { below: '低於價值區間', above: '高於價值區間', in: '在價值區間內' };

// 修正前後的 EPS 或 PE 中位數有變才寫
function wasText(old, now) {
  const [a, b] = [buildJp(old), buildJp(now)];
  const t = (v) => fmt(v, 2);
  const out = [];
  if (t(a.eps) !== t(b.eps)) out.push(`EPS ${t(a.eps)}`);
  if (t(a.stats?.median) !== t(b.stats?.median)) out.push(`PE 中位 ${t(a.stats?.median)}`);
  return out.length ? `修正前 ${out.join('、')}` : '';
}

const ITEM = { close: '月底股價', eps: '財測 EPS', pb: 'PB' };

function fixPanel(version, code) {
  const l = corrections(version, code);
  if (!l.length) return '';
  const when = (r) => (r.from === r.to ? mText(r.from) : `${mText(r.from)} 到 ${mText(r.to)}`);
  const tr = (r) => `<tr><td>${ITEM[r.item]}<small class="jp-etf">${esc(when(r))}</small></td><td class="num jp-q">${esc(fmt(r.was, 2))}</td><td class="num">${r.now == null ? '空白' : esc(fmt(r.now, 2))}</td><td class="num">修正 ${r.fix}</td></tr>`;
  const head = '<table class="grid-t"><thead><tr><th>項目</th><th class="num">舊值</th><th class="num">現在用</th><th class="num">哪一次</th></tr></thead><tbody>';
  const LIMIT = 6;
  return `<section class="panel"><h3>更正紀錄 <small class="jp-count">${l.length} 筆</small></h3>${head}${l.slice(0, LIMIT).map(tr).join('')}</tbody></table>${l.length > LIMIT ? `<details><summary>其餘 ${l.length - LIMIT} 筆</summary>${head}${l.slice(LIMIT).map(tr).join('')}</tbody></table></details>` : ''}<p class="hint">舊值只留作對照，不列入計算。</p></section>`;
}

export function jpStock(ver, code, versions) {
  let s = ver.data.stocks.find((x) => x.code === code);
  let from = ver;
  if (!s) {
    from = versions.find((v) => v.data.stocks.some((x) => x.code === code));
    s = from?.data.stocks.find((x) => x.code === code);
  }
  if (!s) return `<a class="back" href="#/jp">‹ 業種</a>${empty(`找不到 ${code}`)}`;
  const m = buildJp(s);
  const months = s.months || from.data.months;
  const st = m.stats;
  const yearend = s.pe?.basis === 'yearend';
  // 各版本：舊的 EPS 與股價換算成最新的股數，原始檔不動
  const points = versions
    .map((v) => ({ v, s: v.data.stocks.find((x) => x.code === code) }))
    .filter((p) => p.s)
    .map(({ v, s: o }) => {
      const newest = versions.map((k) => k.data.stocks.find((q) => q.code === code)).find(Boolean);
      const f = splitFactor(newest, o.closeDate || v.data.dataDate);
      const b = buildJp(o);
      const was = v.data.before.get(code);
      return { version: v.version, basis: (o.eps?.period || '').startsWith('CY') ? 'cy' : 'fy', eps: b.eps == null ? null : b.eps / f, pe: b.stats?.median ?? null, mid: b.v ? b.v.median / f : null, split: f !== 1, was: was ? wasText(was, o) : '' };
    });
  const verRows = points
    .map((p) => `<tr><td>${esc(p.version)}${p.split ? '＊' : ''}</td><td class="num">${esc(fmt(p.eps, 2))}</td><td class="num">${esc(fmt(p.pe, 2))}</td><td class="num">${esc(fmt(p.mid, 0))}</td></tr>${p.was ? `<tr class="jp-was"><td colspan="4">${esc(p.was)}</td></tr>` : ''}`)
    .join('');
  const pe = peChart(m, months);
  const eps = epsChart(m, months);
  const late = s.history?.stale || [];
  const stale = late.length ? `黃底的 ${late.length} 個月沒讀到當季文件，用的是前一季以前公布的財測：${monthRuns(late, months).map(([a, b]) => (a === b ? mText(months[a]) : `${mText(months[a])} 到 ${mText(months[b])}`)).join('、')}。` : '';
  const cur = m.cur ? `${fmt(m.cur, 2)}${m.rank != null ? `（第 ${Math.round(m.rank * 100)} 百分位）` : ''}` : '—';
  return `<a class="back" href="#/jp/s/${encodeURIComponent(m.s17)}">‹ ${esc(zh17(m.s17))}</a>
    <div class="d-head"><h2>${esc(m.code)}</h2><span class="jp-name">${esc(m.name)}</span><span class="tag">${esc(String(s.fyEndMonth))} 月決算</span></div>
    <div class="d-price"><span class="big">${esc(yen(m.price))}</span><span class="hint">${esc(dText(s.closeDate))} 收盤</span></div>
    ${from !== ver ? `<div class="alert"><b>${esc(ver.version)} 沒有這檔</b><br>以下是 ${esc(from.version)} 的資料。</div>` : ''}
    <section class="panel"><h3>${esc(from.version)} 的估值</h3><table class="kv"><tbody>
      <tr><th>財測 EPS</th><td>${esc(fmt(m.eps, 2))} ${epsTag(m)}</td></tr>
      <tr><th>現價 PE</th><td>${esc(cur)}</td></tr>
      <tr><th>5 年 PE 中位</th><td>${esc(fmt(st?.median, 2))} ${peTag(m, months)}${staleTag(m)}</td></tr>
      <tr><th>${yearend ? '5 年最低–最高' : '5 年 PE 區間'}</th><td>${st ? `${esc(fmt(st.p25, 2))}–${esc(fmt(st.p75, 2))}` : '—'}</td></tr>
      <tr><th>中位價</th><td>${m.v ? `${esc(yen0(m.v.median))}（${gap(m.up)}）` : '—'}</td></tr>
      <tr><th>價值區間</th><td>${m.v ? `${esc(yen0(m.v.low))}–${esc(fmt(m.v.high, 0))}` : '—'}</td></tr></tbody></table>
      ${rangeBar(m)}<p class="hint">${m.where ? `${WHERE[m.where]}。` : m.loss ? '公司財測是虧損，不算估值。' : 'EPS 或 PE 不足，不算估值。'}${esc(missingText(s.eps))}</p></section>
    ${pe ? `<section class="panel"><h3>每個月底的 PE</h3>${pe}<p class="hint">${esc(gapText(s, months))}${esc(s.peNote || '')}橘色帶是第 25 到 75 百分位，虛線是中位數。</p></section>` : ''}
    ${eps ? `<section class="panel"><h3>當時的公司財測 EPS</h3>${eps}<p class="hint">日圓${(s.splits || []).length ? `，已換算成 ${s.splits.map((x) => `1 拆 ${x.ratio}`).join('、')} 之後的股數` : ''}。</p>${stale ? `<p class="hint">${esc(stale)}</p>` : ''}</section>` : ''}
    ${pbPanel(m)}${(s.alerts || []).map((a) => `<div class="alert"><b>${esc(a.title)}</b><br>${esc(a.text)}</div>`).join('')}
    ${fixPanel(from, code)}<section class="panel"><h3>每季版本</h3>${trendChart([...points].reverse())}<table class="grid-t"><thead><tr><th>版本</th><th class="num">EPS</th><th class="num">PE 中位</th><th class="num">中位價</th></tr></thead><tbody>${verRows}</tbody></table>
      <p class="hint">${points.some((p) => p.split) ? '＊舊版本已換算成分割後的股數。' : ''}${points.length < 2 ? '下一季上傳後新增一列，舊版本不會被蓋掉。累積兩季以上會畫成走勢線。' : '舊版本不會被蓋掉。'}</p></section>`;
}

// ---------- 上傳前確認 ----------
const KIND = { same: '不變', added: '<span class="tag">新納入</span>', year: '<span class="tag jp-warn">換年度</span>', na: '—' };

// 逐項比對的件數
function cmpPanel(p) {
  const c = p.cmp;
  if (!c) return '';
  const I = c.items;
  const n = (v, cls = '') => `<td class="num ${v ? cls : 'jp-q'}">${fmt(v, 0)}</td>`;
  const tr = (name, unit, x) => `<tr><td>${name}<small class="jp-etf">${unit}</small></td>${n(x.add, 'jp-up')}${n(x.same)}${n(x.fix + x.blank, 'jp-old')}</tr>`;
  const both = p.report.summary.total - c.added.length;
  const blank = Object.values(I).reduce((a, x) => a + x.blank, 0);
  const names = (l, k = 12) => `${l.slice(0, k).map((x) => `${x.code} ${x.name}`).join('、')}${l.length > k ? ` 等 ${l.length} 檔` : ''}`;
  return `<section class="panel"><h3>和 App 裡的 ${esc(p.against)} 比對</h3><table class="grid-t"><thead><tr><th>項目</th><th class="num">新增</th><th class="num">相同</th><th class="num">更正</th></tr></thead><tbody>
      ${tr('公司', '檔', { add: c.added.length, same: both - c.changed.length, fix: c.changed.length, blank: 0 })}${tr('月底股價', '月', I.close)}${tr('當時的財測 EPS', '月', I.eps)}${tr('每季 PB', '季', I.pb)}${tr('業種 EPS 增速', '格', I.sector)}</tbody></table>
      ${c.added.length ? `<p class="hint">新增的公司：${esc(names(c.added))}。</p>` : ''}
      ${blank ? `<p class="hint">更正裡有 ${blank} 個是新檔改成空白。</p>` : ''}
      <p class="hint">${p.isFix ? '相同的略過。更正的用新值，舊值可以在個股頁的「更正紀錄」查到。' : `${esc(p.against)} 不會改動，這裡只列出重疊期間的差別。`}</p>
      ${p.isFix && c.kept.length ? `<p class="hint">新檔沒有、維持原樣的 ${c.kept.length} 檔：${esc(names(c.kept))}。</p>` : ''}</section>
    ${c.pe.length ? `<div class="alert"><b>5 年 PE 中位數變動超過 10%：${c.pe.length} 檔</b><br>${esc(c.pe.slice(0, 20).map((x) => `${x.code} ${x.name} ${fmt(x.was, 2)} → ${fmt(x.now, 2)}`).join('、'))}${c.pe.length > 20 ? '…' : ''}</div>` : ''}`;
}

export function jpUpload(p) {
  const { file, report, diff, against, isFix, fixNo } = p;
  const back = '<a class="back" href="#/settings">‹ 設定</a>';
  const title = isFix ? `${file.version} 修正 ${fixNo}` : `${file.version || '日股檔'}`;
  const head = `${back}<h2 class="sec-title">確認 ${esc(title)} <small>${file.stocks?.length || 0} 檔</small></h2>`;
  const cancel = '<button class="btn jp-wide" data-act="jpcancel">取消</button>';
  if (report.errors.length)
    return `${head}<div class="alert"><b>不能上傳，有 ${report.errors.length} 個錯誤</b><ul>${report.errors.slice(0, 20).map((e) => `<li>${esc(e)}</li>`).join('')}</ul>${report.errors.length > 20 ? `<p>其餘 ${report.errors.length - 20} 個沒有列出。</p>` : ''}</div>${cancel}`;
  if (p.nothing) return `${head}<section class="panel"><h3>沒有新的資料</h3><p>內容和 App 裡的 ${esc(file.version)} 相同，不用上傳。</p>${cancel}</section>`;
  const S = report.summary;
  const months = file.months.length;
  const some = (l, n = 12) => (l.length ? `${l.length} 檔（${l.slice(0, n).join('、')}${l.length > n ? '…' : ''}）` : '0 檔');
  const count = (k) => diff.rows.filter((r) => r.kind === k).length;
  const cells = [
    ['上修', count('up'), 'jp-up'],
    ['下修', count('down'), 'jp-down'],
    ['不變', count('same'), ''],
    ['換年度', count('year'), ''],
    ['新納入', count('added'), ''],
    ['移出', diff.removed.length, ''],
  ].filter(([k, n]) => n || ['上修', '下修', '不變'].includes(k));
  const order = { up: 0, down: 0, same: 1, year: 2, added: 3, na: 4 };
  const rows = (isFix ? diff.rows.filter((r) => r.kind !== 'same') : [...diff.rows]).sort((a, b) => order[a.kind] - order[b.kind] || Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0));
  const chg = (r) => (r.kind === 'up' || r.kind === 'down' ? (r.change == null ? (r.kind === 'up' ? '上修' : '下修') : gap(r.change, Math.abs(r.change) < 0.001 ? 2 : 1)) : KIND[r.kind]);
  const tr = (r) => `<tr><td>${esc(r.code)}${r.split ? '＊' : ''}</td><td class="num">${esc(fmt(r.before, 2))}</td><td class="num">${esc(fmt(r.after, 2))}</td><td class="num">${chg(r)}</td></tr>`;
  const LIMIT = 30;
  const table = (l) => `<table class="grid-t"><thead><tr><th>代碼</th><th class="num">前次</th><th class="num">這次</th><th class="num">變動</th></tr></thead><tbody>${l.map(tr).join('')}</tbody></table>`;
  const big = rows.filter((r) => r.big);
  const action = `<p>${isFix ? `存成 <b>${esc(title)}</b>，只存有變動的 ${file.stocks.length} 檔。原來的檔案不改也不刪，要反悔時到設定刪除這次的修正就好。` : `存成新版本 <b>${esc(file.version)}</b>，之後每季另存，不覆蓋。`}</p><button class="btn primary jp-wide" data-act="jpupload" ${p.busy ? 'disabled' : ''}>確認，加密並上傳</button>`;
  const act = `<section class="panel">${action}${cancel}<p class="hint" id="jpMsg" role="status">${esc(p.msg || '')}</p></section>`;
  // 同一季加入時，按鈕放在比對結果下面，不用捲到最底
  return `${head}${cmpPanel(p)}${isFix ? act : ''}
    <section class="panel"><table class="kv"><tbody><tr><th>格式檢查</th><td>通過</td></tr>
      <tr><th>有公司財測</th><td>${S.total - S.noEps.length} 檔</td></tr>
      ${S.noEps.length ? `<tr><th>沒有財測</th><td>${esc(some(S.noEps))}</td></tr>` : ''}${S.loss.length ? `<tr><th>財測虧損</th><td>${esc(some(S.loss))}</td></tr>` : ''}
      <tr><th>${months} 個月 PE 完整</th><td>${S.total - S.short.length - S.noPe.length} 檔</td></tr>
      ${S.short.length ? `<tr><th>月份不足</th><td>${esc(some(S.short.map((x) => `${x.code}，${x.n} 個月`), 6))}</td></tr>` : ''}${S.noPe.length ? `<tr><th>沒有 PE</th><td>${esc(some(S.noPe))}</td></tr>` : ''}
      ${S.stale ? `<tr><th>沿用舊財測</th><td>${S.stale} 檔有這種月份</td></tr>` : ''}${S.pb ? `<tr><th>每季 PB</th><td>${S.pb} 檔</td></tr>` : ''}${file.sectorEps ? `<tr><th>業種 EPS 增速</th><td>${file.sectorEps.rows.filter((r) => r.key !== 'TOPIX').length} 業種</td></tr>` : ''}
      ${S.expected && file.stocks.length && S.total > S.expected / 2 ? `<tr><th>TOPIX 名單</th><td>${S.total}／${S.expected} 檔</td></tr>` : ''}</tbody></table></section>
    ${big.length ? `<div class="alert"><b>EPS 變動超過 30%：${big.length} 檔</b><br>${esc(big.map((r) => `${r.code} ${pct(r.change)}`).join('、'))}</div>` : ''}
    <section class="panel"><h3>EPS 差異</h3><p class="hint">${against ? `和 ${esc(against)} 比較。` : '第一次上傳，和公司前一次公布的財測比較。'}</p>
      <div class="jp-diff ${cells.length === 4 ? 'four' : ''}">${cells.map(([k, n, c]) => `<div><b class="${n ? c : ''}">${n}</b><small>${k}</small></div>`).join('')}</div>
      ${rows.length ? table(rows.slice(0, LIMIT)) : ''}${isFix && count('same') ? '<p class="hint">不變的不列出。</p>' : ''}${rows.length > LIMIT ? `<details><summary>其餘 ${rows.length - LIMIT} 檔</summary>${table(rows.slice(LIMIT))}</details>` : ''}
      ${diff.removed.length ? `<p class="hint">${isFix ? '修正檔沒有包含，維持原來的資料' : '移出'}：${esc(diff.removed.map((r) => `${r.code} ${r.name}`).join('、'))}</p>` : ''}
      <p class="hint">${rows.some((r) => r.split) ? '＊前次已換算成分割後的股數。' : ''}${count('year') ? '換年度的個股不算上修或下修。' : ''}變動超過 30% 會另外警告，這次 ${big.length} 檔。</p></section>
    ${isFix ? '' : act}`;
}

// 設定頁的日股版本清單
export function jpVersions(versions, current, failed) {
  const kb = (b) => `${new Date(b.created_at).toLocaleDateString('zh-TW')} · ${Math.max(1, Math.round(b.size / 1024))}KB`;
  const li = versions
    .map((v) => {
      const on = v === current;
      const fixes = v.fixes.map((f) => `<li class="jp-sub"><span>修正 ${f.fix}<small>${kb(f)}・${f.data.stocks.length} 檔</small></span><button class="btn sm danger" data-jpdel="${f.id}">刪除</button></li>`).join('');
      return `<li><span>日股 ${esc(v.version)}<small>${kb(v)}・${v.data.stocks.length} 檔</small></span><button class="btn sm ${on ? 'on' : ''}" data-jpuse="${esc(v.version)}">${on ? '使用中' : '使用'}</button>${v.fixes.length ? '' : `<button class="btn sm danger" data-jpdel="${v.id}">刪除</button>`}</li>${fixes}`;
    })
    .join('');
  return `<section class="panel"><h3>日股版本</h3><ul class="blobs">${li || '<li class="hint">無</li>'}</ul>${failed.length ? `<p class="hint">讀不到或解不開 ${failed.length} 個：</p><ul class="blobs">${failed.map((b) => `<li><span>日股 ${esc(b.version)}${b.fix ? ` 修正 ${b.fix}` : ''}<small>${kb(b)}</small></span><button class="btn sm danger" data-jpdel="${b.id}">刪除</button></li>`).join('')}</ul>` : ''}<p class="hint">只有你看得到，唯讀帳號讀不到。有修正檔的版本，要先刪除修正檔才能刪除完整檔。</p></section>`;
}
