import { api, AuthError, OfflineError } from './api.js';
import { ITERATIONS, randomB64, deriveKey, encryptJson, decryptJson, makeVerifier, checkVerifier } from './crypto.js';
import { idbGet, idbSet, idbDel, idbClear } from './idb.js';
import { SECTORS, UNCLASSIFIED, FILTERS, SORTS, buildStock, safeBuild, sectorGrowth, fmt, pct } from './calc.js';
import { esc, miniRange, rangeChart, sparkline } from './charts.js';
import { isJpFile, validateJp, diffJp, mergeVersion, toFix, dText } from './jp.js';
import { jpHome, jpSector, jpFilter, jpMarket, jpStock, jpUpload, jpVersions } from './jpview.js';

const $ = (sel) => document.querySelector(sel);
const view = $('#view');
const S = {
  key: null,
  meta: null,
  blobs: [],
  episodes: [],
  sectors: {},
  quotes: { updated: 0, quotes: {} },
  current: null,
  filters: new Set(),
  sort: 'up26',
  timer: null,
  isOwner: false,
  email: '',
  // 日股：和美股分開，只有擁有者會載入
  market: sessionStorage.getItem('market') === 'jp' ? 'jp' : 'us',
  jp: { ready: false, versions: [], current: null, failed: [], listFailed: false, newer: null, filters: new Set(), sort: 'up', s33: '', s33For: '', pending: null, note: null },
  last: {}, // 兩個市場各自最後停留的板塊／個股頁，切回來時回到原頁
  expired: false, // 登入過期
  newApp: false, // 有新版 App
  failed: [], // 讀不到或解不開的美股檔
  listFailed: false,
  newer: null, // 比目前使用中更新的估值檔
  uploading: false,
  note: null, // 離開設定頁後才完成的上傳結果
};

// ---------- 啟動 ----------
async function init() {
  watchAppUpdate();
  try {
    const me = await api.whoami();
    S.isOwner = me.isOwner;
    S.email = me.email;
    await idbSet('me', me);
    S.meta = await api.getMeta();
    await idbSet('meta', S.meta);
  } catch (e) {
    if (e instanceof AuthError) return showLoginExpired();
    S.meta = await idbGet('meta');
    const me = await idbGet('me');
    S.isOwner = !!me?.isOwner;
    S.email = me?.email || '';
    if (!S.meta) return showMessage('無法連線', '第一次使用需要網路連線。');
  }
  if (!S.isOwner) await clearJpCache();
  if (!S.meta?.salt) return S.isOwner ? showSetup() : showMessage('尚未啟用', '擁有者尚未設定密語與上傳資料。');
  const key = await idbGet('key');
  if (key && (await checkVerifier(key, S.meta.verifier))) {
    S.key = key;
    return afterUnlock();
  }
  showUnlock();
}

// 新版 App 的 service worker 接手時提示更新；第一次安裝不算
function watchAppUpdate() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  const had = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    if (!had) return;
    S.newApp = true;
    renderNotice();
  });
  sw.register('/sw.js')
    .then((reg) => (S.reg = reg))
    .catch(() => {});
}

function setChrome(visible) {
  $('#tabbar').hidden = !visible;
  $('#head').hidden = !visible;
}

function showMessage(title, body, action) {
  setChrome(false);
  view.innerHTML = `<section class="center"><h1>${esc(title)}</h1><p>${esc(body)}</p>${action ? `<button class="btn primary" data-act="${action.act}">${esc(action.label)}</button>` : ''}</section>`;
}

function showLoginExpired() {
  showMessage('登入已過期', '請重新登入 Cloudflare Access。', { act: 'relogin', label: '重新登入' });
}

function showSetup() {
  setChrome(false);
  view.innerHTML = `<section class="center">
    <h1>設定加密密語</h1>
    <p>資料在手機上加密後才上傳，伺服器只存密文。密語至少 12 個字元。<strong>忘記密語將無法解密雲端資料</strong>，請保留原始 JSON 檔。</p>
    <form id="setupForm" class="stack">
      <input type="password" name="p1" autocomplete="new-password" placeholder="密語" minlength="12" required>
      <input type="password" name="p2" autocomplete="new-password" placeholder="再輸入一次" minlength="12" required>
      <button class="btn primary" type="submit">建立</button>
      <p class="hint" id="formMsg" role="status"></p>
    </form></section>`;
}

function showUnlock() {
  setChrome(false);
  view.innerHTML = `<section class="center">
    <h1>解鎖</h1>
    <p>輸入密語。這台裝置會記住金鑰（不可匯出），之後不用再輸入。</p>${S.isOwner ? '' : '<p class="hint">密語請向 App 擁有者索取。</p>'}
    <form id="unlockForm" class="stack">
      <input type="password" name="p" autocomplete="current-password" placeholder="密語" required>
      <button class="btn primary" type="submit">解鎖</button>
      <p class="hint" id="formMsg" role="status"></p>
    </form></section>`;
}

async function onSetup(form) {
  const p1 = form.p1.value;
  const p2 = form.p2.value;
  const msg = $('#formMsg');
  if (p1.length < 12) return (msg.textContent = '密語至少 12 個字元');
  if (p1 !== p2) return (msg.textContent = '兩次輸入不同');
  msg.textContent = '產生金鑰中…';
  const salt = randomB64(16);
  const key = await deriveKey(p1, salt, ITERATIONS);
  const verifier = await makeVerifier(key);
  try {
    await api.setMeta({ salt, iterations: ITERATIONS, verifier });
  } catch (e) {
    return (msg.textContent = `失敗：${e.message}`);
  }
  S.meta = { salt, iterations: ITERATIONS, verifier };
  await idbSet('meta', S.meta);
  await idbSet('key', key);
  S.key = key;
  location.hash = '#/settings';
  afterUnlock();
}

async function onUnlock(form) {
  const msg = $('#formMsg');
  msg.textContent = '驗證中…';
  const key = await deriveKey(form.p.value, S.meta.salt, S.meta.iterations);
  if (!(await checkVerifier(key, S.meta.verifier))) return (msg.textContent = '密語錯誤');
  await idbSet('key', key);
  S.key = key;
  afterUnlock();
}

async function afterUnlock() {
  if (!S.isOwner) setMarket('us');
  setChrome(true);
  view.innerHTML = '<p class="center hint">解密資料中…</p>';
  await loadData();
  if (S.expired && !S.current) return showLoginExpired();
  await refreshQuotes();
  clearInterval(S.timer);
  S.timer = setInterval(() => document.visibilityState === 'visible' && refreshQuotes().then(renderQuotes), 60_000);
  render();
  if (S.isOwner) {
    await loadJp();
    if (isJpView()) render();
    else if (location.hash === '#/settings') updateSettings();
    else renderChrome();
  }
}

