'use strict';

// Claude 排配圖（2026-11-12）：哪張圖配哪幾句、卡片裁切、auto-shot 吃 --annots-file、run.js 的接法。
// 不呼叫真的 claude：claude-shot-plan.js 用 CLAUDE_BIN 換成假的腳本。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { applicationPath } = require('../paths');

const ROOT = path.resolve(__dirname, '../..');
const APP = applicationPath(ROOT);
const planner = require(path.join(APP, 'scripts/shot-planner'));
const picker = require(path.join(APP, 'scripts/cell-picker'));

const UNITS = [
  { i: 0, text: '今天台股大漲', startCharIdx: 0, endCharIdx: 5 },
  { i: 1, text: '收在41661點', startCharIdx: 6, endCharIdx: 13 },
  { i: 2, text: '聯發科大漲9.88%', startCharIdx: 14, endCharIdx: 22 },
  { i: 3, text: '台達電漲停', startCharIdx: 23, endCharIdx: 27 },
  { i: 4, text: '日月光也強彈', startCharIdx: 28, endCharIdx: 33 },
  { i: 5, text: '明天要注意', startCharIdx: 34, endCharIdx: 38 },
];

test('第一步：只收存在的圖與子句、最多 4 句、重疊的後者丟掉、照位置排', () => {
  const text = 'Wait 先想想 {"segments":[]}\n改成：' + JSON.stringify({ segments: [
    { image: 'shot1.png', from: 'U2', to: 'U5', title: '「電子股強彈」' },   // 剛好 4 句
    { image: 'shot2.png', from: 'U1', to: 'U0', title: '加權指數' },       // 顛倒 → 翻正
    { image: 'shot9.png', from: 'U5', to: 'U5', title: '不存在的圖' },
    { image: 'shot2.png', from: 'U3', to: 'U3', title: '跟上面重疊' },
    { image: 'shot1.png', from: 'U99', to: 'U99' },
  ] });
  const segs = planner.parseReply(text, { units: UNITS, files: ['shot1.png', 'shot2.png'] });
  assert.deepEqual(segs.map((s) => [s.src, s.startCharIdx, s.endCharIdx, s.title]), [
    ['shot2.png', 0, 13, '加權指數'],
    ['shot1.png', 14, 38, '電子股強彈'],
  ]);
  assert.equal(planner.parseReply('沒有 JSON', { units: UNITS, files: [] }), null);
});

test('同一張圖連續講好幾項拆成好幾段 → 併成一段（同一張卡片、金框往下移）', () => {
  const text = JSON.stringify({ segments: [
    { image: 'shot1.png', from: 'U2', to: 'U2', title: '聯發科大漲' },
    { image: 'shot1.png', from: 'U3', to: 'U3', title: '台達電漲停' },
    { image: 'shot1.png', from: 'U4', to: 'U4', title: '日月光強彈' },
  ] });
  const segs = planner.parseReply(text, { units: UNITS, files: ['shot1.png'] });
  assert.deepEqual(segs.map((s) => [s.startCharIdx, s.endCharIdx, s.title]), [[14, 33, '聯發科大漲']]);
  // 中間隔了一句就不併
  const apart = planner.parseReply(JSON.stringify({ segments: [
    { image: 'shot1.png', from: 'U0', to: 'U0' }, { image: 'shot1.png', from: 'U2', to: 'U2' },
  ] }), { units: UNITS, files: ['shot1.png'] });
  assert.equal(apart.length, 2);
});

test('一句話裡最後一張圖留到那句講完；同一句後面還有圖的不延，不跨進下一張或動態', () => {
  // 「台郡、和益、德淵，逆勢飆漲停！」「這種殺盤格局…」
  const units = [
    { i: 0, sid: 0, startCharIdx: 0, endCharIdx: 1 },   // 台郡
    { i: 1, sid: 0, startCharIdx: 2, endCharIdx: 3 },   // 和益
    { i: 2, sid: 0, startCharIdx: 4, endCharIdx: 5 },   // 德淵
    { i: 3, sid: 0, startCharIdx: 6, endCharIdx: 10 },  // 逆勢飆漲停
    { i: 4, sid: 1, startCharIdx: 11, endCharIdx: 20 },
    { i: 5, sid: 1, startCharIdx: 21, endCharIdx: 30 },
  ];
  const shots = [
    { src: 'a', startCharIdx: 0, endCharIdx: 1 },
    { src: 'b', startCharIdx: 2, endCharIdx: 3 },
    { src: 'c', startCharIdx: 4, endCharIdx: 5 },
    { src: 'd', startCharIdx: 11, endCharIdx: 14 },
  ];
  const out = planner.extendToSentenceEnd(shots, units, [{ startCharIdx: 25, endCharIdx: 30 }]);
  assert.deepEqual(out.map((s) => s.endCharIdx), [1, 3, 10, 24]);
  assert.equal(shots[2].endCharIdx, 5, '不改原物件');
  // 下一張在下一句、但這句還沒講完 → 延到句尾，不跨進下一張
  const two = planner.extendToSentenceEnd(
    [{ src: 'a', startCharIdx: 0, endCharIdx: 5 }, { src: 'b', startCharIdx: 8, endCharIdx: 10 }],
    [{ sid: 0, startCharIdx: 0, endCharIdx: 5 }, { sid: 1, startCharIdx: 6, endCharIdx: 10 }],
  );
  assert.deepEqual(two.map((s) => s.endCharIdx), [5, 10]);
});

