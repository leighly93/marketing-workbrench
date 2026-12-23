'use strict';

// 2026-12-22 使用者定案三點：
//   ① 股價卡規則只套真的個股頁（期貨 -107488、大盤 39621.2 不是股票代號）
//   ② 認頁面內容、不認長寬（換手機、換裁法都要用得到）
//   ③ 教訓記「框了什麼」，不記座標

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { applicationPath } = require('../paths');

const APP = applicationPath(path.resolve(__dirname, '../..'));
const anchor = require(path.join(APP, 'scripts/page-anchor'));
const habits = require(path.join(APP, 'scripts/box-habits'));

// 引擎一載入就抓走 runClaude，要先換成假的
const cli = require(path.join(APP, 'scripts/claude-cli'));
let reply = null; let asked = ''; let model = '';
const realRunClaude = cli.runClaude;
cli.runClaude = ({ prompt, model: m }) => { asked = prompt; model = m; return { ok: true, text: JSON.stringify(reply) }; };
const engine = require(path.join(APP, 'scripts/cell-picker-engine'));

/** s 倍大小、往下移 dy 的詞框 */
const place = (list, s = 1, dy = 0) => list.map(([t, x, y, w, h]) => ({ t, x: x * s, y: y * s + dy, w: w * s, h: h * s, c: 90 }));
const FUTURES = [['期貨法人', 40, 30, 180, 44], ['散戶淨未平倉', 260, 30, 270, 44], ['淨未平倉', 560, 180, 190, 40], ['增減', 960, 180, 90, 40],
  ['外資', 60, 300, 90, 44], ['-107488', 575, 298, 190, 46], ['-2857', 960, 298, 120, 46], ['大交易人', 60, 420, 200, 44], ['散戶', 60, 660, 90, 44], ['6020', 600, 660, 120, 44]];
const TILES = [['大盤', 40, 100, 90, 44], ['39621.2', 560, 330, 130, 36], ['加權指數', 120, 868, 180, 40], ['櫃買指數', 505, 868, 180, 40],
  ['台指電子盤', 860, 868, 220, 40], ['38667.49', 110, 960, 230, 50], ['853.20', 90, 1036, 160, 40]];
const image = (words, width, height, page = 'unknown') => ({ file: 'shot1.jpg', page, words, width, height });
const pick = (im, r, texts) => { reply = r; return engine.pickCard({ imagePath: 'x.jpg', words: im.words, width: im.width, height: im.height, page: im.page,
  steps: texts.map((text, i) => ({ id: `U${i + 1}`, text })) }); };
const wid = (label) => { const m = asked.match(new RegExp(`(W\\d+)「${label.replace(/[-.]/g, '\\$&')}」`)); return m && m[1]; };

test('認內容：同一種畫面裁成不同長寬、換手機寬度，都認成同一種', () => {
  assert.equal(anchor.kindOf(image(place(FUTURES), 1206, 849)), 'futures-oi');
  assert.equal(anchor.kindOf(image(place(FUTURES, 0.72, 60), 869, 1200)), 'futures-oi');
  assert.equal(anchor.kindOf(image(place([['加權指數貢獻', 90, 40, 270, 44], ['台積電', 100, 200, 130, 44]]), 1206, 900)), 'market-contrib');
  assert.equal(anchor.kindOf(image(place(TILES), 1206, 1150)), 'market');
  assert.equal(anchor.kindOf(image(place([['欣興', 300, 40, 90, 44], ['總量', 700, 120, 90, 40], ['量增21%', 900, 120, 150, 40]]), 1206, 296)), 'stock-head');
  assert.equal(anchor.kindOf(image(place([['新聞標題', 10, 10, 200, 40]]), 1206, 900)), null);
  assert.equal(anchor.kindOf(image([], 1206, 900, 'revenue')), 'revenue', '判得出頁型就用原本的');
  assert.equal(anchor.isStockPage(image([], 1206, 900, 'revenue')), true);
  assert.equal(anchor.isStockPage(image(place(FUTURES), 1206, 849)), false);
});

