'use strict';

/**
 * 檢查 Claude 排的配圖（2026-11-17 使用者定案「Start 1 and 2」）—— 純邏輯，測試在 90_系統/測試/檢查配圖.test.js。
 *
 * 現在大盤小報是 Claude 排好就直接出片，中間沒人改，所以「AI 原本怎麼排 vs 人改成什麼」的修正紀錄
 * 與人工框選記憶庫都不再長東西。這裡補兩條管道：
 *   ① 每支 Claude 排的計畫都寫進 claude-plans.jsonl；重新出片寫了「給 Claude 的指示」→ 修正紀錄記一筆「Claude指示」
 *   ② 成品頁「檢查配圖」：每段標 👍／配錯圖／框錯位置／不該放截圖／其他 → 修正紀錄記「Claude排錯」，
 *      拖過的正確框學進記憶庫；「照修正重新出片」時改過的段落鎖住照人的（claude-fixed.json），其他再給 Claude 排。
 */

const VERDICTS = {
  ok: '沒問題',
  wrongPlace: '放錯句子',
  wrongImage: '配錯圖',
  wrongBox: '框錯位置',
  noShot: '不該放截圖',
  other: '其他',
};

const box = (x) => (x && x.w > 0 && x.h > 0
  ? { x: Math.round(x.x), y: Math.round(x.y), w: Math.round(x.w), h: Math.round(x.h) } : null);

/** 計畫的一列（buildPlanView 的 rows）→ 給紀錄看的精簡版 */
function rowSummary(r) {
  return {
    src: r.src, phrase: r.phrase || '', startCharIdx: r.startCharIdx, endCharIdx: r.endCharIdx,
    region: box(r.region), cell: box(r.cell),
  };
}

/** 稿件字元（auto-shot --sentences 的 chars）→ 字元範圍的文字 */
function textOf(chars, a, b) {
  return !Array.isArray(chars) || !chars.length || a == null || b == null ? ''
    : chars.slice(Math.min(a, b), Math.max(a, b) + 1).map((c) => c.c).join('');
}

/** 計畫列補上「那一段旁白」（Claude 排的計畫 _phrase 常是空的）；另外附前後文給編輯器顯示放在哪句話 */
function withPhrases(rows, chars) {
  return (rows || []).map((r) => ({
    ...r,
    phrase: r.phrase || textOf(chars, r.startCharIdx, r.endCharIdx),
    before: textOf(chars, Math.max(0, r.startCharIdx - 18), r.startCharIdx - 1),
    after: textOf(chars, r.endCharIdx + 1, r.endCharIdx + 18),
  }));
}

/** claude-annotations.json 的 shots → 精簡版（字元範圍換成文字） */
function shotsSummary(shots, chars) {
  const textOf = (a, b) => (!Array.isArray(chars) || !chars.length || a == null || b == null ? ''
    : chars.slice(a, b + 1).map((c) => c.c).join(''));
  return (shots || []).filter((s) => s && s.src).map((s) => ({
    src: s.src, title: s.title || '', phrase: textOf(s.startCharIdx, s.endCharIdx),
    startCharIdx: s.startCharIdx, endCharIdx: s.endCharIdx, region: box(s.region), cell: box(s.cell),
    why: (s._claude && (s._claude.cellWhy || s._claude.why)) || '',
  }));
}

/**
 * 前台送來的檢查結果 → 乾淨的 items（丟掉不認得的 verdict、對不到列的 i、壞掉的框）。
 * rows：planView.rows；images：可以換的圖（planView.images）
 */
