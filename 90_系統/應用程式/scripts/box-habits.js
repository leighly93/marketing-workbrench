'use strict';

/**
 * 剪輯師的框法（2026-12-22）：90_系統/資料/box-habits.jsonl，一行一筆，只追加不改寫。測試在 90_系統/測試/框法教訓.test.js。
 *
 * 為什麼另開一份：shot-memory.json 與修正紀錄都用「頁型＋長寬比」當鍵、只記座標，換一支手機或換個裁法就找不到、
 * 找到了座標也對不上。這裡每筆記的是：
 *   kind    哪一種畫面（page-anchor.js 的 kindOf，認內容不認長寬）
 *   target  框了什麼（一句話：「外資」那列、「淨未平倉」欄的數字）
 *   marks   框附近的字的位置 → 之後用共同的字把框對位到新截圖
 *   phrase  當時的旁白；auto 是 Claude 原本框的（被改掉的）；note 是剪輯師寫的原因
 * 座標都除以圖寬。舊的兩份照舊寫、照舊給別的功能用；認不出畫面種類時也退回它們。
 *
 * 補進歷史（只跑一次，重跑不會重複）：npm run backfill:box-habits
 */

const fs = require('node:fs');
const path = require('node:path');
const { workspaceRoot, dataPath } = require('../../paths');
const A = require('./page-anchor');
const { mergeRuns } = require('./shot-memory');

const FILE = (root) => dataPath(root, 'box-habits.jsonl');
const MAX = 4;

const han = (t) => String(t || '').replace(/[^一-鿿]/g, '');
const inside = (b, w) => {
  const x = w.x + w.w / 2; const y = w.y + w.h / 2;
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
};

/** 框裡有什麼 → 一句話。說得出東西就不必靠座標，換手機、內容換一列也用得上 */
function describe(cell, words, width, kind) {
  if (!cell) return '不畫框';
  const runs = mergeRuns((words || []).map((w) => ({ c: 100, ...w }))).filter((r) => r.t.trim());
  const got = runs.filter((r) => inside(cell, r)).sort((a, b) => a.y - b.y || a.x - b.x);
  const labels = got.filter((r) => han(r.t).length >= 2).map((r) => han(r.t).slice(0, 8)).slice(0, 3);
  const block = A.blockAt(kind, words, width, Infinity, cell);
  if (block) {
    const whole = cell.w * cell.h > 0.5 * block.box.w * block.box.h;
    if (block.what === '排行') return whole ? '講到的那一檔的整格（股名＋代號＋貢獻點數）' : '只框講到的那一檔的貢獻點數';
    return whole ? `「${block.what}」那一整塊小磚（標題、點數、漲跌都包進去）` : `只框「${block.what}」小磚裡的數字`;
  }
  if (cell.w > 0.24 * width && cell.h > 0.15 * width && labels.length) return `「${labels[0]}」那一整塊（標題到數字都包進去）`;
  if (labels.length) return `「${labels.join('」「')}」那一塊`;
  // 框裡只有數字（或 OCR 沒讀到）：用左邊的列名、上面的欄名來說
  const cy = cell.y + cell.h / 2; const cx = cell.x + cell.w / 2;
  const names = runs.filter((r) => han(r.t).length >= 2);
  const row = names.filter((r) => r.x + r.w <= cell.x + 5 && Math.abs(r.y + r.h / 2 - cy) < 0.6 * Math.max(cell.h, r.h)).sort((a, b) => a.x - b.x)[0];
  const col = names.filter((r) => r.y + r.h <= cell.y + 5 && cell.y - r.y < 0.45 * width && Math.abs(r.x + r.w / 2 - cx) < 0.6 * Math.max(cell.w, r.w))
    .sort((a, b) => b.y - a.y)[0];
  const where = [row ? `「${han(row.t).slice(0, 8)}」那一列` : '', col ? `「${han(col.t).slice(0, 8)}」下面` : ''].filter(Boolean).join('、');
  return `只框${where ? `${where}的` : '那個'}數字`;
}

/**
 * 一次人工修正 → 一筆框法。im＝那張圖的分析結果（要有 words 才對得了位）。
 *   it { cell, region, imgW, imgH, phrase, autoCell, note }；沒有有用的內容回 null
 */
