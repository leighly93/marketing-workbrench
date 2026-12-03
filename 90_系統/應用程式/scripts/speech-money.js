'use strict';

/**
 * 送配音前把「$金額」轉成中文數字＋元（**只動送 TTS 的那份，不動稿子、不動字幕**）。
 * 純邏輯，測試在 90_系統/測試/金額唸法.test.js。
 *
 * 2026-12-03 使用者：「總價值$13,467 不要唸美元，就順順念一萬三千四百六十七元」。
 * 稿子裡的 $ 是台幣價格的寫法，MiniMax 看到 $ 會唸「美元」，所以：
 *   $13,467 → 一萬三千四百六十七元
 *   NT$1,990／US$500／＄300 → 一樣只唸成「…元」
 *   $1.2萬 → 一點二萬元　　$2,000元 → 兩千元（後面已經有元／美元／塊就不再補）
 *
 * 位置跟 run.js 的 stripSpeechHyphens()／numFix() 同一個理由：TTS 走 cleanScript()／cleanSegmentText()，
 * 字幕走 script-utils.js 的 cleanBodyWithIndex() —— 在這裡轉，螢幕上照樣顯示「$13,467」。
 * scripts/tts-ab.js 也呼叫這支，試聽跟產線吃同一份清洗。
 */

const DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const SMALL_UNITS = ['', '十', '百', '千'];
const BIG_UNITS = ['', '萬', '億', '兆'];

// 0～9999 的一組；千、百位的 2 台灣口語唸「兩」（兩千、兩百），十位、個位唸「二」。
function groupToCn(n) {
  const s = String(n).padStart(4, '0');
  let out = '';
  let pendingZero = false;
  for (let i = 0; i < 4; i++) {
    const d = Number(s[i]);
    const unit = SMALL_UNITS[3 - i];
    if (d === 0) {
      if (out) pendingZero = true;
      continue;
    }
    if (pendingZero) { out += '零'; pendingZero = false; }
    out += (d === 2 && (unit === '千' || unit === '百') ? '兩' : DIGITS[d]) + unit;
  }
  return out;
}

/** 整數（字串，可含逗號）→ 中文唸法；超過兆的位數回 null（不轉，維持原文）。 */
function intToCn(raw) {
  const digits = String(raw).replace(/,/g, '').replace(/^0+(?=\d)/, '');
  if (!/^\d+$/.test(digits) || digits.length > 16) return null;
  if (/^0+$/.test(digits)) return '零';
  const groups = [];
  for (let end = digits.length; end > 0; end -= 4) groups.unshift(Number(digits.slice(Math.max(0, end - 4), end)));
  let out = '';
  let pendingZero = false;
  groups.forEach((g, idx) => {
    const big = BIG_UNITS[groups.length - 1 - idx];
    if (g === 0) {
      if (out) pendingZero = true;
      return;
    }
    // 上一組有字、這組不滿千（10,050 → 一萬零五十），或中間整組是 0（1,0000,0500 → 一億零五百）
    if (out && (pendingZero || g < 1000)) out += '零';
    pendingZero = false;
    // 整組剛好是 2 接萬／億 → 兩萬、兩億
    out += (g === 2 && big ? '兩' : groupToCn(g)) + big;
  });
  // 開頭的「一十」口語唸「十」：$15 → 十五元、$150,000 → 十五萬元
  out = out.replace(/^一十/, '十');
  // 只有一個 2 → 兩元
  if (out === '二') out = '兩';
  return out;
}

function decimalToCn(frac) {
  return String(frac).split('').map((d) => DIGITS[Number(d)]).join('');
}

const MONEY_RE = /(?:NT|US)?[$＄]\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([萬億])?(?=\s*(美元|元|塊)?)/g;

function moneyFix(text) {
  return String(text).replace(MONEY_RE, (m, int, frac, bigUnit, after) => {
    const intCn = intToCn(int);
    if (intCn === null) return m;
    // 小數點後面要接單位才有意義：$1.2萬。$0.5 也照唸「零點五元」
    const num = frac ? `${intCn === '兩' ? '二' : intCn}點${decimalToCn(frac)}` : intCn;
    return num + (bigUnit || '') + (after ? '' : '元');
  });
}

module.exports = { moneyFix, intToCn };
