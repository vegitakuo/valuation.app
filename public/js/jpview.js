// 日股畫面：只回傳 HTML 字串。不用 inline style（CSP），顏色與間距由 styles.css 的 jp- class 控制。
import { fmt, pct } from './calc.js';
import { esc, miniBar, valueChart } from './charts.js';
import { corrections } from './jpdiff.js';
import { JP17, PB_MIN, buildJp, peSeries, splitFactor, periodText, missingText, gapText, monthRuns, mText, dText } from './jp.js';

const yen = (v) => (v == null || !isFinite(v) ? '—' : `¥${v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 1 })}`);
const yen0 = (v) => (v == null ? '—' : `¥${fmt(v, 0)}`);
const gap = (v, d = 1) => (v == null ? '<b>—</b>' : `<b class="${v > 0 ? 'jp-up' : v < 0 ? 'jp-down' : ''}">${esc(pct(v, d))}</b>`);
const zh17 = (ja) => JP17.find((x) => x.ja === ja)?.zh || ja;
const empty = (t) => `<p class="hint">${esc(t)}</p>`;
// 估值是哪一年哪一季：版本 2026Q4 → 2026 Q4
export const vq = (v) => String(v || '').replace(/^(\d{4})Q([1-4])$/, '$1 Q$2');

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