test('動態：開頭一段在前 25%、結尾一段在後 25%，不跟截圖段重疊，不會有第 3 段', () => {
  const U = Array.from({ length: 20 }, (_, i) => ({ i, text: `句${i}`, startCharIdx: i * 10, endCharIdx: i * 10 + 9 }));
  const reply = JSON.stringify({ motions: [
    { from: 'U1', to: 'U2' }, { from: 'U9', to: 'U10' }, { from: 'U17', to: 'U19' }, { from: 'U16', to: 'U16' },
  ] });
  assert.deepEqual(planner.parseMotions(reply, { units: U, segments: [] }).map((m) => [m.startCharIdx, m.endCharIdx]),
    [[10, 29], [170, 199]]);
  // 跟截圖段重疊的不採用
  assert.deepEqual(planner.parseMotions(reply, { units: U, segments: [{ startCharIdx: 15, endCharIdx: 25 }] })
    .map((m) => m.startCharIdx), [170]);
  assert.match(planner.buildPrompt({ units: U, images: [] }), /開頭那段只能在 U0～U4 裡挑，結尾那段只能在 U15～U19 裡挑/);
});

test('第一步的 prompt 帶著子句編號與每張圖的 OCR 摘要', () => {
  const p = planner.buildPrompt({ units: UNITS, images: [{ label: '圖1（shot1.png）', ocr: '聯發科 3725' }] });
  assert.match(p, /U2：聯發科大漲9\.88%/);
  assert.match(p, /圖1（shot1\.png）：聯發科 3725/);
  assert.equal(planner.ocrSummary([{ t: 'a' }, { t: 'b' }], 10), 'a b');
});

test('卡片裁切一定包住金框、不會太扁、夾在圖內；沒給就退回框附近或整張', () => {
  assert.deepEqual(picker.fitCrop({ x: 10, y: 300, w: 500, h: 40 }, { x: 400, y: 320, w: 150, h: 50 }, 1206, 1221),
    { x: 10, y: 237, w: 564, h: 217 });
  assert.deepEqual(picker.fitCrop(null, null, 100, 200), { x: 0, y: 0, w: 100, h: 200 });
  const c = picker.fitCrop(null, { x: 300, y: 500, w: 100, h: 40 }, 1206, 1221);
  assert.ok(c.x === 0 && c.w === 1206 && c.y < 500 && c.y + c.h > 540);
  const parsed = picker.parseReply('{"none":true,"crop":[0,10,300,200]}', picker.candidates([]));
  assert.deepEqual(parsed.crop, { x: 0, y: 10, w: 300, h: 200 });
});