function toEntry(it, im) {
  if (!im || !(im.words || []).length || !im.width) return null;
  // 分析檔可能是別張同名圖的（image-size.js 說明過）→ 尺寸對不上就不學
  if (it.imgW && Math.abs(it.imgW - im.width) > 2) return null;
  const kind = A.kindOf(im);
  if (!kind) return null;
  const cell = it.cell && it.cell.w > 0 ? it.cell : null;
  if (!cell && !it.autoCell) return null;           // 本來就沒框、也沒加框：沒有示範的意義
  // 2026-12-21 vnvh：圖移到別句時裁切重拉過、框還留在舊位置，框在裁切外 → 不是真的框法
  const r = it.region;
  if (cell && r && r.h > 0) {
    const cy = cell.y + cell.h / 2; const cx = cell.x + cell.w / 2;
    if (cy < r.y || cy > r.y + r.h || cx < r.x || cx > r.x + r.w) return null;
  }
  const near = cell || it.autoCell;
  return {
    kind, phrase: String(it.phrase || '').slice(0, 60), target: describe(cell, im.words, im.width, kind),
    cell: A.toUnit(cell, im.width), region: A.toUnit(r, im.width), auto: A.toUnit(it.autoCell, im.width),
    marks: A.marksNear(A.marksOf(im.words, im.width), A.toUnit(near, im.width)),
    ...(it.note ? { note: String(it.note).slice(0, 80) } : {}),
  };
}

function read(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf-8'); } catch (_) { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e && e.kind && Array.isArray(e.marks)) out.push(e); } catch (_) { /* 壞掉那行跳過 */ }
  }
  return out;
}

const sig = (e) => JSON.stringify([e.kind, e.phrase, e.cell, e.region]);

/** 追加；同一句、同一個框記過就不重記（重新出片會帶著同樣的標注再來一次）。回新記的筆數 */
function append(file, entries) {
  const seen = new Set(read(file).map(sig));
  const fresh = entries.filter((e) => e && !seen.has(sig(e)) && seen.add(sig(e)));
  if (!fresh.length) return 0;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, fresh.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return fresh.length;
}

/** 同一種畫面，加上「任何個股頁的股價區」彼此通用（上方那一塊每個分頁都一樣） */
function sameScreen(e, kind) {
  if (e.kind === kind) return true;
  const stock = (k) => k === 'stock-head' || A.STOCK_PAGES.has(k);
  return stock(e.kind) && stock(kind) && !!e.head;
}

/**
 * 這張圖、這段旁白，以前類似的怎麼框：最多 n 筆，回 [{ phrase, target, note, cell, removed }]（cell 已對位成這張圖的像素，對不到是 null；removed＝人把框拿掉）。
 * 先看旁白像不像，再看是不是檢查配圖時改的（針對 Claude 的錯），再看新舊；同樣的框法只留一筆。
 */
function pick(entries, im, text, n = MAX) {
  const kind = A.kindOf(im);
  if (!kind) return [];
  const target = { marks: A.marksOf(im.words, im.width), width: im.width, height: im.height };
  const grams = (t) => { const c = han(t); const g = new Set(); for (let i = 0; i + 2 <= c.length; i++) g.add(c.slice(i, i + 2)); return g; };
  const G = grams(text);
  const score = (e) => { let x = 0; for (const g of grams(e.phrase)) if (G.has(g)) x++; return Math.min(x, 6) + (e.source === 'review' ? 2 : 0); };
  // 同一句後來又改過框 → 只認最後一次（n5qm 先框點數，下一支改成整格）
  const lastAt = new Map();
  for (const e of entries) if (e.source === 'review') lastAt.set(e.phrase, [lastAt.get(e.phrase) || '', String(e.at || '')].sort()[1]);
  const usable = entries.filter((e) => e.phrase && (e.source !== 'review' || String(e.at || '') === lastAt.get(e.phrase)));
  const ranked = usable.filter((e) => sameScreen(e, kind)).map((e) => ({ e, sc: score(e) }))
    .sort((a, b) => b.sc - a.sc || String(b.e.at || '').localeCompare(String(a.e.at || '')));
  const out = [];
  const seen = new Set();
  for (const { e } of ranked) {
    if (seen.has(e.target)) continue;
    seen.add(e.target);
    // 排行的格子不給座標：以前那句講的那一檔，這次多半不在同一格，給了反而帶歪
    const hit = e.cell && !/講到的那一檔/.test(e.target) ? A.project(e.marks, e.cell, target) : null;
    if (e.cell && !hit && e.target === '只框那個數字') continue;   // 說不出框什麼、也對不到位置 → 沒用
    out.push({ phrase: e.phrase, target: e.target, note: e.note || '', cell: hit ? hit.box : null, removed: !e.cell });
    if (out.length >= n) break;
  }
  return out;
}

