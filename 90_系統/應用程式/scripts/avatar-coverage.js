'use strict';

/**
 * 大盤小報「分段產講者」（2026-12-14 使用者定案）：被動態小影片整片蓋住的時間不產 HeyGen。
 *
 * 這支只做純計算，不碰檔案也不呼叫 API：
 *   動態段落（字元範圍）＋每個字的秒數 → 哪些秒數一定要有講者（need）、哪些可以跳過（skips）。
 * run.js 在送 HeyGen 前用它切段（字幕時間來自 MiniMax 音檔），出片前再用它檢查一次（字幕來自成品
 * heygen.mp4、動態來自 motion.generated.json），對不上的段落補產。
 *
 * 為什麼只算動態小影片、不算截圖卡：
 *   動態 mp4 是整片不透明的畫面（MotionOverlay 直接貼上），蓋著的那段講者完全看不到。
 *   截圖卡（橫式 AppCardShots）的背景是「講者畫面本身模糊壓暗」—— 講者其實透得出來，
 *   不產的話那段背景會變成靜止畫面。2026-12-14 使用者定案「先只跳動態」，截圖卡照產。
 *
 * 要對齊的渲染端規則（改了那邊要回來改這裡）：
 *   ・MotionOverlay.tsx 的 Clip：進場淡入 0.3 秒、出場淡出 0.3 秒，toEnd 的那段尾端不淡出。
 *   ・motion-timeline.ts 的 resolveByCharIdx：times[start].start ～ times[end].end，解不出就不貼。
 *   ・render-motion.js 的 endsAtScriptTail：最後一個字往前 5 個字以內結束就算「做在結尾」。
 *
 * 安全原則：算錯只能「多產」，不能「少產」。所以跳過的範圍一律往內縮（淡入淡出 ＋ 接縫緩衝），
 * 秒數對齊影格時也往內取整。
 */

const FPS = 30;
/** MotionOverlay.tsx 的進出場淡化秒數 */
const MOTION_FADE_SEC = 0.3;
/**
 * 接縫緩衝：HeyGen 每一段開頭結尾的姿勢接不起來，接縫要藏在動態全亮的時間裡，
 * 而且離淡入淡出再遠一點（也吸收兩次轉字幕的時間差，見 missingParts）。
 */
const SEAM_PAD_SEC = 0.5;
/** 跳過的範圍少於這麼長就不跳：多一支 HeyGen 工作（排隊、頭尾）不划算 */
const MIN_SKIP_SEC = 3;
/** 每一段講者至少這麼長；太短的段往旁邊的跳過範圍借時間 */
const MIN_PART_SEC = 1.5;
/** 跟 render-motion.js 的 TAIL_TOLERANCE_CHARS 一致 */
const TAIL_TOLERANCE_CHARS = 5;
/** 出片前檢查時，接縫離淡入淡出至少留這麼多（2 格），避免影格取整後露出來 */
const VISIBLE_MARGIN_SEC = 2 / FPS;
/** 片尾：音檔與影片量到的長度會差一點點，已產段落離片尾這麼近就算有到底 */
const END_TOLERANCE_SEC = 0.25;

const round3 = (x) => Math.round(x * 1000) / 1000;
const ceilFrame = (sec) => Math.ceil(sec * FPS - 1e-6) / FPS;
const floorFrame = (sec) => Math.floor(sec * FPS + 1e-6) / FPS;

/** 跟 motion-timeline.ts 的 resolveByCharIdx 同一條規則 */
function resolveByCharIdx(times, startCharIdx, endCharIdx) {
  if (!Array.isArray(times) || !times.length) return null;
  if (!(startCharIdx >= 0) || !(endCharIdx < times.length)) return null;
  const s = times[startCharIdx];
  const e = times[endCharIdx];
  if (!s || !e || !(e.end > s.start)) return null;
  return { start: s.start, end: e.end };
}

/**
 * 動態段落 → 實際貼上去的秒數。
 * toEnd 有兩種來源：送 HeyGen 前還沒跑 render-motion，用同一條規則自己判斷（by: 'rule'）；
 * 出片前讀 motion.generated.json，照它寫的旗標（by: 'flag'）。
 */
