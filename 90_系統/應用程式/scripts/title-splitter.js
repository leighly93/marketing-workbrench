'use strict';

/**
 * 大盤小報標題排行的純邏輯 —— 不碰檔案、不呼叫服務，測試在 90_系統/測試/標題拆行.test.js。
 *
 * 2026-11-12 使用者定案：「建立工作那標題改一行就好，之後給 Claude 自己辨識」→ Claude 決定白字、黃字從哪裡分。
 * 2026-12-15 使用者看完比較圖選「A＋B1」：Claude 連**畫面上的每一行**也一起排（以前只分白黃，
 *   太長的那句由渲染端從中間硬切，會切出「為什麼跌的股／票」「愛普逆／勢飆」）；渲染端照這些行整組放大。
 *
 * 白字在上（事件或數字）、黃字在下（問句、轉折或結論，比較搶眼），配色在 DapanLandscapeComposition.tsx。
 * 稿件標題只有一行 → Claude 決定白黃怎麼分＋各排幾行；使用者自己打成兩行以上 → 白黃照使用者的（第一行白、
 * 其餘黃），Claude 只決定各自怎麼折行，而且每行都放得下就不問 Claude。
 * Claude 只能決定**從哪裡切**，不能改字：接起來（去掉空白）一定要等於原標題，不然不採用，
 * 交給渲染端的後備（title-layout.ts：標點拆白黃，太長的在詞與詞之間折）。
 */

const SYSTEM_PROMPT = '你是財經短影音的標題排版助手。只輸出 JSON，不要說明文字，不要 markdown 圍欄。';

/**
 * 一行放得下多少字寬（em）：面板寬 706px ÷（基準字級 74px × 斜體描邊 1.08）≈ 8.8。
 * 跟 title-layout.ts 的 TITLE_LINE_EM 同一個值；改面板寬或基準字級兩邊要一起改。
 */
const LINE_EM = 8.8;
/** 整個標題最多幾行：面板從標題頂端到底部波浪約 340px，四行 65px 是能接受的下限 */
const MAX_LINES = 4;

/** 字寬估算，跟 title-layout.ts 的 textEm 同一套：中文／全形 1em、英數 0.62em、空白 0.3em */
function textEm(text) {
  let w = 0;
  for (const ch of String(text || '')) {
    if (/\s/.test(ch)) w += 0.3;
    else if (/[\u0000-ÿ]/.test(ch)) w += 0.62;
    else w += 1;
  }
  return w;
}

const squash = (s) => String(s || '').replace(/\s+/g, '');

/** 稿件標題段的每一行（去掉空行） */
function groupsOf(title) {
  return String(title || '').split('\n').map((l) => l.trim()).filter(Boolean);
}

/**
 * 要不要問 Claude：只有一行（要分白黃）→ 要；使用者自己分好行，但有一行放不下 → 要（只問怎麼折）；
 * 每行都放得下 → 不用，照原樣。
 */
function needsClaude(title) {
  const groups = groupsOf(title);
  if (!groups.length) return false;
  if (groups.length === 1) return true;
  return groups.some((g) => textEm(g) > LINE_EM);
}

function buildPrompt(title) {
  const groups = groupsOf(title);
  const fixed = groups.length > 1;
  const whole = fixed ? groups.join('') : groups[0] || '';
  return [
    `這是一支台股短影音的標題：「${whole}」`,
    '影片右側面板會把標題排成幾行大字：上面是白字（事件或數字），下面是黃字（重點：問句、轉折或結論，比較搶眼）。',
    fixed
      ? `白字固定是「${groups[0]}」，黃字固定是「${groups.slice(1).join('')}」（使用者自己分好的，不能挪字），只要決定白字、黃字各自怎麼排成行。`
      : '請決定：(1) 從哪裡分成白字和黃字：前半是事件或數字，後半是問句、轉折或結論；(2) 白字、黃字各自怎麼排成行。',
    '規則：',
    '1. **一個字都不能改、不能增刪**，只決定切點；標點留在原本的位置。',
    `2. 每行最多 8 個字（英文字母、數字大約兩個算一個字，標點算一個字）。`,
    `3. 整個標題最多 ${MAX_LINES} 行；能排 2～3 行就不要排 ${MAX_LINES} 行。行數越少、每行越短，畫面上的字就越大。`,
    '4. 只切在詞與詞之間：不要把一個詞拆成兩半（「股票」「逆勢」「期貨」），不要把數字和單位拆開（「800 點」「2,000點」「97,582口」），不要讓括號、引號落單。',
    '5. 優先切在標點後面或語意停頓的地方，每一行讀起來是完整的一小段。',
    '例：「盤中翻紅尾盤跌掉 800 點發生什麼事?」→ {"white":["盤中翻紅","尾盤跌掉 800 點"],"yellow":["發生什麼事?"]}',
    '例：「台股創新高，為什麼跌的股票反而比較多」→ {"white":["台股創新高，"],"yellow":["為什麼跌的股票","反而比較多"]}',
    '只輸出 JSON：{"white":["白字第一行"],"yellow":["黃字第一行","黃字第二行"]}',
  ].join('\n');
}

