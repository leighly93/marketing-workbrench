#!/usr/bin/env node
/**
 * 大盤小報專用腳本解析：解析 public/script.txt 內的 (shot:名稱)...(shot:名稱) 標記，
 * 產生 src/DapanXiaobao/dapan-shots.generated.json，並把當天日期（MMDD）寫進
 * src/video-meta.json 的 headerDate 欄位。
 *
 * 跟現有 scripts/parse-script.js 是平行的兩支腳本，互不共用輸出檔（天條 #4 精神延伸）：
 *   - parse-script.js        → src/overlays.generated.json / src/textcards.generated.json（現有模板用）
 *   - parse-dapan-script.js  → src/DapanXiaobao/dapan-shots.generated.json（大盤小報專用）
 * 兩者都會讀寫 src/video-meta.json，但只碰自己的欄位（titleText vs headerDate），互不覆蓋。
 *
 * v1 範圍（2026-08-06，「先不考慮全自動化」）：只解析 (shot:名稱)，不含 OCR 黃框標註、
 * 不含 (imageN)/(logo)/(text:)。這些之後要加再擴充。
 *
 * 用法：npm run parse-script:dapan
 */

const fs = require('fs');
const path = require('path');
const {
  getBodyWithVoiceMap,
  cleanBodyWithIndex,
} = require('./script-utils');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT_PATH = path.join(ROOT, 'public', 'script.txt');
const OUTPUT_DIR = path.join(ROOT, 'src', 'DapanXiaobao');
const OUTPUT_PATH = path.join(OUTPUT_DIR, 'dapan-shots.generated.json');
const VIDEO_META_PATH = path.join(ROOT, 'src', 'video-meta.json');
const PUBLIC_DIR = path.join(ROOT, 'public');

if (!fs.existsSync(SCRIPT_PATH)) {
  console.error('❌ 找不到 ' + SCRIPT_PATH);
  process.exit(1);
}
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const scriptRaw = fs.readFileSync(SCRIPT_PATH, 'utf-8');
// bodyAfterVoice = 發音替換後的字串。它只當**座標系**用（char-index anchor 必須跟字幕時間軸
// 同一套），要顯示／記錄的字一律走 ORIG_CHARS／origSlice 拿原稿的字
//（2026-09-11 使用者定案：「替換後的字僅僅只有送去給發音時用，其他時候都不使用」）。
const { body: bodyAfterVoice, origSlice, origChars } = getBodyWithVoiceMap(scriptRaw);
const cleanedChars = cleanBodyWithIndex(bodyAfterVoice);
const ORIG_CHARS = origChars(cleanedChars);
const origToCleanedIdx = new Map();
cleanedChars.forEach((c, i) => origToCleanedIdx.set(c.origIdx, i));

const ANCHOR_LEN = 3;

function findShotSrc(name) {
  for (const ext of ['.png', '.jpg', '.jpeg', '']) {
    const candidate = name + ext;
    if (fs.existsSync(path.join(PUBLIC_DIR, candidate))) return candidate;
  }
  return name + '.png';
}

function bodyRangeToCleanedRange(bodyStart, bodyEnd) {
  let startCharIdx = -1;
  let endCharIdx = -1;
  for (let bi = bodyStart; bi < bodyEnd; bi++) {
    const ci = origToCleanedIdx.get(bi);
    if (ci === undefined) continue;
    if (startCharIdx < 0) startCharIdx = ci;
    endCharIdx = ci;
  }
  if (startCharIdx < 0) return null;
  // 原稿的字（anchors／_phrase／執行記錄都吃這個；渲染端早就改成純靠 charIdx 解時間，
  // anchor 只剩「給人看」的作用，見 src/timeline.ts 的 resolveByCharIdx）
  const phrase = ORIG_CHARS.slice(startCharIdx, endCharIdx + 1).join('');
  return { startCharIdx, endCharIdx, phrase };
}

// 大小寫不分；opts 這次先保留欄位但 v1 不解析 hl=（OCR 黃框標註留待之後）
const shotPattern = /\(shot:([^():]+)(?::([^)]*))?\)([\s\S]*?)\(shot:\1\)/gi;

const shots = [];
for (const m of bodyAfterVoice.matchAll(shotPattern)) {
  const name = m[1];
  const contentBodyStart = m.index + m[0].indexOf(m[3]);
  const contentBodyEnd = contentBodyStart + m[3].length;
  const range = bodyRangeToCleanedRange(contentBodyStart, contentBodyEnd);
  if (!range) {
    console.warn(`⚠️  shot「${name}」的內容在清洗後沒有任何字元，已跳過`);
    continue;
  }
  shots.push({
    src: findShotSrc(name),
    startCharIdx: range.startCharIdx,
    endCharIdx: range.endCharIdx,
    startAnchor: range.phrase.slice(0, ANCHOR_LEN),
    endAnchor: range.phrase.slice(-ANCHOR_LEN),
    _phrase: range.phrase,
  });
}

fs.writeFileSync(OUTPUT_PATH, JSON.stringify(shots, null, 2));
console.log(`\n✅ 大盤小報解析完成：${shots.length} 個截圖標記`);
console.log(`   寫入 → ${path.relative(ROOT, OUTPUT_PATH)}\n`);
shots.forEach((s) => {
  console.log(`  ${s.src}  char idx：[${s.startCharIdx}, ${s.endCharIdx}]  原句：${s._phrase}`);
});