// ── 端到端：假的 claude ──────────────────────────────────────────

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-plan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pub = path.join(dir, 'public');
  fs.mkdirSync(pub);
  fs.writeFileSync(path.join(pub, 'script.txt'), '今天台股大漲，收在41661點。聯發科大漲9.88%、台達電漲停。');
  fs.writeFileSync(path.join(pub, 'shot1.png'), PNG);
  fs.writeFileSync(path.join(dir, 'images.json'), JSON.stringify({ images: [{ file: 'shot1.png', width: 1, height: 1, page: 'unknown',
    words: [{ t: '聯發科', x: 0, y: 0, w: 1, h: 1 }] }] }));
  // 假的 claude：有附圖（第一步一定附全部截圖），第一步回分配、第二步回框＋裁切
  const fake = path.join(dir, 'fake-claude.js');
  fs.writeFileSync(fake, `#!/usr/bin/env node
const fs = require('fs');
const input = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.log'))}, input + '\\n');
const content = JSON.parse(input.trim().split('\\n')[0]).message.content;
const text = content.find((c) => c.type === 'text').text;
const unit = (text.match(/U(\\d+)：聯發科/) || [])[1];
const stepIds = [...text.matchAll(/^(U\\d+)：/gm)].map((m) => m[1]);
// FAKE_BROKEN：第一步回壞掉的 JSON（2026-12-15 75jx 的實際回覆形狀）；'once' 只壞第一次、'always' 每次都壞
const broken = process.env.FAKE_BROKEN;
const countFile = ${JSON.stringify(path.join(dir, 'step1.count'))};
if (broken && text.includes('子句')) {
  const n = (fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0) + 1;
  fs.writeFileSync(countFile, String(n));
  if (broken === 'always' || n === 1) {
    console.log(JSON.stringify({ type: 'result', is_error: false,
      result: '{"segments":[],"motions":[{"from":"U0","to":":U0".replace(":","")," why":"重點"}]}' }));
    process.exit(0);
  }
}
const reply = text.includes('子句') ? JSON.stringify({
    segments: unit ? [{ image: 'shot1.png', from: 'U' + unit, to: 'U' + unit, title: '聯發科' }] : [],
    motions: [{ from: 'U0', to: 'U0', why: '開頭' }],
  })
  : JSON.stringify({ crop: [0, 0, 1, 1], steps: stepIds.map((u) => ({ unit: u, words: ['W1'] })), why: '聯發科' });
console.log(JSON.stringify({ type: 'result', is_error: false, result: reply }));
`);
  fs.chmodSync(fake, 0o755);
  return { dir, pub, fake };
}

function plan(ws, env = {}) {
  const out = path.join(ws.pub, 'claude-annotations.json');
  const stdout = execFileSync(process.execPath, [path.join(APP, 'scripts/claude-shot-plan.js'),
    `--script=${path.join(ws.pub, 'script.txt')}`, `--images=${path.join(ws.dir, 'images.json')}`,
    `--public=${ws.pub}`, `--out=${out}`, `--motion-out=${path.join(ws.pub, 'claude-motion.json')}`,
    `--lessons=${path.join(ws.dir, 'no-corrections.jsonl')}`, `--habits=${path.join(ws.dir, 'no-habits.jsonl')}`],   // 不讀正式的修正紀錄
  { encoding: 'utf8', env: { ...process.env, CLAUDE_BIN: ws.fake, CELL_PICKER: 'claude-cli', ...env } });
  return { stdout, out, data: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
}

test('端到端：排出段落寫成標注格式（region＝卡片裁切、cell＝金框、title）', (t) => {
  const ws = workspace(t);
  const r = plan(ws);
  assert.match(r.stdout, /Claude 排配圖：1 張卡片、1 段金框位置（1 段有框）、1 段動態/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ws.pub, 'claude-motion.json'), 'utf8')),
    [{ startCharIdx: 0, endCharIdx: 5 }]);   // U0「今天台股大漲」
  const [s] = r.data.shots;
  assert.equal(s.src, 'shot1.png');
  assert.equal(s.title, '聯發科');
  assert.ok(s.region && s.cell);
  assert.equal(r.data.by, 'claude');
  assert.match(fs.readFileSync(path.join(ws.dir, 'calls.log'), 'utf8'), /"type":"image"/);
});

test('排不出東西就不留檔：上一支留下的計畫與動態一定先清掉（auto-shot 照舊吃人工標注）', (t) => {
  const ws = workspace(t);
  fs.writeFileSync(path.join(ws.pub, 'claude-annotations.json'), '{"shots":[{"src":"上一支的"}]}');
  fs.writeFileSync(path.join(ws.pub, 'claude-motion.json'), '[{"startCharIdx":0,"endCharIdx":1}]');
  fs.writeFileSync(path.join(ws.pub, 'script.txt'), '今天天氣很好。明天再說。');   // 沒講到圖上任何東西
  const r = plan(ws);
  assert.match(r.stdout, /沒有句子適合配圖/);
  assert.equal(r.data, null);
  assert.equal(fs.existsSync(path.join(ws.pub, 'claude-motion.json')), false);
});

