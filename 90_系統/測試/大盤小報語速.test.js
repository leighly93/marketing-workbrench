'use strict';

// 大盤小報語速（2026-11-17 使用者定案）：MiniMax 直接講快 150%，HeyGen 照快速音檔對嘴，不再事後加速；
// 其他版型維持原速配音＋事後 125%。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applicationPath } = require('../paths');

const APP = applicationPath(path.resolve(__dirname, '../..'));
const src = fs.readFileSync(path.join(APP, 'run.js'), 'utf8');

test('MiniMax 語速：只有大盤小報 1.5，送進 voice_setting', () => {
  assert.match(src, /const MINIMAX_TTS_SPEED = TEMPLATE === "dapan" \? 1\.5 : 1\.0;/);
  assert.match(src, /voice_id: voiceId,\n\s+speed: MINIMAX_TTS_SPEED,/);
});

test('MiniMax 講快的講者影片一下載就蓋記號，統一加速會略過；其他版型照舊 125%', () => {
  // 2026-12-14 起大盤小報走 generateDapanAvatar()：整支產的那條下載完蓋記號，
  // 分段產的那條在組片時就把同一個記號寫進 metadata —— 兩條都不能漏，漏了 main() 會再加速 140%。
  assert.match(src, /await downloadVideo\(await heygenFromAudio\(audioBuffer, avatarId, title\), heygenPath\);\n\s+stampSpedByMinimax\(heygenPath\);/);
  assert.match(src, /comment: `\$\{SPED_TAG\}=minimax\$\{MINIMAX_TTS_SPEED\}`/, '分段產組回來的影片也要蓋同一個記號');
  assert.match(src, /-metadata comment="\$\{SPED_TAG\}=minimax\$\{MINIMAX_TTS_SPEED\}"/, '記號要用 alreadySpedUp 認得的 SPED_TAG');
  assert.match(src, /if \(MINIMAX_TTS_SPEED === 1\) return;/, '原速配音的版型不蓋記號');
  assert.match(src, /const SPEED_FACTOR = TEMPLATE === "dapan" \? 1\.4 : 1\.25;/);
});