// ─── 當天日期（MMDD，Asia/Taipei）寫進 video-meta.json.headerDate ───
// 只動 headerDate 這個欄位，不動 titleText 等其他既有欄位（跟 parse-script.js 共用同一份 json）
const now = new Date(
  new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' })
);
const mm = String(now.getMonth() + 1).padStart(2, '0');
const dd = String(now.getDate()).padStart(2, '0');
const headerDate = `${mm}${dd}`;

let meta = {};
if (fs.existsSync(VIDEO_META_PATH)) {
  meta = JSON.parse(fs.readFileSync(VIDEO_META_PATH, 'utf-8'));
}
meta.headerDate = headerDate;

// ─── 標題寫進 video-meta.json.titleText（2026-08-07 新增，給開場卡 TitleCard 用）───
// 用 parts[parts.length - 2]（「body 前一段」）而不是既有 parse-script.js 那種 parts[1]，
// 因為大盤小報使用者的 script.txt 目前多打了一個空的 === 區塊（4 段、不是標準 3 段），
// parts[1] 會抓到空段。parts[length-2] 對「標準 3 段」與「多一段空白」兩種情況都能抓對標題，
// 比較不容易因為使用者手滑多打一個 === 就整個抓錯。
const scriptParts = scriptRaw.split('===');
let titleText = scriptParts.length >= 3 ? scriptParts[scriptParts.length - 2].trim() : '';
// 2026-11-12 起建立工作的標題只填一行，由 Claude 分成白、黃兩段；2026-12-15 起連畫面上每一行怎麼折也由 Claude 排
// （scripts/claude-title.js 寫 public/claude-title.json，規則見 title-splitter.js）。
// 只在是這支的標題、而且字跟原標題一字不差時才用：稿件一行 → titleText 換成白黃兩段；使用者自己打兩行 → 照原樣。
// titleLines 每一支都要重寫（沒有就刪掉），不然會帶到上一支的排行。
{
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'claude-title.json'), 'utf-8')); } catch (_) {}
  const applied = require('./title-splitter').applySaved(titleText, saved);
  titleText = applied.titleText;
  if (applied.titleLines) {
    meta.titleLines = applied.titleLines;
    console.log(`🤖 標題用 Claude 排的 ${applied.titleLines.length} 行：${applied.titleLines.map((l) => l.text).join(' ／ ')}`);
  } else {
    delete meta.titleLines;
  }
}
if (titleText) {
  meta.titleText = titleText;
  console.log(`✅ 標題已寫入 video-meta.json.titleText：${titleText.replace(/\n/g, ' / ')}`);
} else {
  console.log('ℹ️  script.txt 沒有標題段（=== 少於 2 個），video-meta.json.titleText 不變');
}

// ─── 補充字卡（2026-11-13）：Claude 排配圖寫的 public/claude-facts.json → video-meta.json.factCards ───
// 每支都要重寫（沒有就清成 []），不然會帶到上一支的字卡；字元位置跟 _scriptCharTimes 同一套索引。
let factCards = [];
try {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'claude-facts.json'), 'utf-8'));
  if (Array.isArray(raw)) factCards = raw;
} catch (_) { /* 沒有字卡 */ }
meta.factCards = factCards;
if (factCards.length) console.log(`🧾 補充字卡 ${factCards.length} 張：${factCards.map((f) => f.items.map((it) => `${it.label} ${it.value}`).join('｜')).join('；')}`);

// ─── 剪輯風格（2026-12-31）：沒有檔就是舊版；新工作與重新出片選「活潑版」時伺服器會放 public/video-style.txt（內容 lively）───
// 每支都要重寫，不然會帶到上一支的設定。畫面端讀 video-meta.json.style（DapanLandscapeComposition.tsx）。
{
  let want = '';
  try { want = fs.readFileSync(path.join(ROOT, 'public', 'video-style.txt'), 'utf-8').trim(); } catch (_) { /* 沒指定 */ }
  meta.style = want === 'lively' ? 'lively' : 'classic';
  console.log(`🎬 剪輯風格：${meta.style === 'lively' ? '活潑版' : '舊版'}`);
}
// 活潑版音效：public/ 裡真的有檔才登記（use-dapan-assets.js 有才複製），畫面端只播登記過的
meta.sfx = { cardIn: fs.existsSync(path.join(ROOT, 'public', 'dapan-sfx-card-in.wav')) };
// 活潑版的動態積木：Claude 排配圖寫的 public/claude-blocks.json。每支都要重寫（舊版或沒有就清成 []），不然會帶到上一支的
{
  let blocks = [];
  if (meta.style === 'lively') {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'claude-blocks.json'), 'utf-8'));
      if (Array.isArray(raw)) blocks = raw;
    } catch (_) { /* 沒有積木 */ }
  }
  meta.blocks = blocks;
  if (blocks.length) console.log(`🧩 動態積木 ${blocks.length} 塊：${blocks.map((b) => b.kind).join('、')}`);
}

fs.writeFileSync(VIDEO_META_PATH, JSON.stringify(meta, null, 2));
console.log(`✅ 日期已寫入 video-meta.json.headerDate：${headerDate}`);