const isJpView = () => S.isOwner && (location.hash === '#/jp' || location.hash.startsWith('#/jp/'));

// 報價更新：設定頁只換資料區塊，日股頁沒有即時報價所以不重畫，其他頁重畫但不動捲動位置
let quoteStamp = '';
function renderQuotes() {
  const stamp = `${S.quotes.updated}|${S.quotes.lastRun}`;
  const changed = stamp !== quoteStamp;
  quoteStamp = stamp;
  renderChrome();
  if (!changed || isJpView()) return;
  if (location.hash === '#/settings') return updateSettings();
  renderKeep();
}

function renderKeep() {
  const y = window.scrollY;
  const open = [...view.querySelectorAll('details')].map((d) => d.open);
  const left = [...view.querySelectorAll('.chips, .scroll')].map((c) => c.scrollLeft);
  render(y);
  view.querySelectorAll('details').forEach((d, k) => (d.open = !!open[k]));
  view.querySelectorAll('.chips, .scroll').forEach((c, k) => (c.scrollLeft = left[k] || 0));
}

// ---------- 資料 ----------
async function loadData() {
  let list;
  let listFailed = false;
  try {
    list = (await api.listBlobs()).items;
    await idbSet('bloblist', list);
  } catch (e) {
    if (e instanceof AuthError) S.expired = true;
    list = (await idbGet('bloblist')) || [];
    listFailed = !list.length;
  }
  S.blobs = list;
  S.listFailed = listFailed;
  S.failed = [];
  const eps = [];
  let sectorsBlob = null;
  for (const b of list) {
    let enc = await idbGet(`blob:${b.id}`);
    if (!enc) {
      try {
        const r = await api.getBlob(b.id);
        enc = { iv: r.iv, ct: r.ct };
        await idbSet(`blob:${b.id}`, enc);
      } catch (e) {
        if (e instanceof AuthError) S.expired = true;
        S.failed.push(b);
        continue;
      }
    }
    let data;
    try {
      data = await decryptJson(S.key, enc);
    } catch {
      S.failed.push(b);
      continue;
    }
    if (b.kind === 'episode') eps.push({ ...b, data });
    else if (b.kind === 'sectors' && !sectorsBlob) sectorsBlob = data;
  }
  S.episodes = eps.sort((a, b) => b.created_at - a.created_at);
  S.sectors = sectorsBlob?.sectors || sectorsBlob || {};
  const saved = await idbGet('current');
  S.current = S.episodes.find((e) => e.id === saved) || S.episodes[0] || null;
  S.newer = await newerThan('seen', S.episodes[0]?.id, S.current?.id, S.episodes[0]);
}

// 使用中的不是最新一份，而且還沒看過最新這份時，提示可以切換
async function newerThan(key, newest, current, item) {
  if (!newest || newest === current) return null;
  return (await idbGet(key)) === newest ? null : item;
}

// 日股讀取失敗時不影響美股：有快取用快取，沒有就略過
async function loadJp() {
  let list;
  let listFailed = false;
  try {
    list = (await api.listJp()).items;
    await idbSet('jpbloblist', list);
  } catch (e) {
    if (e instanceof AuthError) S.expired = true;
    list = (await idbGet('jpbloblist')) || [];
    listFailed = !list.length;
  }
  const files = [];
  const failed = [];
  for (const b of list) {
    try {
      let enc = await idbGet(`jpblob:${b.id}`);
      if (!enc) {
        const r = await api.getJp(b.id);
        enc = { iv: r.iv, ct: r.ct };
        await idbSet(`jpblob:${b.id}`, enc);
      }
      files.push({ ...b, data: await decryptJson(S.key, enc) });
    } catch (e) {
      if (e instanceof AuthError) S.expired = true;
      failed.push(b);
    }
  }
  const versions = files
    .filter((f) => f.fix === 0)
    .map((f) => {
      const fixes = files.filter((x) => x.version === f.version && x.fix > 0).sort((a, b) => a.fix - b.fix);
      return { ...f, fixes, data: mergeVersion(f.data, fixes.map((x) => x.data)) };
    })
    .sort((a, b) => b.version.localeCompare(a.version));
  // 完整檔讀不到時，它的修正檔也不能用
  for (const f of files) if (f.fix > 0 && !versions.some((v) => v.version === f.version)) failed.push(f);
  const saved = await idbGet('jpcurrent');
  S.jp.versions = versions;
  S.jp.current = versions.find((v) => v.version === saved) || versions[0] || null;
  S.jp.failed = failed;
  S.jp.listFailed = listFailed;
  S.jp.newer = await newerThan('jpseen', versions[0]?.version, S.jp.current?.version, versions[0]);
  S.jp.ready = true;
}

async function clearJpCache() {
  const list = await idbGet('jpbloblist');
  if (!list) return;
  for (const b of list) await idbDel(`jpblob:${b.id}`);
  await idbDel('jpbloblist');
  await idbDel('jpcurrent');
  await idbDel('jpseen');
}

async function refreshQuotes() {
  try {
    S.quotes = await api.quotes();
    S.expired = false;
    await idbSet('quotes', S.quotes);
  } catch (e) {
    if (e instanceof AuthError) S.expired = true;
    S.quotes = (await idbGet('quotes')) || S.quotes;
  }
}

function models(ep = S.current) {
  if (!ep) return [];
  return (ep.data.stocks || []).map((s) => safeBuild(s, S.sectors, S.quotes.quotes?.[s?.ticker_base || s?.ticker]));
}

