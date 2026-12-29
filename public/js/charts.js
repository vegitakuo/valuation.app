// SVG 小圖：不用 inline style（符合 CSP），顏色由 styles.css 的 class 控制
import { fmt } from './calc.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function domain(values) {
  const v = values.filter((x) => x != null && isFinite(x));
  if (!v.length) return null;
  let lo = Math.min(...v);
  let hi = Math.max(...v);
  if (lo === hi) {
    lo *= 0.9;
    hi *= 1.1;
  }
  const pad = (hi - lo) * 0.06;
  return [lo - pad, hi + pad];
}

// 清單列用：一條價值區間 + 市價位置（美股是 26 年，日股是目前版本）
export function miniRange(m) {
  return miniBar(m.v26, m.price, '26價值區間');
}

export function miniBar(r, price, name) {
  const W = 120;
  const H = 18;
  const d = domain([r?.low, r?.high, r?.median, price]);
  if (!d || r?.low == null || r?.high == null) return `<svg class="mini" viewBox="0 0 ${W} ${H}" aria-hidden="true"><line class="axis" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/></svg>`;
  const x = (v) => ((v - d[0]) / (d[1] - d[0])) * W;
  let s = `<svg class="mini" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(name)} ${fmt(r.low)}–${fmt(r.high)}，市價 ${fmt(price)}">`;
  s += `<line class="axis" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/>`;
  s += `<rect class="band26" x="${x(r.low)}" y="5" width="${Math.max(2, x(r.high) - x(r.low))}" height="8" rx="4"/>`;
  if (r.median != null) s += `<line class="median" x1="${x(r.median)}" x2="${x(r.median)}" y1="3" y2="15"/>`;
  if (price != null) s += `<line class="pricemark-ring" x1="${x(price)}" x2="${x(price)}" y1="0" y2="${H}"/><line class="pricemark" x1="${x(price)}" x2="${x(price)}" y1="0" y2="${H}"/>`;
  return s + '</svg>';
}

// 詳細頁：26 / 27 價值區間、支撐帶、市價線
export function rangeChart(m, labels = ['26年', '27年']) {
  const rows = [];
  if (m.v26) rows.push({ key: labels[0], r: m.v26, cls: 'band26' });
  if (m.v27) rows.push({ key: labels[1], r: m.v27, cls: 'band27' });
  return valueChart({ rows, zones: m.support.zones, price: m.price });
}

// 美股與日股共用：每列一個價值區間（rows: [{ key, r:{low,high,median}, cls }]）、支撐帶、價格線
export function valueChart({ rows, zones = [], price, priceLabel = '市價' }) {
  const W = 340;
  const L = Math.max(34, Math.max(0, ...rows.map((x) => String(x.key).length)) * 6.6 + 6);
  const R = 10;
  const vals = [price];
  rows.forEach(({ r }) => vals.push(r.low, r.high, r.median));
  zones.forEach((z) => vals.push(z.lo, z.hi));
  const d = domain(vals);
  if (!d) return '';
  const rowH = 30;
  const top = 22;
  const nRows = rows.length + (zones.length ? 1 : 0);
  const H = top + nRows * rowH + 22;
  const x = (v) => L + ((v - d[0]) / (d[1] - d[0])) * (W - L - R);
  let s = `<svg class="range" viewBox="0 0 ${W} ${H}" role="img" aria-label="價值區間與支撐">`;
  // 刻度
  const ticks = niceTicks(d[0], d[1], 4);
  ticks.forEach((t) => {
    s += `<line class="grid" x1="${x(t)}" x2="${x(t)}" y1="${top - 4}" y2="${H - 18}"/>`;
    s += `<text class="tick" x="${x(t)}" y="${H - 5}" text-anchor="middle">${esc(fmt(t, t >= 100 ? 0 : 1))}</text>`;
  });
  rows.forEach(({ key, r, cls }, i) => {
    const y = top + i * rowH;
    s += `<text class="rowlabel" x="0" y="${y + 15}">${esc(key)}</text>`;
    if (r.low != null && r.high != null) {
      s += `<rect class="${cls}" x="${x(r.low)}" y="${y + 5}" width="${Math.max(3, x(r.high) - x(r.low))}" height="14" rx="4"><title>${esc(key)} 價值區間 ${esc(fmt(r.low))}–${esc(fmt(r.high))}</title></rect>`;
    }
    if (r.median != null) s += `<line class="median" x1="${x(r.median)}" x2="${x(r.median)}" y1="${y + 2}" y2="${y + 22}"><title>${esc(key)} 中位 ${esc(fmt(r.median))}</title></line>`;
  });
  if (zones.length) {
    const y = top + rows.length * rowH;
    s += `<text class="rowlabel" x="0" y="${y + 15}">支撐</text>`;
    zones.forEach((z) => {
      const cls = z.label === '超強' || z.label === '強' ? 'zone-strong' : 'zone-mid';
      s += `<rect class="${cls}" x="${x(z.lo)}" y="${y + 5}" width="${Math.max(3, x(z.hi) - x(z.lo))}" height="14" rx="2"><title>支撐 ${z.lo}–${z.hi} ${esc(z.label)}</title></rect>`;
    });
  }
  if (price != null) {
    const px = x(price);
    s += `<line class="pricemark-ring" x1="${px}" x2="${px}" y1="${top - 6}" y2="${H - 18}"/>`;
    s += `<line class="pricemark" x1="${px}" x2="${px}" y1="${top - 6}" y2="${H - 18}"/>`;
    const anchor = px > W - 60 ? 'end' : px < L + 30 ? 'start' : 'middle';
    s += `<text class="pricelabel" x="${px}" y="12" text-anchor="${anchor}">${esc(priceLabel)} ${esc(fmt(price))}</text>`;
  }
  return s + '</svg>';
}

// EPS 修正走勢
export function sparkline(vals) {
  const v = vals.filter((x) => typeof x === 'number');
  if (v.length < 2) return '';
  const W = 300;
  const H = 70;
  const P = 10;
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const span = hi - lo || Math.abs(hi) || 1;
  const x = (i) => P + (i / (v.length - 1)) * (W - P * 2 - 40);
  const y = (val) => H - P - ((val - lo) / span) * (H - P * 2 - 10);
  const pts = v.map((val, i) => `${x(i)},${y(val)}`).join(' ');
  let s = `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="26年EPS修正 ${v.join(' → ')}">`;
  s += `<polyline class="sparkline" points="${pts}"/>`;
  v.forEach((val, i) => {
    s += `<circle class="sparkdot" cx="${x(i)}" cy="${y(val)}" r="4"><title>第${i + 1}次 ${val}</title></circle>`;
  });
  const last = v.length - 1;
  s += `<text class="sparklabel" x="${x(last) + 8}" y="${y(v[last]) + 4}">${esc(v[last])}</text>`;
  return s + '</svg>';
}

function niceTicks(lo, hi, n) {
  const span = hi - lo;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= step0) || mag * 10;
  const out = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(+t.toFixed(6));
  return out;
}