function normalizeItems(items, rows, images, chars) {
  const n = Array.isArray(chars) ? chars.length : 0;
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !Object.hasOwn(VERDICTS, it.verdict)) continue;
    const row = rows.find((r) => r.i === it.i);
    if (!row) continue;
    const src = it.src && (images || []).includes(it.src) ? it.src : row.src;
    // 沒開編輯器（沒送 src／框）＝只說錯、框照 Claude 原本的；開過編輯器才以送來的為準（null＝刻意拿掉）
    const edited = ['src', 'region', 'cell'].some((k) => Object.hasOwn(it, k));
    out.push({
      i: row.i,
      verdict: it.verdict,
      note: typeof it.note === 'string' ? it.note.trim().slice(0, 300) : '',
      src,
      region: edited ? box(it.region) : box(row.region),
      cell: edited ? box(it.cell) : box(row.cell),
      imgW: Number(it.imgW) > 0 ? Math.round(it.imgW) : row.imageWidth || null,
      imgH: Number(it.imgH) > 0 ? Math.round(it.imgH) : row.imageHeight || null,
      // 人改過的位置（2026-11-17「放錯句子」）：不合理的範圍一律回到 Claude 原本的
      ...rangeOf(it, row, n),
    });
  }
  return out;
}

/**
 * 沒用到的截圖（2026-11-17 使用者：「包含我丟了但是沒用到的圖也要顯示在這邊」）。
 *   verdict 'missing'＝應該要用，帶人選的位置（字元範圍）與可選的框；'unused'＝不用沒關係。
 * 只收這支有、而且 Claude 沒用到的圖；位置要在稿件範圍內。
 */
function normalizeExtras(extras, images, rows, chars) {
  const used = new Set((rows || []).map((r) => r.src));
  const n = Array.isArray(chars) ? chars.length : 0;
  const out = [];
  const seen = new Set();
  for (const x of Array.isArray(extras) ? extras : []) {
    if (!x || !(images || []).includes(x.src) || used.has(x.src) || seen.has(x.src)) continue;
    if (x.verdict !== 'missing' && x.verdict !== 'unused') continue;
    seen.add(x.src);
    const note = typeof x.note === 'string' ? x.note.trim().slice(0, 300) : '';
    if (x.verdict === 'unused') { out.push({ src: x.src, verdict: 'unused', note }); continue; }
    const a = Math.round(Number(x.startCharIdx)); const b = Math.round(Number(x.endCharIdx));
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < a || (n && b >= n)) continue;
    out.push({ src: x.src, verdict: 'missing', note, startCharIdx: a, endCharIdx: b,
      region: box(x.region), cell: box(x.cell),
      imgW: Number(x.imgW) > 0 ? Math.round(x.imgW) : null, imgH: Number(x.imgH) > 0 ? Math.round(x.imgH) : null });
  }
  return out;
}

function rangeOf(it, row, n) {
  const a = Math.round(Number(it.startCharIdx)); const b = Math.round(Number(it.endCharIdx));
  const ok = it.startCharIdx != null && it.endCharIdx != null && Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= a && (!n || b < n);
  return ok ? { startCharIdx: a, endCharIdx: b } : { startCharIdx: row.startCharIdx, endCharIdx: row.endCharIdx };
}

const moved = (it, row) => it.startCharIdx !== row.startCharIdx || it.endCharIdx !== row.endCharIdx;

/** 這一項跟 Claude 原本的有沒有實質不同（有改圖、改框或改位置才算「人給了正確答案」） */
function hasFix(it, row) {
  return moved(it, row) || it.src !== row.src || JSON.stringify(it.cell) !== JSON.stringify(box(row.cell))
    || JSON.stringify(it.region) !== JSON.stringify(box(row.region));
}

const sig = (it) => JSON.stringify([it.i, it.verdict, it.note, it.src, it.region, it.cell, it.startCharIdx, it.endCharIdx]);

/**
 * 修正紀錄的列（type「Claude排錯」）。logged＝這支已經寫過的簽章，同一個判斷重送不重記。
 * 回傳 { rows, sigs }
 */
