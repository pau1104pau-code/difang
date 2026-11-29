// 地方之間｜網站產生器
// 讀「活動正本」近期與預告分頁（CSV），產生 dist/index.html（活動）、exhibitions.html（展覽）、films.html（電影）。
// 用法：SHEET_CSV_URL=<發布到網路的 CSV 網址> node site/build.mjs
//      或 node site/build.mjs --csv 本機檔案.csv [--today 2026-11-28]
// 不需安裝任何套件（Node 20 以上）。

import { readFile, writeFile, mkdir } from 'node:fs/promises';

const ORIGIN = '花蓮縣壽豐鄉水璉村'; // 交通以水璉為出發地
const FILM_SITE = 'https://hlfccinema.com';
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));

const today = args.today || new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
const plus = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const in4w = plus(today, 28);

/* ---------- 讀資料 ---------- */
async function loadCsv() {
  if (args.csv) return readFile(args.csv, 'utf8');
  const url = process.env.SHEET_CSV_URL;
  if (!url) throw new Error('請設定 SHEET_CSV_URL 或用 --csv 指定檔案');
  const res = await fetch(url);
  if (!res.ok) throw new Error('讀取試算表失敗：HTTP ' + res.status);
  return res.text();
}

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.some(Boolean)).map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] || '').trim()])));
}

/* ---------- notes 欄的特殊行 ---------- */
const KEYS = ['簡介', '地圖目的地', '頁面提醒', '頁面時間', '休館日', '公開公告', '網站分類', '網站場次', '分場', '來源連結'];
function parseNotes(notes) {
  const o = { other: [] };
  for (const line of notes.split('\n')) {
    const k = KEYS.find(k => line.startsWith(k + '：'));
    if (k) o[k] = line.slice(k.length + 1).trim(); else if (line.trim()) o.other.push(line.trim());
  }
  if (o['網站場次']) { try { o.sessions = JSON.parse(o['網站場次']); } catch { o.sessions = null; } }
  o.counseling = /諮商相關/.test(notes);
  o.weekly = /常態/.test(notes);
  return o;
}