// ---------- 畫面 ----------
const FIRST = { us: /^#\/($|s\/|t\/)/, jp: /^#\/jp($|\/s\/|\/t\/)/ }; // 第一個底部功能底下的頁面
const HOME = { us: '#/', jp: '#/jp' };

function render(y = 0) {
  if (!S.key) return;
  const h = location.hash || '#/';
  if (!S.isOwner && h.startsWith('#/jp')) return location.replace('#/'); // 朋友帳號沒有日股頁
  if (h !== '#/settings' && h !== '#/jp/upload') setMarket(isJpView() ? 'jp' : 'us');
  if (FIRST[S.market].test(h)) S.last[S.market] = h;
  renderChrome();
  try {
    renderPage(h);
  } catch (e) {
    console.error(e);
    view.innerHTML = '<section class="center"><h1>這一頁打不開</h1><p>資料格式有誤，或網址不正確。其他頁面和設定仍可使用。</p><a class="btn primary" href="#/settings">前往設定</a></section>';
  }
  window.scrollTo(0, y);
}

function setMarket(m) {
  S.market = m;
  sessionStorage.setItem('market', m);
}

function renderPage(h) {
  if (isJpView()) return renderJp(h);
  if (h === '#/settings') return renderSettings();
  if (!S.current) return (view.innerHTML = noData('尚無資料', S.isOwner ? '到「設定」上傳估值 JSON 檔。' : '擁有者尚未上傳資料。', S.listFailed || S.failed.some((b) => b.kind === 'episode')));
  if (h.startsWith('#/s/')) return renderSector(decodeURIComponent(h.slice(4)));
  if (h.startsWith('#/t/')) return renderStock(decodeURIComponent(h.slice(4)));
  if (h === '#/filter') return renderFilter();
  if (h === '#/market') return renderMarket();
  renderHome();
}

// 沒有資料和讀取失敗要分開：讀取失敗時資料還在雲端，不能叫人重新上傳
function noData(title, text, failed) {
  if (failed) return '<section class="center"><h1>讀取失敗</h1><p>雲端資料沒有被刪除，不用重新上傳。</p><button class="btn primary" data-act="reload">重試</button></section>';
  return `<section class="center"><h1>${title}</h1><p>${text}</p>${S.isOwner ? '<a class="btn primary" href="#/settings">前往設定</a>' : ''}</section>`;
}

// ---------- 頂端與底部 ----------
function renderChrome() {
  const h = location.hash || '#/';
  renderTabbar(h);
  renderTopbar(h);
  renderSwitch(h);
  renderNotice();
}

// 切換後停在同一個功能；板塊與個股頁則回到另一個市場最後停留的頁面
function switchHash(h, to) {
  if (h === '#/settings') return h;
  if (/^#\/(jp\/)?filter$/.test(h)) return to === 'jp' ? '#/jp/filter' : '#/filter';
  if (/^#\/(jp\/)?market$/.test(h)) return to === 'jp' ? '#/jp/market' : '#/market';
  return S.last[to] || HOME[to];
}

// 美股／日股切換鈕，只有擁有者看得到
function renderSwitch(h) {
  const el = $('#market');
  el.hidden = !S.isOwner || h === '#/jp/upload';
  el.innerHTML = [['us', '美股'], ['jp', '日股']]
    .map(([m, name]) => `<a href="${esc(S.market === m ? h : switchHash(h, m))}" data-market="${m}" ${S.market === m ? 'class="on" aria-current="page"' : ''}>${name}</a>`)
    .join('');
}

function renderTabbar(h) {
  const jp = S.market === 'jp';
  const [home, filter, market, settings] = document.querySelectorAll('#tabbar a');
  home.setAttribute('href', jp ? '#/jp' : '#/');
  home.lastChild.textContent = jp ? '業種' : '板塊';
  filter.setAttribute('href', jp ? '#/jp/filter' : '#/filter');
  market.setAttribute('href', jp ? '#/jp/market' : '#/market');
  const on = h === '#/settings' || h === '#/jp/upload' ? settings : FIRST[S.market].test(h) ? home : [filter, market].find((a) => a.getAttribute('href') === h);
  for (const a of [home, filter, market, settings]) a.classList.toggle('on', a === on);
}

// 提示列：登入過期、新版 App、讀取失敗、較新的資料、背景上傳結果
function renderNotice() {
  const J = S.jp;
  const upload = location.hash === '#/jp/upload';
  const jp = S.market === 'jp';
  const list = [];
  const btn = (act, label, plain) => `<button class="btn sm ${plain ? '' : 'primary'}" data-act="${act}">${label}</button>`;
  if (S.expired) list.push(['登入已過期，報價與資料停止更新。', btn('relogin', '重新登入')]);
  if (S.newApp) list.push(['App 有新版。', btn('updateapp', '更新')]);
  const failed = jp ? J.failed.length : S.failed.length;
  if (failed && (jp ? J.current : S.current) && !S.expired) list.push([`有 ${failed} 個雲端檔案讀取失敗，資料沒有被刪除。`, btn('reload', '重試')]);
  if (!jp && S.newer) list.push([`有較新的估值檔「${esc(S.newer.label)}」。`, btn('usenewer', '切換') + btn('skipnewer', '不用', true)]);
  if (jp && J.newer && !upload) list.push([`有較新的日股版本 ${esc(J.newer.version)}。`, btn('usenewer', '切換') + btn('skipnewer', '不用', true)]);
  if (S.note) list.push([esc(S.note), btn('closenote', '知道了', true)]);
  if (J.note && !upload) list.push([esc(J.note.text), `<a class="btn sm primary" href="${J.note.href}" data-act="opennote">${J.note.label}</a>${btn('closejpnote', '不用', true)}`]);
  const el = $('#notice');
  el.hidden = !list.length;
  el.innerHTML = list.map(([t, b]) => `<div><span>${t}</span>${b}</div>`).join('');
}

function renderJp(h) {
  const J = S.jp;
  if (h === '#/jp/upload') {
    if (!J.pending) return location.replace('#/settings');
    J.note = null;
    renderNotice();
    view.innerHTML = jpUpload(J.pending);
    return;
  }
  if (!J.ready) return (view.innerHTML = '<p class="center hint">讀取日股資料中…</p>');
  if (!J.current) {
    view.innerHTML = noData('尚無日股資料', '到「設定」上傳日股 JSON 檔。', J.listFailed || J.failed.length > 0);
    return;
  }
  const ver = J.current;
  if (h.startsWith('#/jp/s/')) return (view.innerHTML = jpSector(ver, decodeURIComponent(h.slice(7)), J.sort, J.s33For === h ? J.s33 : ''));
  if (h.startsWith('#/jp/t/')) return (view.innerHTML = jpStock(ver, decodeURIComponent(h.slice(7)), J.versions));
  if (h === '#/jp/filter') return (view.innerHTML = jpFilter(ver, J.filters, J.sort));
  if (h === '#/jp/market') return (view.innerHTML = jpMarket(ver));
  const now = new Set(ver.data.stocks.map((s) => s.code));
  const others = new Map();
  for (const v of J.versions) for (const s of v.data.stocks) if (!now.has(s.code) && !others.has(s.code)) others.set(s.code, s);
  view.innerHTML = jpHome(ver, [...others.values()]);
}

// 不是今天的報價要帶日期
function quoteTime(ms) {
  const d = new Date(ms);
  const t = d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
}

function renderTopbar(h) {
  if (h === '#/jp/upload') {
    $('#topbar').innerHTML = '<span class="snap">設定</span><span class="qtime">上傳日股檔</span>';
    return;
  }
  if (S.market === 'jp') {
    const v = S.jp.current;
    const dates = (v?.data.stocks || []).map((s) => s.closeDate).filter(Boolean).sort();
    const old = v && v !== S.jp.versions[0] ? '・舊版本' : '';
    $('#topbar').innerHTML = `<span class="snap">${v ? `日股 ${esc(v.version)}${v.fixes.length ? ` 修正 ${v.fixes[v.fixes.length - 1].fix}` : ''}${old}` : '日股'}</span><span class="qtime">${dates.length ? `收盤價 ${esc(dText(dates[dates.length - 1]))}` : ''}</span>`;
    return;
  }
  const q = S.quotes;
  const t = q.updated ? quoteTime(q.updated) : '—';
  const count = Object.keys(q.quotes || {}).length;
  $('#topbar').innerHTML = `<span class="snap">${esc(S.current?.label || '無資料')}</span><span class="qtime">報價 ${esc(t)} · ${count}支</span>`;
}

function changeBadge(m) {
  if (!m.quote || m.quote.dp == null) return m.priceSource === 'file' ? '<span class="tag">檔案市價</span>' : '';
  const dp = m.quote.dp;
  const cls = dp > 0 ? 'up' : dp < 0 ? 'down' : 'flat';
  const icon = dp > 0 ? '▲' : dp < 0 ? '▼' : '■';
  return `<span class="chg ${cls}">${icon} ${Math.abs(dp).toFixed(2)}%</span>`;
}

function stockRow(m) {
  const sup = m.supStatus ? `<span class="sup sup-${m.supStatus.kind}">${esc(m.supStatus.text)}</span>` : '';
  const warn = m.issues.length || m.flags.length ? '<span class="warn" title="數據有疑點">⚠</span>' : '';
  return `<a class="row" href="#/t/${encodeURIComponent(m.ticker)}">
    <div class="r1"><span class="tk">${esc(m.ticker)}</span>${warn}<span class="fy">${esc(m.fyLabel)}</span><span class="px">${esc(fmt(m.price))}</span>${changeBadge(m)}</div>
    <div class="r2">${miniRange(m)}<span class="up">26中位 ${esc(pct(m.up26))}</span><span class="up">27中位 ${esc(pct(m.up27))}</span></div>
    ${sup ? `<div class="r3">${sup}</div>` : ''}
  </a>`;
}

function median(arr) {
  const v = arr.filter((x) => x != null && isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = Math.floor(v.length / 2);
  return v.length % 2 ? v[i] : (v[i - 1] + v[i]) / 2;
}

const gv = (c) => (c == null || String(c).includes('?') ? '—（看不清）' : `${c}%`);

function renderHome() {
  const ms = models();
  let growth = {};
  try {
    growth = sectorGrowth(S.current.data.episode312);
  } catch {
    // 增速表格式有誤時只少這一行，不影響板塊與個股
  }
  const groups = [...SECTORS.map((s) => s.name), UNCLASSIFIED];
  let html = '<h2 class="sec-title">標普 11 大板塊</h2><div class="cards">';
  for (const name of groups) {
    const list = ms.filter((m) => m.sector === name);
    if (!list.length && name === UNCLASSIFIED) continue;
    const etf = SECTORS.find((s) => s.name === name)?.etf;
    const g = etf ? growth[etf] : null;
    const below = list.filter((m) => m.price != null && m.v26?.low != null && m.price < m.v26.low).length;
    const inSup = list.filter((m) => m.supStatus?.kind === 'in').length;
    html += `<a class="card" href="#/s/${encodeURIComponent(name)}">
      <div class="c-head"><span class="c-name">${esc(name)}</span><span class="c-etf">${esc(etf || '')}</span><span class="c-n">${list.length}支</span></div>
      <div class="c-stats">
        <div><b>${esc(pct(median(list.map((m) => m.up26))))}</b><small>距26中位（中位數）</small></div>
        <div><b>${below}</b><small>低於26下限</small></div>
        <div><b>${inSup}</b><small>位於支撐區</small></div>
      </div>
      ${g ? `<div class="c-growth">板塊EPS增速 26全年 ${esc(gv(g[5]))} · 27全年 ${esc(gv(g[6]))}</div>` : ''}
    </a>`;
  }
  view.innerHTML = html + '</div>';
}

function sortBar() {
  return `<div class="chips" role="group" aria-label="排序">${SORTS.map((s) => `<button class="chip ${S.sort === s.id ? 'on' : ''}" data-sort="${s.id}">${esc(s.label)}</button>`).join('')}</div>`;
}

function sorted(list) {
  const s = SORTS.find((x) => x.id === S.sort) || SORTS[0];
  return [...list].sort(s.fn);
}

function renderSector(name) {
  const list = sorted(models().filter((m) => m.sector === name));
  view.innerHTML = `<a class="back" href="#/">‹ 板塊</a><h2 class="sec-title">${esc(name)} <small>${list.length}支</small></h2>${sortBar()}<div class="list">${list.map(stockRow).join('') || '<p class="hint">此板塊無個股</p>'}</div>`;
}

function renderFilter() {
  const ms = models();
  const active = FILTERS.filter((f) => S.filters.has(f.id));
  const list = sorted(ms.filter((m) => active.every((f) => f.test(m))));
  view.innerHTML = `<h2 class="sec-title">篩選 <small>${list.length}/${ms.length}支</small></h2>
    <div class="chips wrap" role="group" aria-label="條件">${FILTERS.map((f) => `<button class="chip ${S.filters.has(f.id) ? 'on' : ''}" data-filter="${f.id}">${esc(f.label)}</button>`).join('')}</div>
    ${sortBar()}<div class="list">${list.map(stockRow).join('')}</div>`;
}

function renderStock(ticker) {
  const m = models().find((x) => x.ticker === ticker);
  if (!m) {
    view.innerHTML = `<a class="back" href="#/">‹ 返回</a><p class="hint">找不到 ${esc(ticker)}</p>`;
    return;
  }
  const r = (v) => (v ? `${esc(fmt(v.low))} – ${esc(fmt(v.high))} / 中位 ${esc(fmt(v.median))}${v.derived.length ? ' <span class="tag">含推算</span>' : ''}` : '—');
  const zones = m.support.zones
    .map((z, i) => {
      const d = m.price ? m.price / z.hi - 1 : null;
      return `<tr><td>第${i + 1}道</td><td>${z.lo}–${z.hi}</td><td>${esc(z.label)}</td><td>${esc(pct(d))}</td></tr>`;
    })
    .join('');
  const hist = S.episodes
    .filter((e) => e.id !== S.current.id)
    .map((e) => ({ e, s: (e.data.stocks || []).find((x) => x?.ticker === m.ticker) }))
    .filter((x) => x.s)
    .map(({ e, s }) => {
      const hm = safeBuild(s, S.sectors, null);
      return `<tr><td>${esc(e.label)}</td><td>${esc(fmt(hm.eps26))}</td><td>${esc(fmt(hm.eps27))}</td><td>${esc(fmt(hm.v26?.median))}</td><td>${esc(fmt(hm.v27?.median))}</td></tr>`;
    })
    .join('');
  const src = m.priceSource === 'live' ? `即時（${new Date(m.quote.t * 1000).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）` : m.priceSource === 'file' ? '檔案市價（無即時報價）' : '無市價';
  view.innerHTML = `<a class="back" href="#/s/${encodeURIComponent(m.sector)}">‹ ${esc(m.sector)}</a>
    <div class="d-head"><h2>${esc(m.ticker)}</h2><span class="fy">${esc(m.fyLabel)}</span><span class="tag">${esc(m.episode)}期</span></div>
    <div class="d-price"><span class="big">${esc(fmt(m.price))}</span>${changeBadge(m)}<div class="hint">${esc(src)}${m.filePrice ? ` · 檔案市價 ${esc(fmt(m.filePrice))}` : ''}</div></div>
    ${m.flags.length || m.issues.length ? `<div class="alert"><b>⚠ 數據疑點</b><ul>${[...m.flags, ...m.issues].map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    <section class="panel"><h3>價值區間與支撐</h3>${rangeChart(m)}
      <div class="legend"><span><i class="sw sw26"></i>26年</span><span><i class="sw sw27"></i>27年</span><span><i class="sw swzs"></i>強支撐</span><span><i class="sw swzm"></i>中／小支撐</span><span><i class="sw swpx"></i>市價</span></div>
      <table class="kv"><tbody>
        <tr><th>PE 區間/中位</th><td>${m.pe ? `${m.pe.low} – ${m.pe.high} / ${m.pe.median}` : '—'}</td></tr>
        <tr><th>26年價值</th><td>${r(m.v26)}</td></tr>
        <tr><th>27年價值</th><td>${r(m.v27)}</td></tr>
        <tr><th>距26中位</th><td>${esc(pct(m.up26))}</td></tr>
        <tr><th>距27中位</th><td>${esc(pct(m.up27))}</td></tr>
        <tr><th>26價位置</th><td>${m.pos26 != null ? `${(m.pos26 * 100).toFixed(0)}%（0%=下限，100%=上限）` : '—'}</td></tr>
      </tbody></table></section>
    <section class="panel"><h3>支撐</h3>${zones ? `<table class="grid-t"><thead><tr><th>層</th><th>區間</th><th>強度</th><th>市價距上緣</th></tr></thead><tbody>${zones}</tbody></table>` : '<p class="hint">無</p>'}
      ${m.supStatus ? `<p class="sup sup-${m.supStatus.kind}">${esc(m.supStatus.text)}</p>` : ''}</section>
    <section class="panel"><h3>26年 EPS 修正</h3>${sparkline(m.trend.vals)}
      <p>${esc(m.trend.vals.join(' → ') || '—')}</p>
      <p class="hint">${m.trend.dir > 0 ? `最新上修，連續 ${m.trend.streak} 次` : m.trend.dir < 0 ? `最新下修，連續 ${m.trend.streak} 次` : '最新持平'}${m.trend.change != null ? ` · 首次至最新 ${esc(pct(m.trend.change))}` : ''}</p>
      <table class="kv"><tbody><tr><th>27年 EPS（最新）</th><td>${esc(fmt(m.eps27))}</td></tr>
      <tr><th>27/26 EPS 成長</th><td>${m.eps26 && m.eps27 ? esc(pct(m.eps27 / m.eps26 - 1)) : '—'}</td></tr></tbody></table></section>
    ${hist ? `<section class="panel"><h3>歷次快照</h3><table class="grid-t"><thead><tr><th>快照</th><th>26EPS</th><th>27EPS</th><th>26中位</th><th>27中位</th></tr></thead><tbody>${hist}</tbody></table></section>` : ''}
    <details class="panel"><summary>原始資料列</summary><p class="raw">${esc(m.raw.raw || '')}</p></details>`;
}

function renderMarket() {
  view.innerHTML = marketHtml(S.current.data.episode312 || {});
}

function marketHtml(ep) {
  const spx = ep.spx_forward || [];
  const qIdx = S.quotes.quotes?.['^GSPC'];
  const qSpy = S.quotes.quotes?.SPY;
  let live = '';
  if (qIdx?.c) live = `<div class="d-price"><span class="big">${esc(fmt(qIdx.c))}</span><span class="chg ${qIdx.dp >= 0 ? 'up' : 'down'}">${qIdx.dp >= 0 ? '▲' : '▼'} ${Math.abs(qIdx.dp).toFixed(2)}%</span><div class="hint">SPX 即時</div></div>`;
  else if (qSpy?.c) live = `<div class="d-price"><span class="big">${esc(fmt(qSpy.c))}</span><span class="chg ${qSpy.dp >= 0 ? 'up' : 'down'}">${qSpy.dp >= 0 ? '▲' : '▼'} ${Math.abs(qSpy.dp).toFixed(2)}%</span><div class="hint">SPY（ETF）即時；尚未取得 SPX 指數報價，SPY 不等於 SPX 點位</div></div>`;
  const spxPrice = qIdx?.c || spx[0]?.market || null;
  const rows = spx
    .map((y) => `<tr><td>${y.year}</td><td>${y.pe_range?.join('–')} / ${y.pe_median}</td><td>${esc(fmt(y.eps))}</td><td>${esc(fmt(y.value_range?.[0], 0))}–${esc(fmt(y.value_range?.[1], 0))}</td><td>${esc(fmt(y.median_level, 0))}</td><td>${spxPrice ? esc(pct(y.median_level / spxPrice - 1)) : '—'}</td></tr>`)
    .join('');
  const sup = spx.find((y) => y.support)?.support || '';
  const fakeModel = spx[0]
    ? {
        price: spxPrice,
        v26: { low: spx[0].value_range[0], high: spx[0].value_range[1], median: spx[0].median_level, derived: [] },
        v27: spx[1] ? { low: spx[1].value_range[0], high: spx[1].value_range[1], median: spx[1].median_level, derived: [] } : null,
        support: { zones: (sup.match(/[\d.]+-[\d.]+[^,]*/g) || []).map((t) => { const [a, b] = t.match(/[\d.]+/g).map(Number); return { lo: a, hi: b, label: (t.match(/超強|強|中|小/) || [''])[0] }; }) },
      }
    : null;
  const growth = (ep.sector_eps_growth_raw_rows || [])
    .map((r) => `<tr>${r.map((c, i) => `<td class="${i ? 'num' : ''} ${i && parseFloat(c) < 0 ? 'neg' : ''}">${esc(c)}</td>`).join('')}</tr>`)
    .join('');
  return `<h2 class="sec-title">標普500（SPX）</h2>${live}
    <section class="panel"><h3>前瞻價值交易範圍${qIdx?.c ? '' : '（市價取 312 期檔案值）'}</h3>
      ${fakeModel ? rangeChart(fakeModel, ['2026', '2027']) : ''}
      <div class="legend"><span><i class="sw sw26"></i>2026</span><span><i class="sw sw27"></i>2027</span><span><i class="sw swzs"></i>強支撐</span><span><i class="sw swzm"></i>中支撐</span><span><i class="sw swpx"></i>市價</span></div>
      <div class="scroll"><table class="grid-t"><thead><tr><th>年</th><th>PE區間/中位</th><th>EPS</th><th>價值區間</th><th>中位</th><th>距中位</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="hint">支撐：${esc(sup)}</p></section>
    <section class="panel"><h3>板塊 EPS 增速 %（312期）</h3><div class="scroll"><table class="grid-t"><thead><tr><th>板塊</th><th>26Q3</th><th>26Q4</th><th>27Q1</th><th>27Q2</th><th>26全年</th><th>27全年</th></tr></thead><tbody>${growth}</tbody></table></div></section>`;
}

const ownerOnly = (html) => (S.isOwner ? html : '');

// 設定頁分成幾塊：報價或資料更新時只換這幾塊，上傳表單（已選的檔案與標籤）不動
const PANELS = {
  us: () => {
    const eps = S.blobs.filter((b) => b.kind === 'episode');
    return `<section class="panel"><h3>美股估值快照</h3><ul class="blobs">${eps.map(blobItem).join('') || '<li class="hint">無</li>'}</ul></section>`;
  },
  sectors: () => {
    const secs = S.blobs.filter((b) => b.kind === 'sectors');
    const unmapped = models().filter((m) => m.sector === UNCLASSIFIED).map((m) => m.ticker);
    return `<section class="panel"><h3>美股板塊對照</h3><ul class="blobs">${secs.slice(0, 1).map(blobItem).join('') || '<li class="hint">未上傳，全部歸「未分類」</li>'}</ul>
      ${unmapped.length ? `<p class="hint">未分類 ${unmapped.length} 支：${esc(unmapped.join('、'))}</p>` : ''}</section>`;
  },
  jp: () => ownerOnly(jpVersions(S.jp.versions, S.jp.current, S.jp.failed)),
  quotes: () => {
    const missing = Object.keys(S.quotes.missing || {});
    return `<section class="panel"><h3>即時報價</h3>
      <p>來源：${esc(S.quotes.source || '—')}；最近更新：${S.quotes.updated ? esc(new Date(S.quotes.updated).toLocaleString('zh-TW')) : '尚無'}；已取得 ${Object.keys(S.quotes.quotes || {}).length} / ${S.quotes.total ?? '—'} 支</p>
      <p class="hint">排程最近執行：${S.quotes.lastRun ? esc(new Date(S.quotes.lastRun).toLocaleString('zh-TW')) : '尚未執行'}${S.quotes.lastRun ? `；失敗請求 ${S.quotes.lastErrors ?? 0} 次` : ''}</p>
      ${missing.length ? `<p class="hint">無報價 ${missing.length} 支：${esc(missing.slice(0, 30).map((k) => `${k}(${S.quotes.missing[k]})`).join('、'))}</p>` : ''}
      ${ownerOnly('<button class="btn" data-act="synctickers">重新同步代碼清單</button>')}
      <p class="hint">代碼清單以明文存放，報價排程需要讀取；估值數字全部加密。</p></section>`;
  },
};

function blobItem(b) {
  const bad = S.failed.some((x) => x.id === b.id) ? ' · 讀取失敗' : '';
  return `<li><span>${esc(b.label)}<small>${new Date(b.created_at).toLocaleDateString('zh-TW')} · ${(b.size / 1024).toFixed(0)}KB${bad}</small></span>
    ${b.kind === 'episode' && !bad ? `<button class="btn sm ${S.current?.id === b.id ? 'on' : ''}" data-use="${b.id}">${S.current?.id === b.id ? '使用中' : '使用'}</button>` : ''}
    ${S.isOwner ? `<button class="btn sm danger" data-del="${b.id}">刪除</button>` : ''}</li>`;
}

function updateSettings() {
  for (const [id, html] of Object.entries(PANELS)) {
    const el = $(`#p-${id}`);
    if (el) el.innerHTML = html();
  }
  setUploading(S.uploading);
  renderChrome();
}

function setUploading(on) {
  S.uploading = on;
  const btn = $('#uploadForm button');
  if (btn) btn.disabled = on;
}

function renderSettings() {
  const panel = (id) => `<div id="p-${id}">${PANELS[id]()}</div>`;
  view.innerHTML = `<h2 class="sec-title">設定</h2>
    <p class="hint">登入帳號：${esc(S.email)}（${S.isOwner ? '擁有者' : '唯讀'}）</p>
    ${ownerOnly(`<section class="panel"><h3>上傳資料（手機端加密後上傳）</h3>
      <form id="uploadForm" class="stack">
        <input type="file" name="file" accept=".json,application/json" required>
        <input type="text" name="label" maxlength="60" placeholder="標籤，例如 2026Q3 307-312期">
        <button class="btn primary" type="submit" ${S.uploading ? 'disabled' : ''}>加密並上傳</button>
        <p class="hint" id="upMsg" role="status"></p>
      </form>
      <p class="hint">美股估值檔：含 stocks 陣列的 JSON。美股板塊對照檔：{"sectors": {"RTX": "工業", …}}。日股檔：選檔後先看差異，確認才上傳，標籤欄不用填。</p></section>`)}
    ${panel('us')}${panel('sectors')}${panel('jp')}${panel('quotes')}
    <section class="panel"><h3>安全</h3>
      <button class="btn" data-act="lock">鎖定此裝置（清除本機金鑰與快取）</button>
      ${ownerOnly('<button class="btn danger" data-act="reset">刪除雲端全部資料並重設密語</button>')}</section>`;
}

// 上傳訊息：還在設定頁就寫在表單下方，已離開就放到頂端提示列
function say(text) {
  const el = $('#upMsg');
  if (el) el.textContent = text;
  else if (!/中…$/.test(text)) {
    S.note = text;
    renderNotice();
  }
}

// 估值檔上傳前逐檔試算與試畫，任何一檔出錯就不上傳
function checkEpisode(obj) {
  if (!obj.stocks.length) return ['檔案裡沒有任何個股'];
  const errors = [];
  obj.stocks.forEach((s, i) => {
    const name = typeof s?.ticker === 'string' && s.ticker ? s.ticker : `第 ${i + 1} 筆`;
    if (name !== s?.ticker) return errors.push(`${name}缺少 ticker`);
    if (s.ticker_base != null && typeof s.ticker_base !== 'string') return errors.push(`${name} 的 ticker_base 不是文字`);
    try {
      const m = buildStock(s, {}, null);
      stockRow(m);
      rangeChart(m);
      sparkline(m.trend.vals);
    } catch (e) {
      errors.push(`${name} 資料格式錯誤（${e.message}）`);
    }
  });
  try {
    sectorGrowth(obj.episode312);
    marketHtml(obj.episode312 || {});
  } catch (e) {
    errors.push(`大盤資料格式錯誤（${e.message}）`);
  }
  return errors;
}

async function onUpload(form) {
  const file = form.file.files[0];
  if (!file || S.uploading) return;
  setUploading(true);
  try {
    await uploadFile(file, form.label.value.trim(), form);
  } catch (e) {
    say(e instanceof AuthError ? '登入已過期，請重新登入後再上傳' : `失敗：${e.message}`);
  } finally {
    setUploading(false);
  }
}

async function uploadFile(file, typed, form) {
  let obj;
  try {
    obj = JSON.parse(await file.text());
  } catch {
    return say('不是有效的 JSON');
  }
  if (!obj || typeof obj !== 'object') return say('無法辨識檔案格式');
  if (isJpFile(obj)) return startJpUpload(obj);
  let kind;
  let payload;
  if (Array.isArray(obj.stocks)) {
    const errors = checkEpisode(obj);
    if (errors.length) return say(`沒有上傳，有 ${errors.length} 個錯誤：${errors.slice(0, 5).join('；')}${errors.length > 5 ? '；…' : ''}`);
    kind = 'episode';
    payload = obj;
  } else {
    const map = obj.sectors && typeof obj.sectors === 'object' ? obj.sectors : obj;
    const valid = new Set([...SECTORS.map((s) => s.name)]);
    const entries = Object.entries(map);
    const wrong = entries.filter(([, v]) => !valid.has(v));
    if (!entries.length) return say('無法辨識檔案格式');
    if (wrong.length) return say(`板塊名稱不符：${wrong.slice(0, 5).map(([k, v]) => `${k}=${v}`).join('、')}`);
    kind = 'sectors';
    payload = { sectors: map };
  }
  const label = typed || (kind === 'sectors' ? `板塊對照 ${new Date().toLocaleDateString('zh-TW')}` : file.name.replace(/\.json$/i, '')).slice(0, 60);
  say('加密中…');
  const enc = await encryptJson(S.key, payload);
  const { id } = await api.addBlob({ kind, label, ...enc });
  // 到這裡資料已存進雲端，後面的步驟失敗不能說成上傳失敗
  await idbSet(`blob:${id}`, enc);
  if (kind === 'episode') await idbSet('current', id);
  await loadData();
  if (form.isConnected) form.reset();
  refreshView();
  const bad = await trySync();
  say(bad ? `「${label}」已上傳，不用重傳。${bad}` : `「${label}」已上傳`);
}

function refreshView() {
  location.hash === '#/settings' ? updateSettings() : renderKeep();
}

// 代碼同步是另一個步驟，回傳失敗說明；成功回傳空字串
async function trySync() {
  try {
    await syncTickers();
    return '';
  } catch (e) {
    return `代碼清單同步失敗（${e.message}），請到「設定」按「重新同步代碼清單」再試。`;
  }
}

// ---------- 日股上傳 ----------
async function startJpUpload(file) {
  const J = S.jp;
  say('檢查中…');
  await loadJp(); // 先取最新的版本清單，另一台裝置剛上傳的也要比到
  const report = validateJp(file);
  const same = J.versions.find((v) => v.version === file.version);
  const isFix = file.fixesVersion != null;
  if (isFix && !same) report.errors.push(`找不到 ${file.version} 的完整檔，不能上傳修正檔`);
  const older = J.versions.find((v) => v.version < file.version);
  const prev = same || older || null;
  const p = { file, report, isFix, exists: !!same, against: prev ? prev.version : null, diff: null, changed: 0, fixNo: null, busy: false, msg: '' };
  if (!report.errors.length) {
    p.diff = diffJp(file.stocks, prev?.data || null);
    if (isFix) p.diff.removed = [];
    if (same) {
      p.fixNo = Math.max(0, ...same.fixes.map((f) => f.fix)) + 1;
      p.changed = toFix(file, same.data).stocks.length;
      if (!p.changed && isFix) report.errors.push(`內容和目前的 ${file.version} 相同，沒有要修正的個股`);
    }
  }
  J.pending = p;
  // 檢查時已離開設定頁：不跳頁，只在頂端留下結果
  if (location.hash === '#/settings') location.hash = '#/jp/upload';
  else {
    J.note = { text: '日股檔檢查完了，還沒上傳。', href: '#/jp/upload', label: '看結果' };
    renderNotice();
  }
}

function jpToFix() {
  const J = S.jp;
  const p = J.pending;
  const same = J.versions.find((v) => v.version === p?.file.version);
  if (!same) return;
  const file = toFix(p.file, same.data);
  J.pending = { ...p, file, isFix: true, report: validateJp(file), diff: { rows: diffJp(file.stocks, same.data).rows, removed: p.diff.removed } };
  render();
}

async function jpConfirm() {
  const J = S.jp;
  const p = J.pending;
  if (!p || p.report.errors.length || p.busy) return;
  const here = () => location.hash === '#/jp/upload' && J.pending === p;
  const show = (busy, msg) => {
    p.busy = busy;
    p.msg = msg;
    if (!here()) return;
    $('[data-act="jpupload"]').disabled = busy;
    $('#jpMsg').textContent = msg;
  };
  const name = `日股 ${p.file.version}${p.isFix ? ` 修正 ${p.fixNo}` : ''}`;
  show(true, '加密並上傳中…');
  try {
    const enc = await encryptJson(S.key, p.file);
    const { id } = await api.addJp({ version: p.file.version, fix: p.isFix ? p.fixNo : 0, ...enc });
    await idbSet(`jpblob:${id}`, enc);
    await idbSet('jpcurrent', p.file.version);
    await loadJp();
    const stay = here();
    if (J.pending === p) J.pending = null;
    if (stay) return (location.hash = '#/jp');
    J.note = { text: `${name} 已上傳。`, href: '#/jp', label: '查看' };
    refreshView();
  } catch (e) {
    show(false, e instanceof AuthError ? '登入已過期，請重新登入後再上傳' : `失敗：${e.message}`);
    if (here() || J.pending !== p) return;
    J.note = { text: `${name} 沒有上傳成功。`, href: '#/jp/upload', label: '回確認頁' };
    renderNotice();
  }
}

async function syncTickers() {
  const set = new Set();
  for (const e of S.episodes) for (const s of e.data.stocks || []) if (typeof (s?.ticker_base || s?.ticker) === 'string') set.add((s.ticker_base || s.ticker).toUpperCase());
  await api.putTickers([...set]);
}

// ---------- 事件 ----------
document.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = ev.target;
  if (f.id === 'setupForm') onSetup(f);
  else if (f.id === 'unlockForm') onUnlock(f);
  else if (f.id === 'uploadForm') onUpload(f);
});

document.addEventListener('click', async (ev) => {
  const link = ev.target.closest('a');
  if (link?.dataset.market) {
    // 設定頁兩個市場共用：只換目前市場，不離開這一頁，已選的檔案也保留
    if (location.hash === '#/settings') {
      ev.preventDefault();
      setMarket(link.dataset.market);
      renderChrome();
    } else nextRestore = true;
    return;
  }
  if (link) {
    if (link.dataset.act === 'opennote') S.jp.note = null;
    nextRestore = link.classList.contains('back');
    return;
  }
  const t = ev.target.closest('button');
  if (!t) return;
  if (t.dataset.sort) {
    S.sort = t.dataset.sort;
    return render();
  }
  if (t.dataset.filter) {
    S.filters.has(t.dataset.filter) ? S.filters.delete(t.dataset.filter) : S.filters.add(t.dataset.filter);
    return render();
  }
  if (t.dataset.use) {
    S.current = S.episodes.find((e) => e.id === t.dataset.use) || S.current;
    await idbSet('current', S.current.id);
    await seenNewest('us');
    return refreshView();
  }
  if (t.dataset.del) {
    if (!confirm('確定刪除這筆雲端資料？')) return;
    try {
      await api.delBlob(t.dataset.del);
    } catch (e) {
      return alert(`刪除失敗：${e.message}`);
    }
    await idbDel(`blob:${t.dataset.del}`);
    await loadData();
    refreshView();
    const bad = await trySync();
    if (bad) alert(`已刪除。${bad}`);
    return;
  }
  const J = S.jp;
  if (t.dataset.jpsort) return (J.sort = t.dataset.jpsort), render();
  if (t.dataset.jp33 !== undefined) return (J.s33 = t.dataset.jp33), (J.s33For = location.hash), render();
  if (t.dataset.jpfilter) {
    J.filters.has(t.dataset.jpfilter) ? J.filters.delete(t.dataset.jpfilter) : J.filters.add(t.dataset.jpfilter);
    return render();
  }
  if (t.dataset.jpuse) {
    J.current = J.versions.find((v) => v.version === t.dataset.jpuse) || J.current;
    await idbSet('jpcurrent', J.current.version);
    await seenNewest('jp');
    return refreshView();
  }
  if (t.dataset.jpdel) {
    if (!confirm('確定刪除這筆日股雲端資料？')) return;
    try {
      await api.delJp(t.dataset.jpdel);
    } catch (e) {
      return alert(`刪除失敗：${e.message}`);
    }
    await idbDel(`jpblob:${t.dataset.jpdel}`);
    await loadJp();
    return refreshView();
  }
  const act = t.dataset.act;
  if (act === 'jpupload') return jpConfirm();
  if (act === 'jpfix') return jpToFix();
  if (act === 'jpcancel') {
    location.hash = '#/settings';
    return;
  }
  if (act === 'relogin' || act === 'updateapp') location.reload();
  if (act === 'closenote') return (S.note = null), renderNotice();
  if (act === 'closejpnote') {
    J.note = null;
    if (!J.pending?.busy) J.pending = null;
    return renderNotice();
  }
  if (act === 'usenewer' || act === 'skipnewer') {
    const jp = S.market === 'jp';
    if (act === 'usenewer') {
      if (jp) J.current = J.versions[0];
      else S.current = S.episodes[0];
      await idbSet(jp ? 'jpcurrent' : 'current', jp ? J.current.version : S.current.id);
    }
    await seenNewest(S.market);
    return refreshView();
  }
  if (act === 'reload') {
    t.disabled = true;
    await loadData();
    await refreshQuotes();
    if (S.isOwner) await loadJp();
    return refreshView();
  }
  if (act === 'synctickers') {
    try {
      await syncTickers();
      alert('已同步');
    } catch (e) {
      alert(`同步失敗：${e.message}`);
    }
  }
  if (act === 'lock') {
    await idbClear();
    location.reload();
  }
  if (act === 'reset') {
    const ok = prompt('將刪除雲端所有加密資料與密語設定，無法復原。輸入 DELETE ALL 確認：');
    if (ok !== 'DELETE ALL') return;
    try {
      await api.resetAll();
    } catch (e) {
      return alert(`沒有刪除：${e.message}`);
    }
    await idbClear();
    location.reload();
  }
});

async function seenNewest(m) {
  if (m === 'jp') {
    S.jp.newer = null;
    await idbSet('jpseen', S.jp.versions[0]?.version);
  } else {
    S.newer = null;
    await idbSet('seen', S.episodes[0]?.id);
  }
}

// ---------- 換頁與捲動位置 ----------
// 返回鍵、頁內的「‹ 返回」和市場切換回到原本的捲動位置；點進新頁或按底部功能從最上面開始
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
let nextRestore = false;
let navKey = Date.now();
const posByKey = new Map();
const posByHash = new Map();
const here = { key: navKey, hash: location.hash || '#/' };
history.replaceState({ k: navKey }, '');

window.addEventListener('hashchange', () => {
  posByKey.set(here.key, window.scrollY);
  posByHash.set(here.hash, window.scrollY);
  const from = here.hash;
  here.hash = location.hash || '#/';
  const back = history.state?.k;
  let y = 0;
  if (back != null) {
    here.key = back;
    y = posByKey.get(back) || 0;
  } else {
    here.key = ++navKey;
    history.replaceState({ k: navKey }, '');
    if (nextRestore) y = posByHash.get(here.hash) || 0;
  }
  nextRestore = false;
  // 離開確認頁就放棄這次上傳；正在上傳的繼續
  if (from === '#/jp/upload' && here.hash !== from && !S.jp.pending?.busy) S.jp.pending = null;
  render(y);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !S.key) return;
  refreshQuotes().then(renderQuotes);
  S.reg?.update().catch(() => {});
});

init().catch((e) => {
  if (e instanceof AuthError) return showLoginExpired();
  if (e instanceof OfflineError) return showMessage('無法連線', e.message);
  showMessage('發生錯誤', e.message);
});