function motionSpans(motions, times, audioEnd, { toEndBy = 'rule' } = {}) {
  const out = [];
  for (const m of motions || []) {
    const t = resolveByCharIdx(times, m.startCharIdx, m.endCharIdx);
    if (!t) continue;
    const tail = toEndBy === 'flag'
      ? !!m.toEnd
      : m.endCharIdx >= times.length - 1 - TAIL_TOLERANCE_CHARS;
    const toEnd = tail && audioEnd > t.end;
    out.push({ start: t.start, end: toEnd ? audioEnd : t.end, toEnd });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 動態全亮、而且離接縫夠遠（padSec）的範圍 → 可以不產講者 */
function skipRanges(spans, audioEnd, { padSec = SEAM_PAD_SEC, minSec = MIN_SKIP_SEC } = {}) {
  const raw = [];
  for (const s of spans) {
    const start = ceilFrame(s.start + MOTION_FADE_SEC + padSec);
    // 演到片尾的那段不淡出，也沒有下一段要接 —— 一路跳到最後
    const end = s.toEnd ? audioEnd : floorFrame(s.end - MOTION_FADE_SEC - padSec);
    if (end > start) raw.push({ start, end });
  }
  raw.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged.filter((r) => r.end - r.start >= minSec);
}

/** [0, audioEnd] 扣掉 skips */
function complement(skips, audioEnd) {
  const need = [];
  let at = 0;
  for (const s of skips) {
    if (s.start > at) need.push({ start: at, end: s.start });
    at = Math.max(at, s.end);
  }
  if (audioEnd > at) need.push({ start: at, end: audioEnd });
  return need;
}

/**
 * 主入口：要產哪幾段講者。
 * @returns {{ parts: {start,end}[], skips: {start,end}[], skippedSec: number }}
 *   parts 為空陣列以外的情況一定涵蓋所有看得到講者的時間；沒有可跳的就回一段 [0, audioEnd]。
 */
function planParts({ motions, times, audioEnd, toEndBy = 'rule' }) {
  if (!(audioEnd > 0)) return { parts: [], skips: [], skippedSec: 0 };
  let skips = skipRanges(motionSpans(motions, times, audioEnd, { toEndBy }), audioEnd);

  // 太短的講者段往相鄰的跳過範圍借時間；借完跳過範圍太短就整個不跳
  for (let guard = 0; guard < 20; guard++) {
    const parts = complement(skips, audioEnd);
    const short = parts.find((p) => p.end - p.start < MIN_PART_SEC);
    if (!short) break;
    const lack = MIN_PART_SEC - (short.end - short.start);
    const after = skips.find((s) => Math.abs(s.start - short.end) < 1e-6);
    const before = skips.find((s) => Math.abs(s.end - short.start) < 1e-6);
    if (after) after.start = ceilFrame(after.start + lack);
    else if (before) before.end = floorFrame(before.end - lack);
    else break;
    skips = skips.filter((s) => s.end - s.start >= MIN_SKIP_SEC);
  }

  const parts = complement(skips, audioEnd).map((p) => ({ start: round3(p.start), end: round3(p.end) }));
  skips = skips.map((s) => ({ start: round3(s.start), end: round3(s.end) }));
  const skippedSec = round3(skips.reduce((n, s) => n + (s.end - s.start), 0));
  return { parts, skips, skippedSec };
}

/**
 * 出片前檢查：觀眾看得到講者的時間（動態還沒全亮的時候），是不是都有真的講者。
 * have 是 heygen-coverage.json 記的已產段落。回傳要補產的段落，不缺就是空陣列。
 *
 * 只看「看得到的地方」，不拿 planParts 的段落直接比：那些段落含 0.5 秒接縫緩衝，還受最短秒數限制，
 * 兩次轉字幕（MiniMax 音檔 vs 成品 heygen.mp4）差零點幾秒就會對不上。2026-12-29 差 0.33 秒，
 * 缺的部分全被動態蓋住，卻把已經有的結尾 6 秒重產了一次。
 * 真的有缺才補，而且補 planParts 的整段：兩端都在動態全亮的時間裡，蓋回去看不出接縫。
 */
function missingParts({ motions, times, audioEnd, toEndBy = 'flag' }, have) {
  const spans = motionSpans(motions, times, audioEnd, { toEndBy });
  const visible = complement(skipRanges(spans, audioEnd, { padSec: VISIBLE_MARGIN_SEC, minSec: 0 }), audioEnd);
  const made = have
    .map((h) => ({ start: h.start, end: h.end >= audioEnd - END_TOLERANCE_SEC ? audioEnd : h.end }))
    .sort((a, b) => a.start - b.start);
  const gaps = [];
  for (const v of visible) {
    let at = v.start;
    for (const h of made) {
      if (h.end <= at) continue;
      if (h.start >= v.end) break;
      if (h.start > at) gaps.push({ start: at, end: h.start });
      at = h.end;
      if (at >= v.end) break;
    }
    if (at < v.end) gaps.push({ start: at, end: v.end });
  }
  // 已產段落的秒數記到小數三位，差不到半格的不是真的缺
  const real = gaps.filter((g) => g.end - g.start > 0.5 / FPS);
  return planParts({ motions, times, audioEnd, toEndBy }).parts
    .filter((p) => real.some((g) => g.start < p.end && g.end > p.start));
}

module.exports = {
  FPS,
  MOTION_FADE_SEC,
  SEAM_PAD_SEC,
  MIN_SKIP_SEC,
  MIN_PART_SEC,
  VISIBLE_MARGIN_SEC,
  END_TOLERANCE_SEC,
  resolveByCharIdx,
  motionSpans,
  skipRanges,
  planParts,
  missingParts,
};