function correctionRows(items, rows, logged = [], extras = [], chars = []) {
  const done = new Set(logged);
  const out = [];
  const sigs = [];
  for (const x of extras) {
    if (x.verdict !== 'missing') continue;
    const s = JSON.stringify(['extra', x.src, x.startCharIdx, x.endCharIdx, x.note, x.region, x.cell]);
    if (done.has(s)) continue;
    out.push({
      type: 'Claude排錯', kind: '漏用這張圖', phrase: textOf(chars, x.startCharIdx, x.endCharIdx),
      from: '（Claude 沒用到）', to: x.src, autoCell: null, autoRegion: null,
      manualCell: x.cell, manualRegion: x.region, size: x.imgW && x.imgH ? { w: x.imgW, h: x.imgH } : null,
      autoWhy: 'Claude 沒用到這張圖；人指定放在這句', reason: { tags: ['漏用這張圖'], note: x.note || '' },
    });
    sigs.push(s);
  }
  for (const it of items) {
    if (it.verdict === 'ok') continue;
    const s = sig(it);
    if (done.has(s)) continue;
    const row = rows.find((r) => r.i === it.i);
    const fixed = hasFix(it, row);
    const mv = moved(it, row);
    out.push({
      ...(mv ? { manualPhrase: textOf(chars, it.startCharIdx, it.endCharIdx), manualRange: [it.startCharIdx, it.endCharIdx],
        autoRange: [row.startCharIdx, row.endCharIdx] } : {}),
      type: 'Claude排錯',
      kind: VERDICTS[it.verdict],
      phrase: row.phrase || '',
      from: row.src,
      to: it.verdict === 'noShot' ? '（不放截圖）' : it.src,
      autoCell: box(row.cell), autoRegion: box(row.region),
      manualCell: it.verdict === 'noShot' ? null : it.cell,
      manualRegion: it.verdict === 'noShot' ? null : it.region,
      size: row.imageWidth && row.imageHeight ? { w: row.imageWidth, h: row.imageHeight } : null,
      autoWhy: `Claude 排的；人標「${VERDICTS[it.verdict]}」` + (mv ? '，位置改到別句' : '')
        + (it.verdict !== 'noShot' && it.verdict !== 'other' && !fixed ? '（沒給正確答案）' : ''),
      reason: it.note ? { tags: [VERDICTS[it.verdict]], note: it.note } : { tags: [VERDICTS[it.verdict]], note: '' },
    });
    sigs.push(s);
  }
  return { rows: out, sigs };
}

/** 要學進記憶庫的：有框、有改過的（跟 learnFromEdits 給 shot-memory.learn 的同一個形狀） */
function memoryItems(items, rows, extras = [], chars = []) {
  const fromExtras = extras.filter((x) => x.verdict === 'missing' && x.cell).map((x) => ({
    src: x.src, cell: x.cell, region: x.region, imgW: x.imgW, imgH: x.imgH,
    phrase: textOf(chars, x.startCharIdx, x.endCharIdx), startCharIdx: x.startCharIdx }));
  return fromExtras.concat(items
    .filter((it) => (it.verdict === 'wrongImage' || it.verdict === 'wrongBox' || it.verdict === 'wrongPlace' || it.verdict === 'other')
      && it.cell && hasFix(it, rows.find((r) => r.i === it.i)))
    .map((it) => {
      const row = rows.find((r) => r.i === it.i);
      return { src: it.src, cell: it.cell, region: it.region, imgW: it.imgW, imgH: it.imgH,
        phrase: moved(it, row) ? textOf(chars, it.startCharIdx, it.endCharIdx) : row.phrase || '', startCharIdx: it.startCharIdx };
    }));
}

/**
 * 「照修正重新出片」要鎖住的東西 → input/claude-fixed.json（claude-shot-plan.js 讀）：
 *   fixed   有框或有裁切：整段照人的，不給 Claude 排
 *   hints   只換了圖、沒畫框：那張圖一定配在這幾句（框交給 Claude）
 *   noShot  這幾句不放截圖
 * lockRest（2026-12-21 使用者：「只有標了的格子要依照我的修改建議重排」）：
 *   沒標、或標 👍 的列照上一支原樣鎖住（fixed 裡 keep: true，同一張圖、同樣裁切與框、同一句）；
 *   open   只說錯、沒給答案的列的位置 —— Claude 只能在這裡（與 hints 的位置）放圖
 *   freed  放錯句子／配錯圖又沒給答案的那張圖 —— Claude 可以把它改放到別句
 */
