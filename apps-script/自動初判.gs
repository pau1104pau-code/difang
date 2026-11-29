/**
 * 地方之間｜自動初判（加在活動正本的 Apps Script 專案裡，另開一個檔案貼上即可）
 *
 * 做什麼：把「候選」分頁中 status 空白的列，先用規則判一輪：
 *   - 與「近期與預告」「已過」已有的 E 編號重複      → 自動不收：重複 E###
 *   - 同一批候選內容重複（兩個粉專轉貼同一則）       → 自動不收：同批重複（見第 N 列）
 *   - 店休、休館、出貨公告                         → 自動不收：店休／休館公告
 *   - 文中找不到今天以後的日期（回顧文、已過活動）   → 自動不收：無未來日期
 *   - 地點只寫外縣市（台北、高雄…）                 → 自動不收：外縣市
 * 判不出來的列維持空白，留給 Claude；J 欄 hint 會寫「疑似對應 E###」等提示。
 *
 * 安裝：在編輯器選 dfj_installTrigger 執行一次 → 之後每小時自動跑。
 * 想立刻跑：選 dfj_autoJudge 執行。
 * 只讀試算表、只寫「候選」分頁的 I、J 欄，不連外部網站。
 */

const DFJ = {
  EVENTS_ID: '1vCRp4wvbUKvXSNTPxh-1SX8verrxC8agYVNxpBFJrdM',
  TZ: 'Asia/Taipei',
  CAND: '候選',
  SOURCES: ['近期與預告', '已過'],
  CLOSURE: /(店休|休館|公休|營業調整|營業時間調整|出貨|暫停營業|休市)/,
  OUTSIDE: /(台北|臺北|新北|基隆|桃園|新竹|苗栗|台中|臺中|彰化|南投|雲林|嘉義|台南|臺南|高雄|屏東|宜蘭|澎湖|金門|馬祖)/,
  LOCAL: /(花蓮|台東|臺東|吉安|壽豐|新城|秀林|鳳林|光復|豐濱|瑞穗|玉里|富里|卓溪|萬榮|池上|都蘭|成功)/,
  SIM_DUP: 0.6,    // 既有標題的字對有六成出現在候選內文 → 視為重複
  SIM_HINT: 0.35,  // 三成五以上只寫提示
};

function dfj_installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'dfj_autoJudge')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dfj_autoJudge').timeBased().everyHours(1).create();
  dfj_autoJudge();
}

function dfj_autoJudge() {
  const ss = SpreadsheetApp.openById(DFJ.EVENTS_ID);
  const cand = ss.getSheetByName(DFJ.CAND);
  const last = cand.getLastRow();
  if (last < 2) return;
  if (cand.getRange(1, 10).getValue() !== 'hint') cand.getRange(1, 10).setValue('hint');

  const rows = cand.getRange(2, 1, last - 1, 10).getValues();
  const existing = [];
  DFJ.SOURCES.forEach(name => {
    const sh = ss.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    const v = sh.getRange(1, 1, sh.getLastRow(), 5).getDisplayValues();
    v.slice(1).forEach(r => { if (/^E\d+/.test(r[0])) existing.push({ id: r[0], node: r[1], title: r[2], start: r[3], end: r[4] }); });
  });
  const today = Utilities.formatDate(new Date(), DFJ.TZ, 'yyyy-MM-dd');
  const out = dfj_judgeRows(rows, existing, today);
  // 只寫原本空白的列，不覆蓋 Claude 或使用者已填的 status
  out.forEach((o, i) => {
    if (o) cand.getRange(i + 2, 9, 1, 2).setValues([[o.status, o.hint]]);
  });
}

/* ---------- 純函式（可在 Node 測試） ---------- */

function dfj_judgeRows(rows, existing, today) {
  const seen = {};
  return rows.map((r, i) => {
    const status = String(r[8] || '').trim();
    if (status) return null;
    const node = String(r[2] || '');
    const summary = String(r[6] || '');
    const text = String(r[7] || summary);
    const res = dfj_judgeOne(node, summary, text, existing, today);
    const fp = dfj_norm(text).slice(0, 120);
    if (!res.status && fp.length > 20) {
      if (seen[fp] !== undefined) res.status = '自動不收：同批重複（見第 ' + (seen[fp] + 2) + ' 列）';
      else seen[fp] = i;
    }
    return { status: res.status, hint: res.hint };
  });
}