test('股價卡：期貨表的 -107488 不是股票代號，Claude 框對的不會被換掉（vnvh shot1）', () => {
  const im = image(place(FUTURES), 1206, 849);
  pick(im, { crop: null, steps: [] }, ['外資期貨淨空單10萬7千多口']);
  const id = wid('-107488');
  assert.ok(id);
  const r = pick(im, { crop: [0, 0, 1206, 849], stock: false, steps: [{ unit: 'U1', words: [id], rows: [], box: null, none: false }] }, ['外資期貨淨空單10萬7千多口']);
  assert.equal(r.steps[0].source, 'ocr');
  assert.equal(r.stock, false);
  assert.ok(r.steps[0].cell.x >= 540 && r.steps[0].cell.x + r.steps[0].cell.w <= 800, JSON.stringify(r.steps[0].cell));
  // 就算 Claude 說是股價卡，不是個股頁也不套
  const forced = pick(im, { crop: [0, 0, 1206, 849], stock: true, steps: [{ unit: 'U1', words: [id], rows: [], box: null, none: false }] }, ['外資期貨']);
  assert.equal(forced.stock, false);
});

test('大盤小磚：第一次講到框整塊，後面細框裡面的數字照 Claude（wigq shot9、1ntl shot1）', () => {
  const im = image(place(TILES), 1206, 1150);
  pick(im, { crop: null, steps: [] }, ['x']);
  const a = wid('38667.49'); const b = wid('853.20');
  const st = (unit, w) => ({ unit, words: [w], rows: [], box: null, none: false });
  const r = pick(im, { crop: [0, 100, 1206, 1000], stock: false, steps: [st('U1', a), st('U2', b)] }, ['收在38,667點', '下跌853點']);
  assert.deepEqual(r.steps.map((x) => x.source), ['block', 'ocr']);
  const t = r.steps[0].cell;
  assert.ok(t.x < 60 && t.x + t.w > 390 && t.y < 850 && t.y + t.h > 1080, `整塊小磚：${JSON.stringify(t)}`);
  assert.ok(r.crop.y <= t.y && r.crop.y + r.crop.h >= t.y + t.h, '裁切要包住整塊');
});

test('貢獻排行：只框點數 → 對齊成那一檔的整格；刻意框好幾檔的不動', () => {
  const words = place([['加權指數貢獻', 90, 40, 270, 44], ['台積電', 760, 230, 130, 44], ['2330', 760, 290, 90, 34], ['-788.0', 1000, 250, 150, 44]]);
  const one = anchor.blockAt('market-contrib', words, 1206, 1158, { x: 1000, y: 240, w: 150, h: 60 });
  assert.equal(one.what, '排行');
  assert.ok(one.box.x < 700 && one.box.x + one.box.w > 1150 && one.box.h > 150);
  assert.equal(anchor.blockAt('market-contrib', words, 1206, 1158, { x: 100, y: 200, w: 520, h: 360 }), null);
  assert.equal(anchor.blockAt('revenue', words, 1206, 1158, { x: 1000, y: 240, w: 150, h: 60 }), null, '別種頁面不對齊');
});

const correction = (extra) => ({ at: '2026-12-18T09:00:00Z', job: 'j1', type: 'Claude排錯', kind: '框錯位置', phrase: '期貨淨空單增加到10萬7千多口', from: 'shot1.jpg', to: 'shot1.jpg',
  autoCell: { x: 950, y: 290, w: 140, h: 60 }, autoRegion: { x: 0, y: 0, w: 1206, h: 849 }, manualCell: { x: 560, y: 285, w: 220, h: 72 }, manualRegion: { x: 0, y: 0, w: 1206, h: 849 },
  size: { w: 1206, h: 849 }, reason: { tags: [], note: '框淨未平倉' }, ...extra });

test('框法：記「框了什麼」；換手機寬度、換裁法，框會對位到新截圖同一個東西', () => {
  const e = habits.fromCorrection(correction(), [image(place(FUTURES), 1206, 849)]);
  assert.equal(e.kind, 'futures-oi');
  assert.match(e.target, /「外資」那一列/);
  assert.match(e.target, /「淨未平倉」下面/);
  const im = image(place(FUTURES, 0.72, 100), 869, 1300);   // 別支手機、上面多留 100px
  const [h] = habits.pick([e], im, '外資期貨淨空單又增加');
  const num = im.words.find((w) => w.t === '-107488');
  assert.ok(h.cell.x <= num.x && h.cell.x + h.cell.w >= num.x + num.w && h.cell.y <= num.y && h.cell.y + h.cell.h >= num.y + num.h, JSON.stringify(h.cell));
  const t = habits.text([h], 0.5);
  assert.match(t, /「外資」那一列.*在這張圖是 \[\d+, \d+, \d+, \d+\]（剪輯師說：框淨未平倉）/);
  assert.equal(habits.text([]), '');
  assert.deepEqual(habits.pick([e], image(place(TILES), 1206, 1150), '收在'), [], '別種畫面不拿');
});