function fixedPlan(items, rows, extras = [], { lockRest = false } = {}) {
  const fixed = []; const hints = []; const noShot = [];
  for (const x of extras) {
    if (x.verdict !== 'missing') continue;
    const range = { startCharIdx: x.startCharIdx, endCharIdx: x.endCharIdx };
    if (x.cell || x.region) fixed.push({ ...range, src: x.src, region: x.region, cell: x.cell, imgW: x.imgW, imgH: x.imgH });
    else hints.push({ ...range, src: x.src });
  }
  for (const it of items) {
    if (it.verdict === 'ok') continue;
    const row = rows.find((r) => r.i === it.i);
    if (it.verdict === 'noShot') { noShot.push({ startCharIdx: row.startCharIdx, endCharIdx: row.endCharIdx }); continue; }
    const range = { startCharIdx: it.startCharIdx, endCharIdx: it.endCharIdx };
    if (!hasFix(it, row)) continue;          // 只說錯、沒給答案 → 交給 Claude 重排（指示另外寫）
    if (it.cell || it.region) {
      fixed.push({ ...range, src: it.src, region: it.region, cell: it.cell, imgW: it.imgW, imgH: it.imgH });
    } else {
      hints.push({ ...range, src: it.src });
    }
  }
  if (!lockRest) return { fixed, hints, noShot };
  const open = []; const freed = [];
  const flagged = new Set();
  for (const it of items) {
    if (it.verdict === 'ok') continue;
    flagged.add(it.i);
    const row = rows.find((r) => r.i === it.i);
    if (!row || it.verdict === 'noShot' || hasFix(it, row)) continue;
    open.push({ startCharIdx: row.startCharIdx, endCharIdx: row.endCharIdx });
    if ((it.verdict === 'wrongPlace' || it.verdict === 'wrongImage') && row.src && !freed.includes(row.src)) freed.push(row.src);
  }
  for (const row of rows) {
    if (flagged.has(row.i) || !row.src) continue;
    fixed.push({ startCharIdx: row.startCharIdx, endCharIdx: row.endCharIdx, src: row.src,
      region: box(row.region), cell: box(row.cell), imgW: row.imageWidth || null, imgH: row.imageHeight || null, keep: true });
  }
  return { fixed, hints, noShot, lockRest: true, open, freed };
}

/**
 * 照修正重新出片時 Claude 排的段落只留在允許的位置（純函式，claude-shot-plan.js 用）：
 *   freed 裡的圖（人說放錯句子／配錯圖、沒給答案）→ 照 Claude 的位置；
 *   其他 → 只留跟 open／hints 重疊的部分，超出的句子裁掉；完全沒重疊就不要。
 */
function keepInOpen(segments, fx, log = console.log) {
  const allowed = [...(fx.open || []), ...(fx.hints || [])];
  const freed = new Set(fx.freed || []);
  const out = [];
  for (const s of segments) {
    if (freed.has(s.src)) { out.push(s); continue; }
    const hits = allowed.filter((r) => r.endCharIdx >= s.startCharIdx && r.startCharIdx <= s.endCharIdx);
    if (!hits.length) { log(`（${s.src} 原本要配在字 ${s.startCharIdx}–${s.endCharIdx}，這裡你沒標要改，照上一支不動）`); continue; }
    const a = Math.max(s.startCharIdx, Math.min(...hits.map((h) => h.startCharIdx)));
    const b = Math.min(s.endCharIdx, Math.max(...hits.map((h) => h.endCharIdx)));
    out.push({ ...s, startCharIdx: a, endCharIdx: b });
  }
  return out;
}

/** 只說錯、沒給正確答案的段落 → 自動補一句給 Claude 的指示 */
function autoNote(items, rows) {
  const lines = [];
  for (const it of items) {
    if (it.verdict === 'ok' || it.verdict === 'noShot') continue;
    const row = rows.find((r) => r.i === it.i);
    if (hasFix(it, row) && it.verdict !== 'other') continue;
    const p = (row.phrase || '').slice(0, 24);
    lines.push(`「${p}」上次${VERDICTS[it.verdict]}${it.note ? `：${it.note}` : ''}`);
  }
  return lines.join('；');
}

module.exports = {
  VERDICTS, textOf, withPhrases, rowSummary, shotsSummary, normalizeItems, normalizeExtras, correctionRows, memoryItems, fixedPlan, keepInOpen, autoNote, hasFix };
