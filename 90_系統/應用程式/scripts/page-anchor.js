'use strict';

/**
 * 認「畫面內容」不認長寬（2026-12-22 使用者：換一支手機、每次裁法不同，教過的框就用不到）—— 純邏輯，
 * 測試在 90_系統/測試/框法教訓.test.js。
 *
 * 以前「同一種頁面」＝頁型＋長寬比（shot-memory.js 的 memKeyOf）：期貨淨未平倉 12/18 裁成 1.39、
 * 12/21 裁成 1.42，就變成兩種頁面，教訓帶不過去。這裡改成三件事：
 *   ① kindOf     從 OCR 讀到的字判斷是哪一種畫面（裁過的小圖也認得）
 *   ② describe   把一個框講成「框了什麼」（「外資」那列、「淨未平倉」欄的數字），不是座標
 *   ③ project    用兩張圖共同的字對位，把以前人畫的框搬到新截圖上
 * 座標一律除以「圖寬」（x、y 都是）：APP 的版面照螢幕寬度排，裁掉上下或換手機，寬度仍然是同一把尺。
 */

const { rowsOf } = require('./cell-picker');

/** 個股詳情頁的各分頁（上方都是同一個股價區） */
const STOCK_PAGES = new Set(['chip-daily', 'big-holder', 'margin', 'revenue', 'legal-person', 'main-force', 'kline', 'realtime',
  'realtime-trend', 'bull-bear', 'target-price', 'earnings', 'stock-other']);

const HAN = /[一-鿿]/;

/** 詞框 → 依閱讀順序的整份文字（一列一行、列內不留空白） */
function pageText(words) {
  return rowsOf(words).map((r) => r.map((w) => w.t.trim()).join('')).join('\n');
}

/**
 * 是哪一種畫面。analyze-app-images.js 判得出來就用它的；判不出來（多半是裁過的小圖）再看內容。
 * 回頁型代號，或 'futures-oi'（期貨淨未平倉）、'sector-dist'（產業類股漲跌分佈）、'breadth'（個股漲跌分佈）、
 * 'stock-head'（只剩股價區的個股小圖）；都不像回 null。
 */
function kindOf(im) {
  if (!im) return null;
  if (im.page && im.page !== 'unknown') return im.page;
  const text = pageText(im.words);
  const flat = text.replace(/\n/g, '');
  if (!flat) return null;
  const has = (...res) => res.every((re) => re.test(flat));
  if (has(/指數貢獻/)) return 'market-contrib';
  if (has(/期貨/, /倉/)) return 'futures-oi';
  if (has(/產業/, /類股/, /漲跌/)) return 'sector-dist';
  if (has(/個股漲跌/)) return 'breadth';
  if (has(/(加權|櫃買)指/, /[總單]量/, /億/)) return 'index-kline';
  if (has(/加權/, /櫃買/)) return 'market';
  // 股價區：「總量 N 張 量增 N%」與「屬性（短線價差）」、下面的「可當沖」。OCR 常把上下兩列讀成交錯的一列，所以逐詞看、湊兩樣
  const signs = [/^[總縂]$|總量|估量/, /^[增縮]$|量[增縮]/, /屬性|[價價]差|短線/, /當沖|龍頭/];
  const n = signs.filter((re) => (im.words || []).some((w) => re.test(w.t.trim())) || re.test(flat)).length;
  if (n >= 2 && !/億/.test(flat)) return 'stock-head';
  return null;
}

/** 是不是個股頁：true／false；看不出來回 null（呼叫端再看 Claude 怎麼說） */
function isStockPage(im) {
  const kind = kindOf(im);
  if (!kind) return null;
  return kind === 'stock-head' || STOCK_PAGES.has(kind);
}

const r4 = (n) => Math.round(n * 10000) / 10000;