test('第一步回覆解析不了 → 自動重問一次；重問那次的 prompt 有說明上次壞掉（2026-12-15 75jx）', (t) => {
  const ws = workspace(t);
  const r = plan(ws, { FAKE_BROKEN: 'once' });
  assert.match(r.stdout, /已自動重問一次/);
  assert.match(r.stdout, /Claude 排配圖：1 張卡片/);
  assert.equal(fs.readFileSync(path.join(ws.dir, 'step1.count'), 'utf8'), '2');
  assert.match(fs.readFileSync(path.join(ws.dir, 'calls.log'), 'utf8'), /上一次的回覆不是合法的 JSON/);
  assert.equal(r.data.shots.length, 1);
});

test('第一步兩次都解析不了才算失敗，只重問一次', (t) => {
  const ws = workspace(t);
  const r = plan(ws, { FAKE_BROKEN: 'always' });
  assert.match(r.stdout, /第一步失敗（回覆兩次都不是預期的 JSON/);
  assert.equal(fs.readFileSync(path.join(ws.dir, 'step1.count'), 'utf8'), '2');
  assert.equal(r.data, null);
});

test('關掉開關不呼叫 claude', (t) => {
  const ws = workspace(t);
  const r = plan(ws, { CELL_PICKER: 'off' });
  assert.match(r.stdout, /已關閉/);
  assert.equal(r.data, null);
  assert.equal(fs.existsSync(path.join(ws.dir, 'calls.log')), false);
});

