'use strict';

// $金額送配音前唸成「…元」，不唸美元（2026-12-03）。只動送 TTS 的那份，字幕照原文。

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { applicationPath } = require('../paths');

const APP = applicationPath(path.resolve(__dirname, '../..'));
const { moneyFix, intToCn } = require(path.join(APP, 'scripts/speech-money'));

test('使用者的例子：總價值$13,467 → 一萬三千四百六十七元', () => {
  assert.equal(moneyFix('總價值$13,467'), '總價值一萬三千四百六十七元');
});

test('零與口語唸法', () => {
  const cases = {
    0: '零', 2: '兩', 10: '十', 15: '十五', 22: '二十二', 110: '一百一十', 200: '兩百',
    1005: '一千零五', 1050: '一千零五十', 2000: '兩千', 10050: '一萬零五十', 20000: '兩萬',
    100010: '十萬零一十', 150000: '十五萬', 1000000: '一百萬', 1005000: '一百萬五千',
    1000500: '一百萬零五百', 100000500: '一億零五百', 220000: '二十二萬',
  };
  for (const [n, cn] of Object.entries(cases)) assert.equal(intToCn(n), cn, String(n));
});

test('NT$／US$／全形＄都唸成元，後面已有元或萬就不重複', () => {
  assert.equal(moneyFix('只要NT$1,990'), '只要一千九百九十元');
  assert.equal(moneyFix('US$500'), '五百元');
  assert.equal(moneyFix('＄300'), '三百元');
  assert.equal(moneyFix('$2,000元'), '兩千元');
  assert.equal(moneyFix('$1.2萬'), '一點二萬元');
  assert.equal(moneyFix('$ 99，現省$1,000！'), '九十九元，現省一千元！');
});

test('沒有 $ 的數字不動', () => {
  const s = '指數 45,832 點，營收98.22億元，2026年';
  assert.equal(moneyFix(s), s);
});