/** 畫面上每個中文雙字組的位置 [字, x, y]（中心點，除以圖寬）。拿雙字組當記號：OCR 每次斷詞不一樣，雙字組不受影響 */
function marksOf(words, width) {
  const out = [];
  for (const row of rowsOf(words)) {
    const chars = [];
    for (const w of row) {
      const cs = [...w.t.trim()];
      cs.forEach((c, i) => chars.push({ c, x: w.x + (w.w * (i + 0.5)) / cs.length, y: w.y + w.h / 2, size: Math.max(w.h, w.w / cs.length) }));
    }
    for (let i = 0; i + 1 < chars.length; i++) {
      const a = chars[i]; const b = chars[i + 1];
      if (!HAN.test(a.c) || !HAN.test(b.c) || b.x - a.x > 2.5 * Math.max(a.size, b.size)) continue;
      out.push([a.c + b.c, r4((a.x + b.x) / 2 / width), r4((a.y + b.y) / 2 / width)]);
    }
  }
  return out;
}

const centerY = (b) => b.y + b.h / 2;

/** 離框最近的 n 個記號（存進教訓用；全部存太大） */
function marksNear(marks, box, n = 60) {
  const cy = centerY(box);
  return marks.slice().sort((a, b) => Math.abs(a[2] - cy) - Math.abs(b[2] - cy)).slice(0, n);
}

/** 像素框 ⇄ 除以圖寬的框 */
const toUnit = (b, width) => (b && b.w > 0 && b.h > 0 ? { x: r4(b.x / width), y: r4(b.y / width), w: r4(b.w / width), h: r4(b.h / width) } : null);

const DX = 0.035;   // 同一個字在兩張圖的左右位置最多差多少（圖寬的比例）
const DY = 0.012;   // 上下位移要一致到什麼程度才算同一群
const NEAR = 0.3;   // 先只看框附近的字：圖表高度可能不同，離太遠的字位移會不一樣

/**
 * 舊圖上的框搬到新圖：找兩張圖共同的字，看它們一致地上下移了多少。
 *   marks／box  舊圖的記號與框（除以圖寬）；target 新圖的 { marks, width, height }
 * 回 { box（新圖像素）, votes（幾個不同的字支持）}；對不起來回 null。
 */
function project(marks, box, target, minVotes = 3) {
  const cy = centerY(box);
  const byText = new Map();
  for (const m of target.marks) (byText.get(m[0]) || byText.set(m[0], []).get(m[0])).push(m);
  const vote = (list) => {
    const moves = [];
    for (const [t, x, y] of list) {
      for (const m of byText.get(t) || []) if (Math.abs(m[1] - x) <= DX) moves.push({ t, dx: m[1] - x, dy: m[2] - y });
    }
    let best = null;
    for (const seed of moves) {
      const same = moves.filter((v) => Math.abs(v.dy - seed.dy) <= DY);
      const votes = new Set(same.map((v) => v.t)).size;
      if (!best || votes > best.votes) best = { votes, same };
    }
    return best && best.votes >= minVotes ? best : null;
  };
  const hit = vote(marks.filter((m) => Math.abs(m[2] - cy) <= NEAR)) || vote(marks);
  if (!hit) return null;
  const mid = (key) => { const s = hit.same.map((v) => v[key]).sort((a, b) => a - b); return s[s.length >> 1]; };
  const W = target.width;
  const x = (box.x + mid('dx')) * W; const y = (box.y + mid('dy')) * W;
  const x1 = Math.max(0, Math.round(x)); const y1 = Math.max(0, Math.round(y));
  const x2 = Math.min(W, Math.round(x + box.w * W)); const y2 = Math.min(target.height, Math.round(y + box.h * W));
  // 新圖把那一塊裁掉了（超過三成在圖外）→ 不能用
  if (x2 <= x1 || y2 <= y1 || (x2 - x1) * (y2 - y1) < 0.7 * box.w * W * box.h * W) return null;
  return { box: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, votes: hit.votes, dx: mid('dx'), dy: mid('dy') };
}

const inBox = (b, x, y) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

/** 某個雙字組在畫面上的位置（像素中心）；left／right 限制左右範圍（圖寬比例） */
function find(marks, texts, width, left = 0, right = 1) {
  return marks.filter((m) => texts.includes(m[0]) && m[1] >= left && m[1] <= right).map((m) => ({ t: m[0], x: m[1] * width, y: m[2] * width }));
}