const isDate = s => /^\d{4}-\d\d-\d\d$/.test(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WD = '日一二三四五六';
const fmtDate = d => isDate(d) ? `${+d.slice(5, 7)}/${+d.slice(8)}（${WD[new Date(d + 'T12:00:00Z').getUTCDay()]}）` : d;
const area = addr => (String(addr).match(/(花蓮市|吉安|壽豐|新城|秀林|鳳林|光復|豐濱|瑞穗|玉里|富里|卓溪|萬榮|台東|臺東)/) || [''])[0];

/* ---------- 整理成卡片 ---------- */
function classify(r, n) {
  if (n['網站分類'] === '電影' || r.type === '電影') return 'film';
  if (/鐵道電影院/.test(r.venue + r.organizer) && r.type === '表演') return 'film';
  if (r.type === '展覽') return 'exhibition';
  return 'event';
}

function toItems(rows) {
  const items = [];
  for (const r of rows) {
    if (!/^E\d+/.test(r.event_id) || r.date_status !== '已確認') continue;
    const n = parseNotes(r.notes || '');
    const kind = classify(r, n);
    const base = { r, n, kind };
    if (n.sessions && n.sessions.length) {
      for (const s of n.sessions) if (isDate(s.date)) items.push({ ...base, date: s.date, time: [s.start, s.end].filter(Boolean).join('–'), s });
    } else if (n['分場']) {
      for (const part of n['分場'].split(/[；;]/)) {
        const m = part.trim().match(/^(\d{4}-\d\d-\d\d)\s*(.*)$/);
        if (m) items.push({ ...base, date: m[1], time: m[2] });
      }
    } else if (kind === 'exhibition' || (n.weekly && !isDate(r.end_date))) {
      items.push({ ...base, date: isDate(r.start_date) ? r.start_date : '', end: r.end_date, time: r.time });
    } else if (isDate(r.start_date)) {
      items.push({ ...base, date: r.start_date, end: isDate(r.end_date) && r.end_date !== r.start_date ? r.end_date : '', time: r.time });
    }
  }
  return items;
}

/* ---------- 卡片 HTML ---------- */
function mapUrl(r, n, s) {
  const dest = (s && s.destination) || n['地圖目的地'] || r.address || r.venue;
  if (!dest) return '';
  return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(ORIGIN) + '&destination=' + encodeURIComponent(dest.split('（')[0]);
}

function card(it, { showDate = true } = {}) {
  const { r, n, s } = it;
  const title = (s && s.title) || r.title;
  const src = (s && s.source) || r.source_url || n['公開公告'] || '';
  const paper = /紙本/.test(r.source_type);
  const place = (s && s.place) || r.venue;
  const addr = (s && s.address) || r.address;
  const fee = (s && s.fee) || r.fee;
  const reg = (s && s.registration) || r.registration;
  let when = '';
  if (it.kind === 'exhibition' || (n.weekly && !it.end && !isDate(r.end_date))) {
    const startTxt = /即日起/.test(r.notes) || !it.date ? '' : fmtDate(it.date) + ' 起';
    when = isDate(r.end_date) ? `${startTxt ? startTxt + '，' : ''}展期至 ${fmtDate(r.end_date)}` : (n.weekly ? '常態' : startTxt || '展出中');
  } else if (showDate) {
    when = fmtDate(it.date) + (it.end ? ' – ' + fmtDate(it.end) : '');
  }
  const time = n['頁面時間'] || it.time || r.time;
  const tags = [];
  if (n.counseling) tags.push('<span class="tag tag-care">身心／諮商</span>');
  const a = area(addr || place); if (a && a !== '花蓮市') tags.push(`<span class="tag">${esc(a)}</span>`);
  if (it.kind === 'exhibition' && it.date > today) tags.push('<span class="tag">即將開展</span>');
  const map = mapUrl(r, n, s);
  return `<article class="card">
  <div class="meta">${when ? `<span class="when">${esc(when)}</span>` : ''}${time && time !== '未公告' ? `<span class="time">${esc(time)}</span>` : ''}${tags.join('')}</div>
  <h3>${esc(title)}</h3>
  ${n['簡介'] ? `<p class="intro">${esc(n['簡介'])}</p>` : ''}
  <dl>
    ${place ? `<dt>地點</dt><dd>${esc(place)}${addr && addr !== place ? `<br><small>${esc(addr)}</small>` : ''}</dd>` : ''}
    ${fee && !/^(未讀|未查)$/.test(fee) ? `<dt>費用</dt><dd>${esc(fee)}</dd>` : ''}
    ${reg ? `<dt>參加</dt><dd>${linkify(reg)}</dd>` : ''}
  </dl>
  ${n['頁面提醒'] ? `<p class="note">${esc(n['頁面提醒'])}</p>` : ''}
  <p class="links">${src ? `<a href="${esc(src)}" target="_blank" rel="noopener">原始公告</a>` : paper ? '<span>來源：洄瀾文訊紙本</span>' : ''}${map ? `<a href="${esc(map)}" target="_blank" rel="noopener">從水璉出發的路線</a>` : ''}</p>
</article>`;
}
const linkify = t => esc(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">報名連結</a>');

/* ---------- 頁面 ---------- */
const PAGES = [['index.html', '活動'], ['exhibitions.html', '展覽'], ['films.html', '電影']];
function page(file, heading, body, updated) {
  const nav = PAGES.map(([f, t]) => `<a href="${f}"${f === file ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  return `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${heading}｜地方之間</title>
<style>
:root{--bg:#f7f4ee;--ink:#2b2a27;--muted:#6f6a60;--line:#e2dccf;--accent:#2f6b5a;--care:#8a4b6b;--card:#fffdf9}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.7 "Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif}
header{max-width:860px;margin:0 auto;padding:28px 20px 8px}header h1{margin:0;font-size:1.6rem;letter-spacing:.08em}
header p{margin:4px 0 0;color:var(--muted);font-size:.92rem}
nav{display:flex;gap:6px;margin-top:16px}nav a{padding:6px 16px;border:1px solid var(--line);border-radius:999px;color:var(--ink);text-decoration:none;background:var(--card)}
nav a[aria-current]{background:var(--accent);border-color:var(--accent);color:#fff}
main{max-width:860px;margin:0 auto;padding:8px 20px 48px}
h2{font-size:1.15rem;margin:32px 0 8px;padding-bottom:6px;border-bottom:2px solid var(--ink)}
h2.day{font-size:1rem;border-bottom:1px solid var(--line);color:var(--accent)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:10px 0}
.card h3{margin:4px 0 6px;font-size:1.05rem;line-height:1.5}
.meta{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;font-size:.86rem;color:var(--muted)}
.when{color:var(--ink);font-weight:600}.tag{border:1px solid var(--line);border-radius:4px;padding:0 6px;font-size:.78rem}
.tag-care{border-color:var(--care);color:var(--care)}
.intro{margin:4px 0 8px}dl{display:grid;grid-template-columns:3em 1fr;gap:2px 8px;margin:0;font-size:.92rem}dt{color:var(--muted)}dd{margin:0}
small{color:var(--muted)}.note{font-size:.88rem;background:#f1ece1;border-radius:6px;padding:6px 10px;margin:8px 0 0}
.links{display:flex;flex-wrap:wrap;gap:14px;margin:10px 0 0;font-size:.9rem}a{color:var(--accent)}
.empty{color:var(--muted)}footer{max-width:860px;margin:0 auto;padding:0 20px 40px;color:var(--muted);font-size:.82rem}
</style></head><body>
<header><h1>地方之間</h1><p>花蓮與東部近期的小型活動、展覽與放映。</p><nav>${nav}</nav></header>
<main>${body}</main>
<footer>資料更新：${updated}（台灣時間）。活動資訊以各主辦單位公告為準，出發前請點「原始公告」再確認。</footer>
</body></html>`;
}

function groupByDate(items) {
  const m = new Map();
  for (const it of items.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))) {
    if (!m.has(it.date)) m.set(it.date, []); m.get(it.date).push(it);
  }
  return m;
}

function eventsPage(items) {
  const ev = items.filter(i => i.kind === 'event');
  const weekly = ev.filter(i => i.n.weekly && !isDate(i.r.end_date));
  const dated = ev.filter(i => !weekly.includes(i) && i.date && (i.end || i.date) >= today);
  const near = dated.filter(i => i.date <= in4w || (i.end && i.date < today));
  const far = dated.filter(i => !near.includes(i));
  let h = '<h2>未來四週</h2>';
  const g = groupByDate(near);
  if (!g.size) h += '<p class="empty">目前沒有已確認的活動。</p>';
  for (const [d, list] of g) h += `<h2 class="day">${d < today ? '進行中' : fmtDate(d)}</h2>` + list.map(i => card(i, { showDate: !!i.end })).join('');
  if (far.length) {
    h += '<h2>更遠的日子</h2>';
    const byMonth = new Map();
    for (const i of far.sort((a, b) => a.date.localeCompare(b.date))) {
      const k = `${i.date.slice(0, 4)} 年 ${+i.date.slice(5, 7)} 月`; if (!byMonth.has(k)) byMonth.set(k, []); byMonth.get(k).push(i);
    }
    for (const [k, list] of byMonth) h += `<h2 class="day">${k}</h2>` + list.map(i => card(i)).join('');
  }
  if (weekly.length) h += '<h2>每週</h2>' + weekly.map(i => card(i)).join('');
  return h;
}

function exhibitionsPage(items) {
  const ex = items.filter(i => i.kind === 'exhibition' && (!isDate(i.r.end_date) || i.r.end_date >= today));
  const now = ex.filter(i => !i.date || i.date <= today).sort((a, b) => (a.r.end_date || '9').localeCompare(b.r.end_date || '9'));
  const soon = ex.filter(i => i.date > today).sort((a, b) => a.date.localeCompare(b.date));
  let h = '<h2>展出中</h2>' + (now.length ? now.map(i => card(i)).join('') : '<p class="empty">目前沒有。</p>');
  if (soon.length) h += '<h2>即將開展</h2>' + soon.map(i => card(i)).join('');
  return h;
}

function filmsPage(items) {
  const f = items.filter(i => i.kind === 'film' && (i.end || i.date) >= today);
  let h = `<p class="note">這裡列的是免費索票場、影展巡迴與其他場館的放映。鐵道電影院的售票片請看<a href="${FILM_SITE}" target="_blank" rel="noopener">鐵電官網時刻表</a>。</p>`;
  const g = groupByDate(f);
  if (!g.size) h += '<p class="empty">目前沒有已確認的放映。</p>';
  for (const [d, list] of g) h += `<h2 class="day">${fmtDate(d)}</h2>` + list.map(i => card(i, { showDate: false })).join('');
  return h;
}

/* ---------- 主程式 ---------- */
const rows = parseCsv(await loadCsv());
if (!rows.length || !('event_id' in rows[0])) throw new Error('CSV 格式不對：找不到 event_id 欄');
const items = toItems(rows);
const updated = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
const out = args.out || 'dist';
await mkdir(out, { recursive: true });
await writeFile(`${out}/index.html`, page('index.html', '活動', eventsPage(items), updated));
await writeFile(`${out}/exhibitions.html`, page('exhibitions.html', '展覽', exhibitionsPage(items), updated));
await writeFile(`${out}/films.html`, page('films.html', '電影', filmsPage(items), updated));
const count = k => items.filter(i => i.kind === k).length;
console.log(`today=${today} rows=${rows.length} items: 活動 ${count('event')}、展覽 ${count('exhibition')}、電影 ${count('film')} → ${out}/`);