test('run.js：大盤小報有 Claude 計畫就讓 auto-shot 吃它；auto-shot 認得 --annots-file 並帶 title', () => {
  const run = fs.readFileSync(path.join(APP, 'run.js'), 'utf8');
  assert.match(run, /runBackground\("node scripts\/claude-shot-plan\.js"/);
  assert.match(run, /auto-shot:dapan -- --annots-file=public\/claude-annotations\.json/);
  assert.match(run, /render-motion -- --template=\$\{TEMPLATE\} --input=public\/claude-motion\.json/);
  const auto = fs.readFileSync(path.join(APP, 'scripts/auto-shot.js'), 'utf8');
  assert.match(auto, /--annots-file=/);
  assert.match(auto, /title: a\.title\.trim\(\)/);
});

test('伺服器：大盤小報 Claude 排好就直接出片（沒截圖也直接出片）', () => {
  const src = fs.readFileSync(path.join(APP, 'server/index.js'), 'utf8');
  assert.match(src, /const claudeReady = job\.template === 'dapan' && claudeOn && \(planByClaude\(job\) \|\| !hasShots\);/);
  assert.match(src, /if \(job\.autoApprove \|\| claudeReady\) \{/);
  // 判斷依據是製作快照裡有沒有 Claude 的計畫檔（run.js 排成功才會留下）
  assert.match(src, /jobPath\(job\.id, 'state', 'public', 'claude-annotations\.json'\)/);
});

test('給 Claude 的指示會進排配圖、卡片與動態卡片三份 prompt；沒寫就不出現', () => {
  const note = '開頭的動態改講外資賣超';
  assert.match(planner.buildPrompt({ units: UNITS, images: [], note }), /剪輯師對這支片的指示.*開頭的動態改講外資賣超/);
  assert.doesNotMatch(planner.buildPrompt({ units: UNITS, images: [] }), /剪輯師對這支片的指示/);
  assert.match(picker.buildCardPrompt({ steps: [{ id: 'U1', text: 'x' }], listing: '', width: 1, height: 1, note }),
    /剪輯師對這支片的指示/);
  const motion = fs.readFileSync(path.join(APP, 'scripts/motion-engine.js'), 'utf8');
  // 一般動態卡片與結尾明日觀察卡片（2026-11-16）兩份 prompt 都要帶到指示
  assert.match(motion, /buildOutlookPrompt\(text, note, \{ markers, count \}\) : buildPrompt\(text, note\)\) \+ feedback/);
  const motionEngine = require(path.join(APP, 'scripts/motion-engine'));
  assert.match(motionEngine.buildPrompt('x', note), /剪輯師對這支片的指示/);
  assert.match(motionEngine.buildOutlookPrompt('x', note), /剪輯師對這支片的指示/);
  const render = fs.readFileSync(path.join(APP, 'scripts/render-motion.js'), 'utf8');
  assert.match(render, /note: CLAUDE_NOTE/);
});

test('伺服器：Claude 沒排成功就整支失敗，不停在待確認；下一支不會帶到上一支的計畫檔', () => {
  const src = fs.readFileSync(path.join(APP, 'server/index.js'), 'utf8');
  assert.match(src, /throw new Error\(`Claude 排配圖沒有成功，這支沒有出片/);
  assert.match(src, /rmrf\(path\.join\(pub, 'claude-annotations\.json'\)\);/);
  assert.match(src, /rmrf\(path\.join\(pub, 'claude-motion\.json'\)\);/);
});

test('卡片 prompt：個股只被點名時裁上方股價區、框漲跌幅，不裁大戶散戶等下方區塊', () => {
  const p = picker.buildCardPrompt({ steps: [{ id: 'U1', text: '就連大哥台積電' }], listing: '', width: 1, height: 1 });
  assert.match(p, /個股頁.*卡片＝\*\*股價區\*\*/);
  assert.match(p, /大戶散戶/);
  assert.match(p, /個股被點名.*框它的漲跌幅/);
});

test('卡片內推近：單張卡片太窄（< 700px）又有金框時，每句推到那句的框，金框等推完才出現（2026-11-13 環球晶營收）', () => {
  const src = fs.readFileSync(path.join(APP, 'src/DapanXiaobao/AppCardShots.tsx'), 'utf8');
  assert.match(src, /const ZOOM_MIN_W = 700;/);
  assert.match(src, /const ZOOM_HOLD_SEC = 0\.8;/);
  assert.match(src, /export function zoomViews\(card: Card\)/);
  assert.match(src, /const views = zoomViews\(card\);/, 'CardView（單張）要用');
  assert.match(src, /glowOpacity=\{glowIn\}/, '金框等推完才淡入');
  assert.match(src, /if \(h2 >= crop\.h \* 0\.85\) return null;/, '推了也放大不了多少就不推');
});

test('分析檔裡沒有的截圖也要給 Claude 看（2026-11-13 j2ps：補上傳的 shot12～14.jpg 一張都沒用到）', (t) => {
  const ws = workspace(t);
  fs.writeFileSync(path.join(ws.pub, 'shot2.jpg'), PNG);          // 沒進分析檔
  fs.writeFileSync(path.join(ws.pub, 'dapan-bgm.png'), PNG);      // 套版素材不算
  const r = plan(ws);
  assert.match(r.stdout, /分析檔裡沒有、照樣給 Claude 看的截圖：shot2\.jpg/);
  const calls = fs.readFileSync(path.join(ws.dir, 'calls.log'), 'utf8').split('\n')[0];
  assert.match(calls, /附了 2 張 APP 截圖/);
  assert.match(calls, /依序是：shot1\.png、shot2\.jpg/);
  assert.doesNotMatch(calls, /dapan-bgm/);
});

test('重新出片沿用 OCR：每一張都要有分析結果才沿用，不然重跑（少分析的圖不能被略過）', () => {
  const run = fs.readFileSync(path.join(APP, 'run.js'), 'utf8');
  const body = run.slice(run.indexOf('function reuseAppImages'), run.indexOf('沿用它的版面偵測結果'));
  assert.match(body, /const analyzed = new Set\(cache\.images\.map/);
  assert.match(body, /if \(a\.some\(\(k\) => !analyzed\.has\(k\)\)\) return false;/);
});

test('超過 9 張圖：照檔名數字順序排、標籤只寫檔名（2026-11-13「圖3（shot11.png）」被回成 shot3）', (t) => {
  const ws = workspace(t);
  for (const n of [2, 10, 11]) fs.writeFileSync(path.join(ws.pub, `shot${n}.png`), PNG);
  const r = plan(ws);
  assert.match(r.stdout, /Claude 排配圖/);
  const first = fs.readFileSync(path.join(ws.dir, 'calls.log'), 'utf8').split('\n')[0];
  assert.match(first, /依序是：shot1\.png、shot2\.png、shot10\.png、shot11\.png/);
  assert.doesNotMatch(first, /圖\d+（shot/);
});

test('prompt：同內容有整頁截圖和精簡圖時優先用精簡的（2026-11-13 j2ps 營收表）', () => {
  const p = planner.buildPrompt({ units: UNITS, images: [{ file: 'shot1.png', label: 'shot1.png', ocr: '' }] });
  assert.match(p, /優先用精簡的那張/);
});

test('卡片裁切一定包住金框；框在圖外就不畫（2026-11-17 類股重挫：框落在裁切外，卡片底邊露出半個空框）', () => {
  const src = fs.readFileSync(path.join(APP, 'src/DapanXiaobao/AppCardShots.tsx'), 'utf8');
  assert.match(src, /for \(const c of merged\) c\.crop = coverCells\(c\);/, '渲染前撐大裁切');
  assert.match(src, /width \* height < \(r - l\) \* \(b - t\) \* 0\.5\) return null;/, '可見不到一半的框不畫');
});