function dfj_judgeOne(node, summary, text, existing, today) {
  const head = summary.slice(0, 120);
  const dates = dfj_extractDates(text, today);
  const future = dates.filter(d => d >= today);

  // 1. 重複：標題相似度 + 同節點或同日期
  let best = null;
  const ntext = dfj_norm(text);
  existing.forEach(e => {
    const sim = dfj_sim(e.title, ntext);
    const sameNode = e.node && e.node === node;
    const dateHit = future.some(d => dfj_inRange(d, e.start, e.end));
    let score = sim + (sameNode ? 0.15 : 0) + (dateHit ? 0.15 : 0);
    if (!best || score > best.score) best = { e, sim, sameNode, dateHit, score };
  });
  if (best && ((best.sim >= DFJ.SIM_DUP && (best.sameNode || best.dateHit || best.sim >= 0.85)) ||
               (best.sameNode && best.dateHit && best.sim >= 0.3))) {
    return { status: '自動不收：重複 ' + best.e.id, hint: best.e.title };
  }
  const hint = best && best.score >= DFJ.SIM_HINT + 0.15 ? '疑似對應 ' + best.e.id + '：' + best.e.title : '';

  // 2. 店休／休館（標題段出現，且沒有活動字眼）
  if (DFJ.CLOSURE.test(head) && !/(講座|工作坊|展覽|市集|演出|放映|課程|報名)/.test(text)) {
    return { status: '自動不收：店休／休館公告', hint };
  }
  // 3. 無未來日期
  if (!future.length) {
    return { status: dates.length ? '自動不收：日期已過（' + dates[dates.length - 1] + '）' : '自動不收：無日期', hint };
  }
  // 4. 外縣市：地點行只出現外縣市
  const placeLines = text.split(/\n|｜/).filter(l => /(地點|地址|場地|📍|Location)/.test(l)).join(' ');
  if (placeLines && DFJ.OUTSIDE.test(placeLines) && !DFJ.LOCAL.test(placeLines)) {
    return { status: '自動不收：外縣市（' + placeLines.match(DFJ.OUTSIDE)[0] + '）', hint };
  }
  return { status: '', hint: hint || ('最近日期 ' + future[0]) };
}

function dfj_extractDates(text, today) {
  const t = String(text).normalize('NFKC');
  const ty = +today.slice(0, 4);
  const found = new Set();
  const add = (y, m, d) => {
    m = +m; d = +d;
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return;
    if (!y) {
      // 沒寫年份：取 [今天往前 60 天, 往後約 10 個月] 內的那一年
      y = ty;
      const cand = y + '-' + dfj_pad(m) + '-' + dfj_pad(d);
      if (dfj_daysBetween(today, cand) < -60) y = ty + 1;
    }
    y = +y; if (y < 2000) y += 1911; // 民國年
    found.add(y + '-' + dfj_pad(m) + '-' + dfj_pad(d));
  };
  let m;
  const full = /(20\d\d|1\d\d)\s*[./\-年]\s*(\d{1,2})\s*[./\-月]\s*(\d{1,2})/g;
  const used = [];
  while ((m = full.exec(t))) { add(m[1], m[2], m[3]); used.push([m.index, m.index + m[0].length]); }
  const fullMD = new Set([...found].map(s => s.slice(5)));
  const short = /(?<![\d./])(\d{1,2})\s*[/月]\s*(\d{1,2})(?![\d/])/g;
  while ((m = short.exec(t))) {
    if (used.some(([a, b]) => m.index >= a && m.index < b)) continue;
    if (fullMD.has(dfj_pad(m[1]) + '-' + dfj_pad(m[2]))) continue; // 文中已有帶年份的同一天
    add(null, m[1], m[2]);
  }
  return [...found].sort();
}

function dfj_norm(s) {
  return String(s).normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
}
function dfj_bigrams(s) {
  const n = dfj_norm(s), out = new Set();
  for (let i = 0; i < n.length - 1; i++) out.add(n.slice(i, i + 2));
  return out;
}
function dfj_sim(title, normText) {
  const bg = dfj_bigrams(String(title).replace(/[（(].*?[）)]/g, ''));
  if (bg.size < 3) return 0;
  let hit = 0;
  bg.forEach(b => { if (normText.indexOf(b) >= 0) hit++; });
  return hit / bg.size;
}
function dfj_inRange(d, start, end) {
  const s = /^\d{4}-\d\d-\d\d$/.test(start) ? start : null;
  const e = /^\d{4}-\d\d-\d\d$/.test(end) ? end : s;
  return !!s && d >= s && d <= e;
}
function dfj_pad(n) { return String(n).padStart(2, '0'); }
function dfj_daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

if (typeof module !== 'undefined') module.exports = { dfj_judgeRows, dfj_extractDates, dfj_sim, dfj_norm };