/**
 * 固定版面的整塊小磚／整格（2026-12-22）。看過的人工框幾乎都這樣框，Claude 常只框裡面的數字：
 *   大盤頁　　加權指數／櫃買指數／台指期貨（電子盤）三塊小磚 → 框整塊
 *   貢獻排行　左右兩欄各五檔 → 框整格（股名＋代號＋點數）
 * cell 的中心落在哪一塊就回那一塊；不在任何一塊、或框得比一塊大很多（刻意框好幾檔）回 null。
 * what＝哪一塊（'加權指數'／'櫃買指數'／'台指期'／'排行'）。
 * 位置從標題字推（除以圖寬的固定距離，實測 1206 寬的截圖量的），不看長寬比。
 */
function blockAt(kind, words, width, height, cell) {
  if (!cell || (kind !== 'market' && kind !== 'market-contrib')) return null;
  const marks = marksOf(words, width);
  const cx = cell.x + cell.w / 2; const cy = centerY(cell);
  const blocks = [];
  const add = (what, x1, y1, x2, y2) => blocks.push({ what, x: x1 * width, y: y1, w: (x2 - x1) * width, h: y2 - y1 });
  // 三塊小磚的標題排在同一列：中間那塊的「櫃買」最好認（別處很少出現），再確認左邊同一列有「加權／指數」
  for (const mid of find(marks, ['櫃買', '買指'], width, 0.36, 0.64)) {
    if (!find(marks, ['加權', '權指', '指數'], width, 0, 0.33).some((m) => Math.abs(m.y - mid.y) < 0.03 * width)) continue;
    const top = mid.y - 0.057 * width; const bottom = mid.y + 0.177 * width;
    add('加權指數', 0.027, top, 0.347, bottom); add('櫃買指數', 0.347, top, 0.655, bottom); add('台指期', 0.655, top, 0.973, bottom);
    break;
  }
  if (kind === 'market-contrib') {
    const title = find(marks, ['貢獻'], width, 0.1, 0.32).sort((a, b) => a.y - b.y)[0];
    if (title) {
      for (let i = 0; i < 5; i++) {
        const top = title.y + (0.129 + 0.1543 * i) * width;
        add('排行', 0.087, top, 0.535, top + 0.1543 * width); add('排行', 0.535, top, 0.982, top + 0.1543 * width);
      }
    }
  }
  const hit = blocks.find((b) => inBox(b, cx, cy));
  if (!hit || cell.w * cell.h > 1.4 * hit.w * hit.h) return null;
  const x = Math.max(0, Math.round(hit.x)); const y = Math.max(0, Math.round(hit.y));
  const w = Math.min(width - x, Math.round(hit.w)); const h = Math.min(height - y, Math.round(hit.h));
  return h >= 0.6 * hit.h ? { what: hit.what, box: { x, y, w, h } } : null;
}

/**
 * 把 Claude 框的對齊到整塊（steps [{ cell, … }]，照旁白順序；回新的陣列）：
 *   貢獻排行的格子 → 一律框整格
 *   大盤小磚　　　 → 第一次講到那塊框整塊；後面的句子再細框裡面的數字就照 Claude 的
 *                  （檢查過的 1ntl：「再跌948點」整塊 →「收在40,092點」「跌幅2.31%」只框數字，都標 👍）
 */
function snapToBlocks(kind, words, width, height, steps) {
  const seen = new Set();
  return steps.map((st) => {
    const hit = blockAt(kind, words, width, height, st.cell);
    if (!hit) return st;
    if (hit.what !== '排行') {
      if (seen.has(hit.what)) return st;
      seen.add(hit.what);
    }
    return { ...st, cell: hit.box, source: 'block' };
  });
}


module.exports = { STOCK_PAGES, kindOf, isStockPage, pageText, marksOf, marksNear, toUnit, project, blockAt, snapToBlocks };