/**
 * 把切好的每一行對回原標題，取回原本的字（含行內空白，例如「800 點」中間那格）。
 * 行與行之間的空白、換行丟掉；有一個字對不上就回 null。
 */
function sliceOriginal(original, lines) {
  const chars = [...String(original || '')];
  let i = 0;
  const out = [];
  for (const line of lines) {
    const need = [...squash(line)];
    if (!need.length) return null;
    while (i < chars.length && /\s/.test(chars[i])) i++;
    const start = i;
    let k = 0;
    while (k < need.length) {
      if (i >= chars.length) return null;
      if (/\s/.test(chars[i])) { i++; continue; }
      if (chars[i] !== need[k]) return null;
      i++; k++;
    }
    out.push(chars.slice(start, i).join('').replace(/\s*\n\s*/g, '').trim());
  }
  if (chars.slice(i).join('').trim()) return null;
  return out;
}

/**
 * 解析並驗證 Claude 的回覆；不符合回 null。
 * 合格：白、黃各至少一行、合計不超過 MAX_LINES、沒有空行、接起來跟原標題一字不差（空白不計）；
 * 使用者自己分好行時，白字要剛好是第一行、黃字剛好是其餘。
 * 回傳 { white, yellow, whiteText, yellowText }：每行與兩段文字都取自原標題（保留原本的空白）。
 */
function parseReply(text, title) {
  return checkLines(require('./cell-picker').lastJsonObject(text), title);
}

/** parseReply 的驗證本體（已經是物件）。parse-dapan-script.js 經 applySaved 用它，不必載入 cell-picker */
function checkLines(o, title) {
  if (!o || !Array.isArray(o.white) || !Array.isArray(o.yellow)) return null;
  const white = o.white.map((l) => String(l || '').trim());
  const yellow = o.yellow.map((l) => String(l || '').trim());
  if (!white.length || !yellow.length || white.length + yellow.length > MAX_LINES) return null;
  if ([...white, ...yellow].some((l) => !l)) return null;
  const groups = groupsOf(title);
  if (!groups.length) return null;
  if (groups.length > 1) {
    const yellowSrc = groups.slice(1).join('\n');
    const w = sliceOriginal(groups[0], white);
    const y = sliceOriginal(yellowSrc, yellow);
    if (!w || !y) return null;
    return { white: w, yellow: y, whiteText: groups[0], yellowText: yellowSrc };
  }
  const lines = sliceOriginal(groups[0], [...white, ...yellow]);
  const halves = sliceOriginal(groups[0], [white.join(''), yellow.join('')]);
  if (!lines || !halves) return null;
  return { white: lines.slice(0, white.length), yellow: lines.slice(white.length), whiteText: halves[0], yellowText: halves[1] };
}

/**
 * parse-dapan-script.js 用：稿件標題 ＋ claude-title.json 的內容 → 寫進 video-meta 的 titleText 與 titleLines。
 * saved 對不上這支的標題（上一支留下的、或改過稿）就不用：titleText 照稿件、titleLines 為 null（渲染端走後備）。
 * titleLines：[{ text, group }]，group 0 白、1 黃，一個元素就是畫面上的一行。
 */
function applySaved(scriptTitle, saved) {
  const title = String(scriptTitle || '').trim();
  const none = { titleText: title, titleLines: null };
  if (!title || !saved || typeof saved !== 'object') return none;
  if (squash(saved.title) !== squash(title)) return none;
  const r = checkLines({ white: saved.white, yellow: saved.yellow }, title);
  if (!r) return none;
  return {
    titleText: groupsOf(title).length > 1 ? title : `${r.whiteText}\n${r.yellowText}`,
    titleLines: [...r.white.map((text) => ({ text, group: 0 })), ...r.yellow.map((text) => ({ text, group: 1 }))],
  };
}

module.exports = {
  SYSTEM_PROMPT, LINE_EM, MAX_LINES,
  textEm, groupsOf, needsClaude, buildPrompt, sliceOriginal, parseReply, applySaved,
};