test('框法：沒給答案、框在裁切外、尺寸對不上的都不學；同一句改過兩次只認最後一次', () => {
  const imgs = [image(place(FUTURES), 1206, 849)];
  const c = correction();
  assert.equal(habits.fromCorrection({ ...c, manualCell: c.autoCell }, imgs), null, '只說錯沒給答案');
  assert.equal(habits.fromCorrection({ ...c, manualRegion: { x: 0, y: 500, w: 1206, h: 300 } }, imgs), null, '框在裁切外（vnvh 放錯句子）');
  assert.equal(habits.fromCorrection({ ...c, size: { w: 720, h: 500 } }, imgs), null);
  assert.equal(habits.fromCorrection({ ...c, kind: '不該放截圖' }, imgs), null);
  const old = habits.fromCorrection({ ...c, at: '2026-12-17T00:00:00Z', manualCell: { x: 40, y: 285, w: 130, h: 72 } }, imgs);
  const got = habits.pick([old, habits.fromCorrection(c, imgs)], imgs[0], c.phrase);
  assert.equal(got.length, 1);
  assert.match(got[0].target, /淨未平倉/);
  const removed = habits.fromCorrection({ ...c, manualCell: null }, imgs);
  assert.match(habits.text(habits.pick([removed], imgs[0], c.phrase)), /這種句子不畫框/);
});

test('框法檔：只追加、同樣的不重記，壞掉的行跳過；沒有檔案當作沒有', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'habits-'));
  try {
    const f = path.join(dir, 'box-habits.jsonl');
    assert.deepEqual(habits.read(f), []);
    const e = habits.fromCorrection(correction(), [image(place(FUTURES), 1206, 849)]);
    assert.equal(habits.append(f, [e, e]), 1);
    fs.appendFileSync(f, '{壞掉\n');
    assert.equal(habits.append(f, [e]), 0);
    assert.equal(habits.read(f).length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('接線：排配圖讀框法、有框法就不再附只認長寬比的舊紀錄；存修正時一起寫', () => {
  const plan = fs.readFileSync(path.join(APP, 'scripts/claude-shot-plan.js'), 'utf8');
  assert.match(plan, /HABITS\.pick\(habitRows, im,/);
  assert.equal((plan.match(/if \(habits\.length\) return \[\];/g) || []).length, 2);
  const server = fs.readFileSync(path.join(APP, 'server/index.js'), 'utf8');
  assert.equal((server.match(/  learnBoxHabits\(job, /g) || []).length, 2);
});

test('模型：排配圖固定 Sonnet 5.6，真的帶進 claude 的參數；沒指定的呼叫不帶（2026-12-23 使用者定案）', () => {
  pick(image(place(TILES), 1206, 1150), { crop: null, steps: [] }, ['x']);
  assert.equal(model, process.env.CELL_PICKER_MODEL || 'claude-sonnet-5-6');
  assert.equal((fs.readFileSync(path.join(APP, 'scripts/cell-picker-engine.js'), 'utf8').match(/runClaude\(\{\s*model: MODEL,/g) || []).length, 3, '三個呼叫都要固定');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-'));
  const before = process.env.CLAUDE_BIN;
  try {
    const fake = path.join(dir, 'claude');
    fs.writeFileSync(fake, `#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({type:'result',is_error:false,result:process.argv.slice(2).join(' ')})));\n`, { mode: 0o755 });
    process.env.CLAUDE_BIN = fake;
    assert.match(realRunClaude({ prompt: 'x', system: 's', model: 'claude-sonnet-5-6' }).text, /--model claude-sonnet-5-6$/);
    assert.doesNotMatch(realRunClaude({ prompt: 'x', system: 's' }).text, /--model/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN; else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