// 和美股清單列同一個樣式：代碼、EPS 年度、價格；價值區間小圖與距中位；有疑點才出第三行
function row(m, all, ver) {
  const months = m.raw.months || all;
  const warns = [];
  if (m.eps == null) warns.push('沒有財測');
  else if (m.loss) warns.push('財測虧損');
  if (!m.stats) warns.push('沒有 PE');
  else if (m.raw.history && m.stats.n < months.length) warns.push(`PE ${m.stats.n}／${months.length} 個月`);
  if (m.raw.history?.stale?.length) warns.push(`沿用舊財測 ${m.raw.history.stale.length} 個月`);
  return `<a class="row" href="#/jp/t/${m.code}">
    <div class="r1"><span class="tk">${esc(m.code)}</span>${warns.length ? '<span class="warn" title="數據有疑點">⚠</span>' : ''}<span class="jp-name">${esc(m.name)}</span>${m.raw.eps?.period ? `<span class="fy">${esc(periodText(m.raw.eps.period))}</span>` : ''}<span class="px">${esc(yen(m.price))}</span></div>
    <div class="r2">${miniBar(m.v, m.price, `${vq(ver)} 價值區間`)}<span class="up">${esc(vq(ver))} 中位 ${esc(pct(m.up))}</span></div>
    ${warns.length ? `<div class="r3"><span class="sup">${esc(warns.join('・'))}</span></div>` : ''}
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
// 業種 EPS 增速表裡的全年欄（例如 26全年），和美股板塊卡片的增速行同一個寫法
function growthLine(g, ja) {
  const r = g?.rows?.find((x) => x.key === ja);
  if (!r) return '';
  const cells = g.cols.map((c, i) => [c, r.v[i]]).filter(([c]) => c.includes('全年'));
  if (!cells.length) return '';
  const t = ([c, v]) => `${c} ${v == null ? '—（未公布）' : v.turn ? '轉盈' : `${fmt(v.g, 1)}%`}`;
  return `<div class="c-growth">業種EPS增速 ${esc(cells.map(t).join(' · '))}</div>`;
}

export function jpHome(ver, olderOnly) {
  const d = ver.data;
  const q = vq(ver.version);
  const ms = d.stocks.map(buildJp);
  const counts = d.universe?.counts || {};
  const have = JP17.filter((x) => ms.some((m) => m.s17 === x.ja));
  const none = JP17.filter((x) => !have.includes(x));
  const of = (ja, n) => (counts[ja] ? `${n}／${counts[ja]}支` : `${n}支`);
  const cards = have
    .map((x) => {
      const l = ms.filter((m) => m.s17 === x.ja);
      const below = l.filter((m) => m.where === 'below').length;
      return `<a class="card" href="#/jp/s/${encodeURIComponent(x.ja)}"><div class="c-head"><span class="c-name">${esc(x.zh)}</span><span class="c-etf">${esc(x.etf)}</span><span class="c-n">${of(x.ja, l.length)}</span></div>
      <div class="c-stats"><div><b>${esc(pct(median(l.map((m) => m.up))))}</b><small>距中位（中位數）</small></div>
      <div><b>${below}</b><small>低於價值下限</small></div>
      <div><b>${esc(fmt(median(l.map((m) => m.cur)), 1))}</b><small>現價PE（中位數）</small></div></div>${growthLine(d.sectorEps, x.ja)}</a>`;
    })
    .join('');
  const rest = none.length ? `<div class="card"><div class="c-head"><span class="c-name">還沒有估值的 ${none.length} 業種</span></div>${none.map((x) => `<div class="jp-ind"><span>${esc(x.zh)}</span><small>${of(x.ja, 0)}</small></div>`).join('')}</div>` : '';
  const gone = olderOnly.length ? `<div class="card"><div class="c-head"><span class="c-name">這一版沒有的個股</span><span class="c-n">${olderOnly.length}支</span></div><p class="hint">只在其他版本出現，不列入業種統計。</p>${olderOnly.map((s) => `<a class="jp-ind" href="#/jp/t/${s.code}"><span>${esc(s.code)} ${esc(s.name)}</span><small>看走勢 ›</small></a>`).join('')}</div>` : '';
  return `<h2 class="sec-title">TOPIX-17 業種 <small>${esc(q)} 估值</small></h2><div class="cards">${cards}${rest}${gone}</div>`;
}

export function jpSector(ver, ja, sort, s33) {
  const x = JP17.find((k) => k.ja === ja);
  const all = ver.data.stocks.map(buildJp).filter((m) => m.s17 === ja);
  const subs = (x?.s33 || []).filter((n) => all.some((m) => m.s33 === n));
  const list = sorted(all.filter((m) => !s33 || m.s33 === s33), sort);
  const sub = subs.length > 1 ? `<div class="chips" role="group" aria-label="33 業種">${chips([{ id: '', label: '全部' }, ...subs.map((n) => ({ id: n, label: n }))], (c) => c.id === (s33 || ''), 'data-jp33')}</div>` : '';
  return `<a class="back" href="#/jp">‹ 業種</a><h2 class="sec-title">${esc(x?.zh || ja)} <small>${list.length}支${subs.length === 1 ? `・${esc(subs[0])}` : ''}</small></h2>${sub}${list.length > 1 ? sortBar(sort) : ''}<div class="list">${list.map((m) => row(m, ver.data.months, ver.version)).join('') || empty('這個業種還沒有個股')}</div>`;
}

export function jpFilter(ver, filters, sort) {
  const ms = ver.data.stocks.map(buildJp);
  // 這一版沒有 PB 資料時不顯示也不套用 PB 條件
  const usable = JP_FILTERS.filter((f) => f.id !== 'pb1' || ms.some((m) => m.pb));
  const active = usable.filter((f) => filters.has(f.id));
  const list = sorted(ms.filter((m) => active.every((f) => f.test(m))), sort);
  return `<h2 class="sec-title">篩選 <small>${list.length}/${ms.length}支</small></h2><div class="chips wrap" role="group" aria-label="條件">${chips(usable, (f) => filters.has(f.id), 'data-jpfilter')}</div>${sortBar(sort)}<div class="list">${list.map((m) => row(m, ver.data.months, ver.version)).join('') || empty('沒有符合條件的個股')}</div>`;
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

// TOPIX 的價值區間：分析師目標 PE × 公司財測 EPS；EPS＝收盤價 ÷ 公司財測 PE（檔案沒有直接給 EPS）
function topixValue(t) {
  const a = t?.analystPe;
  if (!a || !(t.close > 0) || !(t.forecastPe > 0)) return null;
  const eps = t.close / t.forecastPe;
  return { eps, pe: a, r: { low: a.low * eps, high: a.high * eps, median: a.median * eps } };
}

// 價值區間圖的兩列：這一版（藍）與上一版（橘），列名是哪一年哪一季
const BAND = ['band26', 'band27'];
const SW = ['sw26', 'sw27'];

export function jpMarket(ver, versions = [ver]) {
  const t = ver.data.topix;
  const ms = ver.data.stocks.map(buildJp);
  const counts = ver.data.universe?.counts || {};
  const i = versions.indexOf(ver);
  const list = [ver, ...versions.slice(i + 1).filter((v) => topixValue(v.data.topix)).slice(0, 1)]
    .map((v) => ({ v, x: topixValue(v.data.topix) }))
    .filter((p) => p.x);
  const price = t?.close ?? null;
  const chart = list.length ? valueChart({ rows: list.map((p, k) => ({ key: p.v.version, r: p.x.r, cls: BAND[k] })), price, priceLabel: '收盤' }) : '';
  const legend = list.length ? `<div class="legend">${list.map((p, k) => `<span><i class="sw ${SW[k]}"></i>${esc(vq(p.v.version))} 估值</span>`).join('')}<span><i class="sw swpx"></i>收盤</span></div>` : '';
  const vrows = list
    .map(({ v, x }) => `<tr><td>${esc(vq(v.version))}</td><td>${esc(fmt(x.pe.low, 1))}–${esc(fmt(x.pe.high, 1))} / ${esc(fmt(x.pe.median, 1))}</td><td>${esc(fmt(x.eps, 1))}</td><td>${esc(fmt(x.r.low, 0))}–${esc(fmt(x.r.high, 0))}</td><td>${esc(fmt(x.r.median, 0))}</td><td>${price ? esc(pct(x.r.median / price - 1)) : '—'}</td></tr>`)
    .join('');
  const dates = ms.map((m) => m.raw.closeDate).filter(Boolean).sort();
  const live = price ? `<div class="d-price"><span class="big">${esc(fmt(price, 2))}</span><div class="hint">TOPIX ${dates.length ? `${esc(dText(dates[dates.length - 1]))} ` : ''}收盤（${esc(vq(ver.version))} 檔案值）・公司財測 PE ${esc(fmt(t.forecastPe, 2))}</div></div>` : '';
  const rows = JP17.map((x) => {
    const l = ms.filter((m) => m.s17 === x.ja && m.v);
    return `<tr><td>${esc(x.zh)}<small class="jp-etf">ETF ${x.etf}</small></td><td class="num">${l.length}／${counts[x.ja] ?? '—'}</td><td class="num">${l.length ? gap(median(l.map((m) => m.up))) : '—'}</td><td class="num">${esc(fmt(median(l.map((m) => m.stats.median)), 1))}</td></tr>`;
  }).join('');
  return `<h2 class="sec-title">東證股價指數（TOPIX）</h2>${live}
    <section class="panel"><h3>前瞻價值交易範圍（${esc(vq(ver.version))} 估值）</h3>
      ${chart}${legend}
      ${vrows ? `<div class="scroll"><table class="grid-t"><thead><tr><th>估值季度</th><th>PE區間/中位</th><th>EPS</th><th>價值區間</th><th>中位</th><th>距中位</th></tr></thead><tbody>${vrows}</tbody></table></div>` : '<p class="hint">這一版沒有分析師目標 PE，畫不出價值區間。</p>'}
      <p class="hint">PE 是分析師目標 PE。EPS＝收盤價 ÷ 公司財測 PE，價值區間＝PE × EPS，由 App 推算。距中位都和 ${esc(vq(ver.version))} 的收盤價比。</p>${t?.note ? `<p class="hint">${esc(t.note)}</p>` : ''}</section>
    <section class="panel"><h3>17 業種（${esc(vq(ver.version))} 估值）</h3><div class="scroll"><table class="grid-t"><thead><tr><th>業種</th><th class="num">有估值／名單</th><th class="num">距中位</th><th class="num">5 年 PE 中位</th></tr></thead><tbody>${rows}</tbody></table></div><p class="hint">一個業種有多支時取中位數。PE 是業種內個股的中位數，不是 ETF 的 PE。</p></section>${growthPanel(ver.data.sectorEps)}`;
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
  // 價值區間圖：這一版與上一版（舊版換算成現在的股數），列名是估值的年與季
  const fi = versions.indexOf(from);
  const prevV = versions.slice(fi + 1).find((v) => v.data.stocks.some((x) => x.code === code));
  const bands = [{ v: from, r: m.v, eps: m.raw.eps?.period }];
  if (prevV) {
    const o = prevV.data.stocks.find((x) => x.code === code);
    const b = buildJp(o);
    const f = splitFactor(s, o.closeDate || prevV.data.dataDate);
    if (b.v) bands.push({ v: prevV, r: { low: b.v.low / f, high: b.v.high / f, median: b.v.median / f }, eps: o.eps?.period, split: f !== 1 });
  }
  const shown = bands.filter((x) => x.r);
  const chart = shown.length ? valueChart({ rows: shown.map((x, k) => ({ key: x.v.version, r: x.r, cls: BAND[k] })), price: m.price, priceLabel: '收盤' }) : '';
  const legend = shown.length ? `<div class="legend">${shown.map((x, k) => `<span><i class="sw ${SW[k]}"></i>${esc(vq(x.v.version))} 估值${x.eps ? `（${esc(periodText(x.eps))} EPS）` : ''}${x.split ? '＊' : ''}</span>`).join('')}<span><i class="sw swpx"></i>收盤</span></div>` : '';
  const q = vq(from.version);
  const pos = m.v && m.price && m.v.high > m.v.low ? (m.price - m.v.low) / (m.v.high - m.v.low) : null;
  const warns = [];
  if (m.eps == null) warns.push('沒有公司財測，不算估值。');
  else if (m.loss) warns.push('公司財測是虧損，不算估值。');
  if (!st) warns.push('沒有 PE，不算估值。');
  return `<a class="back" href="#/jp/s/${encodeURIComponent(m.s17)}">‹ ${esc(zh17(m.s17))}</a>
    <div class="d-head"><h2>${esc(m.code)}</h2>${m.raw.eps?.period ? `<span class="fy">${esc(periodText(m.raw.eps.period))}</span>` : ''}<span class="tag">${esc(q)} 估值</span></div>
    <div class="d-price"><span class="big">${esc(yen(m.price))}</span><div class="hint">${esc(m.name)}・${esc(dText(s.closeDate))} 收盤・${esc(String(s.fyEndMonth))} 月決算</div></div>
    ${from !== ver ? `<div class="alert"><b>${esc(vq(ver.version))} 沒有這支</b><br>以下是 ${esc(vq(from.version))} 的資料。</div>` : ''}
    ${warns.length ? `<div class="alert"><b>⚠ 數據疑點</b><ul>${warns.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    <section class="panel"><h3>價值區間（${esc(q)} 估值）</h3>${chart}${legend}
      <table class="kv"><tbody>
      <tr><th>PE 區間/中位</th><td>${st ? `${esc(fmt(st.p25, 2))} – ${esc(fmt(st.p75, 2))} / ${esc(fmt(st.median, 2))}` : '—'} ${peTag(m, months)}${staleTag(m)}</td></tr>
      <tr><th>財測 EPS</th><td>${esc(fmt(m.eps, 2))} ${epsTag(m)}</td></tr>
      <tr><th>${esc(q)} 價值</th><td>${m.v ? `${esc(yen0(m.v.low))} – ${esc(yen0(m.v.high))} / 中位 ${esc(yen0(m.v.median))}` : '—'}</td></tr>
      <tr><th>距${esc(q)}中位</th><td>${m.v ? gap(m.up) : '—'}</td></tr>
      <tr><th>現價 PE</th><td>${esc(cur)}</td></tr>
      <tr><th>價位置</th><td>${pos != null ? `${(pos * 100).toFixed(0)}%（0%=下限，100%=上限）` : '—'}</td></tr></tbody></table>
      <p class="hint">${m.where ? `${WHERE[m.where]}。` : ''}PE 區間是近 5 年${yearend ? '年底' : s.pe?.basis === 'actual' ? '實績' : '月底'} PE 的第 25 到 75 百分位，價值區間＝PE × 財測 EPS。${esc(missingText(s.eps))}${shown.some((x) => x.split) ? '＊舊版本已換算成分割後的股數。' : ''}</p></section>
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
