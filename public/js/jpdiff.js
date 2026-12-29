// 日股上傳比對：新檔和 App 裡的資料逐項比，分成新增、相同、更正。全部在手機端執行。
// 規則：數字不同時用新值，舊檔不改也不刪，舊值由 corrections() 從舊檔讀出來對照。
import { peStats, quarters, splitFactor } from './jp.js';

const monthsOf = (s, data) => s?.months || data.months;
const isNum = (v) => typeof v === 'number' && isFinite(v);
const count = () => ({ add: 0, same: 0, fix: 0, blank: 0 });

// 畫面顯示到小數兩位，差不到 0.005 算相同；分割換算後再放寬 0.05%
function kindOf(was, now, f = 1) {
  const a = isNum(was) ? was / f : null;
  const b = isNum(now) ? now : null;
  if (a == null && b == null) return null;
  if (a == null) return 'add';
  if (b == null) return 'blank';
  return Math.abs(a - b) < Math.max(0.0051, f === 1 ? 0 : Math.abs(b) * 0.0005) ? 'same' : 'fix';
}

const pbOf = (s) => {
  const p = s?.pb;
  return p ? new Map(quarters(p.from, p.close.length).map((q, i) => [q, p.close[i] > 0 && p.bps[i] > 0 ? p.close[i] / p.bps[i] : null])) : null;
};
const seriesOf = (s, months, key) => (s?.history ? new Map(months.map((m, i) => [m, s.history[key][i]])) : null);

// 一檔個股逐項比對；舊檔有、新檔完全沒帶的項目不列（維持舊資料）
export function compareStock(old, oldMonths, now, nowMonths) {
  const f = old ? splitFactor(now, old.closeDate) : 1;
  const rows = [];
  const add = (item, a, b, k) => {
    if (!b) return;
    for (const [at, v] of b) {
      const was = a?.get(at) ?? null;
      const kind = kindOf(was, v, k);
      if (kind) rows.push({ item, at, was: was == null ? null : was / k, now: v ?? null, kind });
    }
  };
  add('close', seriesOf(old, oldMonths, 'close'), seriesOf(now, nowMonths, 'close'), f);
  add('eps', seriesOf(old, oldMonths, 'eps'), seriesOf(now, nowMonths, 'eps'), f);
  add('pb', pbOf(old), pbOf(now), 1);
  return rows;
}

const cellKind = (a, b) => {
  if (!b) return null;
  if (!a) return 'add';
  const eq = (x, y) => (x ?? null) === (y ?? null) || (isNum(x) && isNum(y) && Math.abs(x - y) < 0.05);
  return eq(a.g, b.g) && eq(a.gx, b.gx) && !!a.turn === !!b.turn ? 'same' : 'fix';
};
const cellOf = (g, key, col) => g?.rows.find((r) => r.key === key)?.v[g.cols.indexOf(col)] ?? null;

// 業種 EPS：新表沒有的格子留舊值
export function mergeSector(old, now) {
  if (!old || !now) return now || old;
  const cols = old.cols.every((c) => now.cols.includes(c)) ? now.cols : [...old.cols, ...now.cols.filter((c) => !old.cols.includes(c))];
  const keys = [...now.rows, ...old.rows.filter((r) => !now.rows.some((x) => x.key === r.key))];
  return { ...old, ...now, cols, rows: keys.map((r) => ({ ...r, v: cols.map((c) => cellOf(now, r.key, c) ?? cellOf(old, r.key, c)) })) };
}


export function compareJp(prev, file) {
  const old = new Map(prev.stocks.map((s) => [s.code, s]));
  const items = { close: count(), eps: count(), pb: count(), sector: count() };
  const out = { items, added: [], changed: [], kept: [], pe: [] };
  for (const s of file.stocks) {
    const o = old.get(s.code);
    if (!o) out.added.push({ code: s.code, name: s.name });
    let hit = false;
    for (const r of compareStock(o, monthsOf(o, prev), s, file.months)) {
      items[r.item][r.kind]++;
      if (r.kind === 'fix' || r.kind === 'blank') hit = true;
    }
    if (o && hit) out.changed.push({ code: s.code, name: s.name });
    const [a, b] = [o && peStats(o)?.median, peStats(s)?.median];
    if (a && b && Math.abs(b / a - 1) > 0.1) out.pe.push({ code: s.code, name: s.name, was: a, now: b });
  }
  const now = new Set(file.stocks.map((s) => s.code));
  out.kept = prev.stocks.filter((s) => !now.has(s.code)).map((s) => ({ code: s.code, name: s.name }));
  for (const r of file.sectorEps?.rows || []) file.sectorEps.cols.forEach((c, i) => {
    const k = cellKind(cellOf(prev.sectorEps, r.key, c), r.v[i]);
    if (k) items.sector[k]++;
  });
  out.pe.sort((x, y) => Math.abs(y.now / y.was - 1) - Math.abs(x.now / x.was - 1));
  return out;
}

const plain = (s) => JSON.stringify({ ...s, months: undefined });

// 只留下要加入的資料：和 App 裡相同的個股不存；新檔沒帶的項目沿用舊的
export function onlyNew(file, prev) {
  const old = new Map(prev.stocks.map((s) => [s.code, s]));
  const stocks = [];
  for (const s of file.stocks) {
    const o = old.get(s.code);
    const n = { ...s };
    if (o) {
      if (!n.pb && o.pb) n.pb = o.pb;
      if (!n.history && o.history) {
        Object.assign(n, { history: o.history, pe: o.pe });
        const m = monthsOf(o, prev);
        if (JSON.stringify(m) !== JSON.stringify(file.months)) n.months = m;
      }
    }
    if (!o || plain(n) !== plain(o)) stocks.push(n);
  }
  const sectorEps = mergeSector(prev.sectorEps, file.sectorEps);
  return { ...file, fixesVersion: file.version, sectorEps, stocks };
}

// 有沒有東西要存
export const hasNew = (delta, prev) => delta.stocks.length > 0 || JSON.stringify(delta.sectorEps ?? null) !== JSON.stringify(prev.sectorEps ?? null);

// 這檔在同一版本裡被更正過的舊值，連續期間數字相同時合成一列
export function corrections(version, code) {
  const base = version.data.base;
  let o = base?.stocks.find((s) => s.code === code);
  let months = base?.months;
  const out = [];
  for (const f of version.fixes || []) {
    const n = f.data.stocks.find((s) => s.code === code);
    if (!n) continue;
    if (o) {
      let last = null;
      const step = (r) => (r.item === 'pb' ? 3 : 1);
      const at = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5));
      for (const r of compareStock(o, months, n, monthsOf(n, f.data))) {
        if (r.kind !== 'fix' && r.kind !== 'blank') continue;
        if (last && last.item === r.item && last.was === r.was && last.now === r.now && at(r.at) - at(last.to) === step(r)) last.to = r.at;
        else out.push((last = { ...r, from: r.at, to: r.at, fix: f.fix, date: f.created_at }));
      }
    }
    o = n;
    months = monthsOf(n, f.data);
  }
  return out;
}