/** 卡片 prompt 用的一段文字；scale＝送出去的縮圖比例 */
function text(list, scale = 1) {
  if (!list || !list.length) return '';
  const px = (b) => `[${[b.x, b.y, b.w, b.h].map((v) => Math.round(v * scale)).join(', ')}]`;
  return [
    '剪輯師以前在**同一種畫面**是這樣框的（人改過的正確答案，座標已照畫面上的字對位到這張圖）：',
    ...list.map((h) => `- 旁白「${String(h.phrase).slice(0, 30)}」→ ${h.removed ? '這種句子不畫框' : h.target}`
      + `${h.cell ? `，在這張圖是 ${px(h.cell)}` : ''}${h.note ? `（剪輯師說：${h.note}）` : ''}`),
    '講的是同一個東西就框同一塊；講的是別檔、別列，就照「框什麼」的原則去找這張圖上對應的位置，不要照抄座標。股價卡規則仍然優先。',
  ].join('\n');
}

/** 從修正紀錄（corrections.jsonl 的一列）＋那支的圖片分析 → 一筆框法 */
function fromCorrection(row, images) {
  const src = row.to && !/^（/.test(row.to) ? row.to : row.src;
  if (!src || row.kind === '不該放截圖' || row.type === '刪掉這段') return null;
  const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
  const review = row.type === 'Claude排錯';
  // 只說錯、沒給答案的不算示範
  if (review && row.to === row.from && same(row.manualCell, row.autoCell) && same(row.manualRegion, row.autoRegion)) return null;
  const e = toEntry({ cell: row.manualCell, region: row.manualRegion, imgW: row.size && row.size.w, phrase: row.manualPhrase || row.phrase,
    autoCell: review && row.to === row.from ? row.autoCell : null, note: row.reason && row.reason.note }, (images || []).find((im) => im.file === src));
  return e ? withHead({ at: row.at, job: row.job, source: review ? 'review' : 'manual', ...e }, (images || []).find((im) => im.file === src)) : null;
}

/** 個股頁：框在不在上方的股價區（「總量」那列上下）。在的話別的個股分頁也用得上 */
function withHead(e, im) {
  if (!(e.kind === 'stock-head' || A.STOCK_PAGES.has(e.kind))) return e;
  const vol = A.marksOf(im.words, im.width).filter((m) => ['總量', '量增', '量縮', '估量'].includes(m[0])).sort((a, b) => a[2] - b[2])[0];
  const b = e.cell || e.auto;
  return vol && b && Math.abs(b.y + b.h / 2 - vol[2]) < 0.12 ? { ...e, head: true } : e;
}

module.exports = { FILE, MAX, describe, toEntry, fromCorrection, read, append, pick, text };

/** 把歷史修正補進來：修正紀錄 × 各工作的圖片分析快照。只讀舊資料、只追加新檔 */
function backfill(root) {
  const { createJobStore } = require('../../工作儲存');
  const store = createJobStore(root);
  const cache = new Map();
  const imagesOf = (job) => {
    if (!cache.has(job)) {
      let images = [];
      try { images = JSON.parse(fs.readFileSync(store.path(job, 'state', 'src', 'app-images.generated.json'), 'utf-8')).images || []; } catch (_) {}
      cache.set(job, images);
    }
    return cache.get(job);
  };
  const rows = fs.readFileSync(dataPath(root, 'corrections.jsonl'), 'utf-8').split('\n').filter((l) => l.trim())
    .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  const entries = rows.map((r) => fromCorrection(r, imagesOf(r.job))).filter(Boolean);
  return { rows: rows.length, usable: entries.length, added: append(FILE(root), entries) };
}

if (require.main === module) {
  const r = backfill(workspaceRoot(path.resolve(__dirname, '..')));
  console.log(`修正紀錄 ${r.rows} 筆，認得出畫面、有框可學的 ${r.usable} 筆，去掉重複後新記 ${r.added} 筆`);
}
module.exports.backfill = backfill;
