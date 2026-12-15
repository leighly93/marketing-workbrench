'use strict';

// 大盤小報標題排行（2026-11-12 使用者：「建立工作那標題改一行就好，之後給 Claude 自己辨識」；
// 2026-12-15 使用者選「A＋B1」：畫面上的每一行也由 Claude 排）。
// 不呼叫真的 claude：claude-title.js 用 CLAUDE_BIN 換成假的腳本。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { applicationPath } = require('../paths');

const ROOT = path.resolve(__dirname, '../..');
const APP = applicationPath(ROOT);
const splitter = require(path.join(APP, 'scripts/title-splitter'));

const TITLE = '盤中翻紅尾盤跌掉 800 點發生什麼事?';
const GOOD = '{"white":["盤中翻紅","尾盤跌掉 800 點"],"yellow":["發生什麼事?"]}';

test('回覆：白黃各至少一行、最多 4 行、一字不差（空白不計），字取自原標題', () => {
  assert.deepEqual(splitter.parseReply(GOOD, TITLE), {
    white: ['盤中翻紅', '尾盤跌掉 800 點'], yellow: ['發生什麼事?'],
    whiteText: '盤中翻紅尾盤跌掉 800 點', yellowText: '發生什麼事?',
  });
  // Claude 把空白吃掉也沒關係：取回原標題的字（「800 點」中間那格還在）
  assert.deepEqual(splitter.parseReply('{"white":["盤中翻紅","尾盤跌掉800點"],"yellow":["發生什麼事?"]}', TITLE).white,
    ['盤中翻紅', '尾盤跌掉 800 點']);
  assert.equal(splitter.parseReply('{"white":["盤中翻紅尾盤大跌 800 點"],"yellow":["發生什麼事?"]}', TITLE), null, '改了字');
  assert.equal(splitter.parseReply('{"white":["盤中翻紅尾盤跌掉 800 點發生什麼事?"],"yellow":[]}', TITLE), null, '沒有黃字');
  assert.equal(splitter.parseReply('{"white":["盤中","翻紅","尾盤"],"yellow":["跌掉 800 點","發生什麼事?"]}', TITLE), null, '5 行');
  assert.equal(splitter.parseReply('{"white":["盤中翻紅尾盤跌掉 800 點",""],"yellow":["發生什麼事?"]}', TITLE), null, '空行');
  assert.equal(splitter.parseReply('{"lines":["盤中翻紅尾盤跌掉 800 點","發生什麼事?"]}', TITLE), null, '舊格式');
  assert.equal(splitter.parseReply('不是 JSON', TITLE), null);
});

test('使用者自己打兩行：白黃照使用者的，Claude 只能折行、不能挪字', () => {
  const t = '台股創新高\n為什麼跌的股票反而比較多';
  assert.deepEqual(splitter.parseReply('{"white":["台股創新高"],"yellow":["為什麼跌的股票","反而比較多"]}', t), {
    white: ['台股創新高'], yellow: ['為什麼跌的股票', '反而比較多'], whiteText: '台股創新高', yellowText: '為什麼跌的股票反而比較多',
  });
  assert.equal(splitter.parseReply('{"white":["台股創新高為什麼"],"yellow":["跌的股票反而比較多"]}', t), null);
  const p = splitter.buildPrompt(t);
  assert.match(p, /白字固定是「台股創新高」，黃字固定是「為什麼跌的股票反而比較多」/);
});

test('什麼時候問 Claude：一行標題要問；分好行且每行放得下不問；有一行放不下要問', () => {
  assert.equal(splitter.needsClaude(TITLE), true);
  assert.equal(splitter.needsClaude('下週有機會\n突破五萬點嗎？'), false);
  assert.equal(splitter.needsClaude('台股創新高\n為什麼跌的股票反而比較多'), true);
  assert.equal(splitter.needsClaude(''), false);
  const p = splitter.buildPrompt(TITLE);
  assert.match(p, /一個字都不能改/);
  assert.match(p, /不要把數字和單位拆開/);
  assert.match(p, /每行最多 8 個字/);
  assert.match(p, /最多 4 行/);
  assert.ok(p.includes(TITLE));
});

