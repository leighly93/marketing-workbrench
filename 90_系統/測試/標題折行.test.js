'use strict';

// 右側大標題的排行與字級（2026-11-12 使用者：「標題字太小了！放大再放大但不要太超過」；
// 2026-12-15 使用者選「A＋B1」：照 Claude 排的行、整組放大，後備只在詞與詞之間折）。
// title-layout.ts 是 TypeScript，用 esbuild（Remotion 已帶）轉成 CommonJS 再測。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applicationPath } = require('../paths');

const APP = applicationPath(path.resolve(__dirname, '../..'));
const esbuild = require(require.resolve('esbuild', { paths: [APP] }));
const src = fs.readFileSync(path.join(APP, 'src/DapanXiaobao/title-layout.ts'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', esbuild.transformSync(src, { loader: 'ts', format: 'cjs' }).code)(mod, mod.exports);
const { splitTitle, layoutTitle, fallbackRows, validTitleLines, textEm, TITLE_LINE_EM } = mod.exports;
const splitter = require(path.join(APP, 'scripts/title-splitter'));

const OPTS = { maxWidthPx: 706, maxHeightPx: 430, maxSize: 100 };   // 跟 DapanLandscapeComposition.tsx 一致
const texts = (rows) => rows.map((r) => r.text);

test('照 Claude 排的行；整組同一個字級，取「上限 100、最寬那行塞得下、行數塞得下高度」最小的', () => {
  const title = '台股創新高\n為什麼跌的股票反而比較多';
  const lines = [{ text: '台股創新高', group: 0 }, { text: '為什麼跌的股票', group: 1 }, { text: '反而比較多', group: 1 }];
  const r = layoutTitle(title, lines, OPTS);
  assert.equal(r.byClaude, true);
  assert.deepEqual(r.rows, lines);
  assert.equal(r.fontSize, Math.min(100, Math.floor(706 / (7 * 1.08)), Math.floor(430 / (3 * 1.3))));   // 93

  // 短標題放到上限；四行受高度限制
  assert.equal(layoutTitle('滿場綠油油\n錢跑去哪?', [{ text: '滿場綠油油', group: 0 }, { text: '錢跑去哪?', group: 1 }], OPTS).fontSize, 100);
  const four = layoutTitle('一週跌掉10%，138檔跌停\n外資期貨空單卻在減少？', [
    { text: '一週跌掉10%', group: 0 }, { text: '138檔跌停', group: 0 }, { text: '外資期貨空單', group: 1 }, { text: '卻在減少？', group: 1 },
  ], OPTS);
  assert.equal(four.fontSize, Math.floor(430 / (4 * 1.3)));   // 82（重出 ql53 原本 65px）
});

test('Claude 的行對不上這支的標題（別支的、改過稿）或格式不對 → 不用，走後備', () => {
  const title = '下週有機會\n突破五萬點嗎？';
  assert.equal(validTitleLines([{ text: '滿場綠油油', group: 0 }, { text: '錢跑去哪?', group: 1 }], title), null);
  assert.equal(validTitleLines('不是陣列', title), null);
  assert.equal(validTitleLines(Array(5).fill({ text: '下', group: 0 }), title), null);
  // 行尾逗號畫面上不留，但不算改字
  assert.ok(validTitleLines([{ text: '反彈買盤擴散，', group: 0 }, { text: '小心追高陷阱！', group: 1 }], '反彈買盤擴散，\n小心追高陷阱！'));
  const r = layoutTitle(title, [{ text: '滿場綠油油', group: 0 }], OPTS);
  assert.equal(r.byClaude, false);
  assert.deepEqual(texts(r.rows), ['下週有機會', '突破五萬點嗎？']);
  assert.equal(r.fontSize, Math.floor(706 / (7 * 1.08)));   // 「突破五萬點嗎？」7 字塞滿寬 → 93
});

test('後備：太長的句子只在詞與詞之間折（不再切出「股／票」「漲多／久」）', () => {
  for (const [title, bad] of [
    ['台股創新高\n為什麼跌的股票反而比較多', /股$/],
    ['台股創高48601點\n決定還能漲多久的是這個數字', /多$/],
  ]) {
    const rows = fallbackRows(title);
    assert.equal(rows.map((r) => r.text).join(''), title.replace('\n', ''));
    assert.ok(rows.every((r) => !bad.test(r.text)), JSON.stringify(rows));
    assert.ok(rows.length <= 4);
  }
});

test('後備：一行長標題在標點拆白黃，放不下的再折；字比以前的 59px 大', () => {
  const r = layoutTitle('只差 80 點！台股收盤險守「修正線」，\n明天這個價位一定要看', null, OPTS);
  assert.ok(r.rows.length <= 4);
  assert.ok(r.rows.every((row) => textEm(row.text) <= TITLE_LINE_EM + 2.5), JSON.stringify(r.rows));
  assert.ok(r.fontSize > 59, `字級 ${r.fontSize}`);
  assert.ok(r.rows.some((row) => row.text === '「修正線」' || row.text.endsWith('「修正線」')), JSON.stringify(r.rows));
  assert.ok(r.rows.every((row) => !row.text.endsWith('險')), '切在開括號前，不切在「險守」中間');
  assert.equal(r.rows[0].group, 0);
  assert.equal(r.rows.at(-1).group, 1);
});

test('後備：不切在數字中間、不讓括號落單；三段以上的稿件標題第一段白、其餘黃', () => {
  const rows = fallbackRows('外資連三天賣超2,548億投信反手大買');
  assert.ok(rows.length >= 2);
  assert.equal(texts(rows).join(''), '外資連三天賣超2,548億投信反手大買');
  assert.ok(rows.every((r) => !/2,5$|^48/.test(r.text)), JSON.stringify(rows));
  const three = fallbackRows('法人全面轉賣\n連假前獲利了結\n還是營收不如預期？').map((r) => r.group);
  assert.equal(three[0], 0);
  assert.ok(three.slice(1).every((g) => g === 1), JSON.stringify(three));
});

test('一行標題拆兩句時，數字裡的逗號不是切點', () => {
  assert.deepEqual(splitTitle('暴漲近2,000點但這3個訊號還沒到位，明天要看'), ['暴漲近2,000點但這3個訊號還沒到位', '明天要看']);
});

test('title-splitter.js 跟 title-layout.ts 的字寬估算與每行上限一致', () => {
  assert.equal(splitter.LINE_EM, TITLE_LINE_EM);
  for (const t of ['外資空單來到97,582口', '盤中翻紅尾盤跌掉 800 點', '870億?!', '台股站上47,000點']) {
    assert.equal(splitter.textEm(t), textEm(t), t);
  }
});