test('寫進 video-meta：是這支的標題才用；一行標題換成白黃兩段，使用者的兩行照原樣', () => {
  const saved = { title: TITLE, ...splitter.parseReply(GOOD, TITLE) };
  assert.deepEqual(splitter.applySaved(TITLE, saved), {
    titleText: '盤中翻紅尾盤跌掉 800 點\n發生什麼事?',
    titleLines: [
      { text: '盤中翻紅', group: 0 }, { text: '尾盤跌掉 800 點', group: 0 }, { text: '發生什麼事?', group: 1 },
    ],
  });
  assert.deepEqual(splitter.applySaved('滿場綠油油錢跑去哪?', saved), { titleText: '滿場綠油油錢跑去哪?', titleLines: null }, '別支的');
  assert.deepEqual(splitter.applySaved(TITLE, null), { titleText: TITLE, titleLines: null });
  const two = '台股創新高\n為什麼跌的股票反而比較多';
  const r = splitter.applySaved(two, { title: two, white: ['台股創新高'], yellow: ['為什麼跌的股票', '反而比較多'] });
  assert.equal(r.titleText, two);
  assert.equal(r.titleLines.length, 3);
});

function workspace(t, reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-title-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = path.join(dir, 'fake-claude.js');
  fs.writeFileSync(fake, `#!/usr/bin/env node
require('fs').readFileSync(0, 'utf8');
console.log(JSON.stringify({ type: 'result', is_error: false, result: ${JSON.stringify(reply)} }));
`);
  fs.chmodSync(fake, 0o755);
  return { dir, fake, script: path.join(dir, 'script.txt'), out: path.join(dir, 'claude-title.json'), legacy: path.join(dir, 'claude-title.txt') };
}

function run(ws, scriptText, env = {}) {
  fs.writeFileSync(ws.script, scriptText);
  return execFileSync(process.execPath, [path.join(APP, 'scripts/claude-title.js'), `--script=${ws.script}`, `--out=${ws.out}`],
    { encoding: 'utf8', env: { ...process.env, CLAUDE_BIN: ws.fake, CELL_PICKER: 'claude-cli', ...env } });
}

test('端到端：一行標題 → 寫出每一行；放得下的兩行標題、改字、關閉時不寫檔且清掉上一支的', (t) => {
  const ws = workspace(t, GOOD);
  fs.writeFileSync(ws.legacy, '上一支\n舊格式\n');
  run(ws, `===\n${TITLE}\n===\n今天台股…`);
  const saved = JSON.parse(fs.readFileSync(ws.out, 'utf8'));
  assert.equal(saved.title, TITLE);
  assert.deepEqual(saved.white, ['盤中翻紅', '尾盤跌掉 800 點']);
  assert.deepEqual(saved.yellow, ['發生什麼事?']);
  assert.equal(fs.existsSync(ws.legacy), false, '舊格式的檔也要清');

  const stdout = run(ws, '===\n下週有機會\n突破五萬點嗎？\n===\n今天台股…');
  assert.match(stdout, /每行都放得下/);
  assert.equal(fs.existsSync(ws.out), false, '上一支的排行結果要先清掉');

  const bad = workspace(t, '{"white":["盤中大跌"],"yellow":["發生什麼事?"]}');
  run(bad, `===\n${TITLE}\n===\n今天台股…`);
  assert.equal(fs.existsSync(bad.out), false, '改了字就不用');

  run(ws, `===\n${TITLE}\n===\n今天台股…`, { CELL_PICKER: 'off' });
  assert.equal(fs.existsSync(ws.out), false);
});

test('接線：run.js 大盤小報一開始就背景排標題、parse 前等它；parse-dapan-script 用它並清掉別支的；建立工作只剩一行', () => {
  const runJs = fs.readFileSync(path.join(APP, 'run.js'), 'utf8');
  assert.match(runJs, /TEMPLATE === "dapan" \? runBackground\("node scripts\/claude-title\.js"/);
  assert.ok(runJs.indexOf('await claudeTitle') < runJs.indexOf('prepareShots();\n  renderMotionClips'), '要在 parse-script 之前等它');
  const parse = fs.readFileSync(path.join(APP, 'scripts/parse-dapan-script.js'), 'utf8');
  assert.match(parse, /claude-title\.json/);
  assert.match(parse, /applySaved\(titleText, saved\)/, '一字不差才用（title-splitter.applySaved）');
  assert.match(parse, /delete meta\.titleLines/, '沒有就刪掉，不能帶到上一支的排行');
  const server = fs.readFileSync(path.join(APP, 'server/index.js'), 'utf8');
  assert.match(server, /dapan: \{[\s\S]*?title: \{ lines: 1,/);
  assert.match(server, /rmrf\(path\.join\(pub, 'claude-title\.json'\)\)/, '換工作要清掉上一支的排行結果');
  assert.match(server, /rmrf\(path\.join\(pub, 'claude-title\.txt'\)\)/);
});
