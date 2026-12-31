'use strict';

// 大盤小報活潑版（2026-12-31，規則見 02_影片模板/大盤小報/活潑版基準.md）。
//
// 這支盯三件容易靜默失效的事：
//   ① 風格開關：新工作活潑版（上線前的舊工作當舊版）、重新出片可以改選；選了活潑版要真的放進 input/，沒選不能留著上一次的。
//   ④ 動態積木：畫面上的數字與名稱一定要是旁白講過的，驗不過的整塊丟掉。
//   ② 動態提早做：重轉字幕後秒數只差幾毫秒要沿用，差多了或參數變了一定要重做。
//   ③ 舊工作不能自己變樣：畫面端沒讀到 style 時要當舊版。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applicationPath } = require('../paths');
const { fixture, write, loadServer, workFile } = require('./隔離服務');
const { folderName } = require('../工作儲存');

const repository = path.resolve(__dirname, '../..');
const app = applicationPath(repository);
const { timingProbe, timingClose } = require(path.join(app, 'scripts/render-motion.js'));

const 假子程序 = { spawn() { throw new Error('測試不應啟動 run.js'); }, execFileSync() { return ''; } };
/** 新工作的素材（input/）實際放在 工作紀錄/<日期_標題_ID>/素材/ */
const styleFile = (root, job) => path.join(root, '工作紀錄', folderName(job), '素材', 'video-style.txt');

function doneJob(root, id, extra = {}) {
  write(path.join(root, '工作紀錄', id, '_製作資料', 'job.json'), {
    id, template: 'dapan', owner: 'Ryan', title: '標題', status: 'done', createdAt: '2026-12-30T08:25:20.000Z',
    emotion: 'calm', skipGenerate: false, autoApprove: true, brand: null,
    voiceRules: { own: [], shared: [], hit: [] }, outputs: [{ name: 'output-dapan-landscape.mp4' }], ...extra,
  });
  write(workFile(root, id, 'input', 'script.txt'), '===\n標題\n===\n內文內文內文\n');
  write(workFile(root, id, 'state', 'public', 'heygen.mp4'), '講者影片');
  return id;
}

test('新增工作：大盤小報預設活潑版，素材裡放 video-style.txt', async (t) => {
  const root = fixture(t);
  const request = loadServer(root, { childProcess: 假子程序, idleTimers: true });
  const job = (await request('POST', '/api/jobs', { template: 'dapan', title: '測試', body: '今天台股上漲。', owner: '測試' })).body.job;
  assert.equal(job.style, 'lively');
  assert.equal(fs.readFileSync(styleFile(root, job), 'utf8').trim(), 'lively');
});

test('重新出片：沒選風格 → 功能上線前的工作當舊版，不放 video-style.txt', async (t) => {
  const root = fixture(t);
  const src = doneJob(root, '20261230-162520-e3pa');
  const request = loadServer(root, { childProcess: 假子程序, idleTimers: true });
  const job = (await request('POST', `/api/jobs/${src}/redo`, {})).body.job;
  assert.equal(job.style, 'classic');
  assert.equal(fs.existsSync(styleFile(root, job)), false);
});

test('重新出片：選活潑版 → 放 video-style.txt；亂填的值當舊版', async (t) => {
  const root = fixture(t);
  const src = doneJob(root, '20261230-162520-e3pa');
  const request = loadServer(root, { childProcess: 假子程序, idleTimers: true });

  const lively = (await request('POST', `/api/jobs/${src}/redo`, { style: 'lively' })).body.job;
  assert.equal(lively.style, 'lively');
  assert.equal(fs.readFileSync(styleFile(root, lively), 'utf8').trim(), 'lively');

  const junk = (await request('POST', `/api/jobs/${src}/redo`, { style: '<script>' })).body.job;
  assert.equal(junk.style, 'classic');
  assert.equal(fs.existsSync(styleFile(root, junk)), false);
});

test('重新出片：來源那支是活潑版 → 沒選照活潑版；選舊版就不帶 video-style.txt', async (t) => {
  const root = fixture(t);
  const src = doneJob(root, '20261231-090000-abcd', { style: 'lively' });
  write(workFile(root, src, 'input', 'video-style.txt'), 'lively\n');
  const request = loadServer(root, { childProcess: 假子程序, idleTimers: true });

  const same = (await request('POST', `/api/jobs/${src}/redo`, {})).body.job;
  assert.equal(same.style, 'lively');
  assert.equal(fs.existsSync(styleFile(root, same)), true);

  const classic = (await request('POST', `/api/jobs/${src}/redo`, { style: 'classic' })).body.job;
  assert.equal(classic.style, 'classic');
  assert.equal(fs.existsSync(styleFile(root, classic)), false);
});

test('風格怎麼進畫面：解析腳本每支都重寫 style 與 blocks；畫面端沒有 style 當舊版', () => {
  const parse = fs.readFileSync(path.join(app, 'scripts/parse-dapan-script.js'), 'utf8');
  assert.match(parse, /meta\.style = want === 'lively' \? 'lively' : 'classic'/);
  assert.match(parse, /meta\.blocks = blocks;/, '舊版或沒有積木也要寫成 []，不然帶到上一支的');
  const comp = fs.readFileSync(path.join(app, 'src/DapanXiaobao/DapanLandscapeComposition.tsx'), 'utf8');
  assert.match(comp, /const lively = \(editStyle \?\? \(videoMeta as any\)\.style\) === 'lively'/);
  assert.match(comp, /\{lively \? <LivelyBlocks /, '積木只在活潑版畫');
  assert.match(comp, /hideRanges=\{blocks\.filter\(\(b\) => b\.kind === 'banner'\)\}/, '橫幅跟字幕是同一句，字幕不出');
  // 檔名不能用 dapan- 開頭：那個前綴在兩支工作之間不會被清掉
  const server = fs.readFileSync(path.join(app, 'server/index.js'), 'utf8');
  assert.match(server, /const VIDEO_STYLE_FILE = 'video-style\.txt'/);
  assert.match(server, /rmrf\(path\.join\(pub, 'claude-blocks\.json'\)\)/, '別支的積木不能留在 public');
  const front = fs.readFileSync(path.join(app, 'server/public/app.js'), 'utf8');
  assert.match(front, /\.\.\.\(styleRow \? \{ style \} : \{\}\)/);
  // 只有選了活潑版才請 Claude 排積木（舊版的提問內容一個字都不變）
  const plan = fs.readFileSync(path.join(app, 'scripts/claude-shot-plan.js'), 'utf8');
  assert.match(plan, /blocks: LIVELY/);
});

// ── 動態積木的驗證（scripts/shot-planner.js 的 parseBlocks）──
const planner = require(path.join(app, 'scripts/shot-planner.js'));
const 子句 = (...texts) => {
  let at = 0;
  return texts.map((text, i) => {
    const u = { i, text, startCharIdx: at, endCharIdx: at + [...text].length - 1 };
    at += [...text].length;
    return u;
  });
};
const 回覆 = (blocks) => JSON.stringify({ segments: [], blocks });

test('積木提問：預設不問；活潑版才多一段，而且範例 JSON 帶 blocks', () => {
  const units = 子句('全市場946檔上漲，', '812檔下跌。');
  const images = [{ file: 'shot1.png', label: 'shot1.png', ocr: '' }];
  const off = planner.buildPrompt({ units, images });
  assert.doesNotMatch(off, /動態積木/);
  assert.doesNotMatch(off, /"blocks"/);
  const on = planner.buildPrompt({ units, images, blocks: true });
  assert.match(on, /動態積木/);
  assert.match(on, /"blocks":\[/);
  assert.match(on, /所有數字一定要照旁白原文/);
});

test('積木驗證：數字照旁白才收；亂編、換單位、不在那幾句的都丟掉', () => {
  const units = 子句('全市場946檔上漲，', '812檔下跌，', '成交持續萎縮到4,695億，', '是今年第二少。');
  const out = planner.parseBlocks(回覆([
    { kind: 'tug', from: 'U0', to: 'U1', left: { label: '上漲', value: '946檔', tone: 'up' }, right: { label: '下跌', value: '812檔', tone: 'down' } },
    { kind: 'stat', from: 'U2', to: 'U3', label: '成交量', value: '4,695億', tone: 'down', tag: '今年第二少' },
  ]), { units });
  assert.deepEqual(out.map((b) => b.kind), ['tug', 'stat']);
  assert.equal(out[1].tag, '今年第二少');
  assert.equal(out[0].startCharIdx, 0);
  assert.equal(out[0].endCharIdx, units[1].endCharIdx);

  const bad = planner.parseBlocks(回覆([
    { kind: 'stat', from: 'U2', to: 'U2', label: '成交量', value: '4,700億', tone: 'down' },        // 四捨五入
    { kind: 'stat', from: 'U0', to: 'U0', label: '成交量', value: '4,695億', tone: 'down' },        // 數字不在這句
    { kind: 'tug', from: 'U0', to: 'U1', left: { label: '上漲', value: '946檔' }, right: { label: '下跌', value: '很多' } }, // 沒數字
    { kind: 'stat', from: 'U9', to: 'U9', label: '成交量', value: '4,695億' },                       // 子句不存在
    { kind: 'unknown', from: 'U0', to: 'U0' },
  ]), { units });
  assert.deepEqual(bad, []);

  // tag 不是旁白原話 → 這塊留著，只把 tag 拿掉
  const noTag = planner.parseBlocks(回覆([
    { kind: 'stat', from: 'U2', to: 'U3', label: '成交量', value: '4,695億', tone: 'down', tag: '史上最低' },
  ]), { units });
  assert.equal(noTag.length, 1);
  assert.equal('tag' in noTag[0], false);
});

test('積木驗證：不跟截圖、動態重疊；橫幅與個股要是旁白原話；連續方塊的天數要講過', () => {
  const units = 子句('籌碼也要留意，', '外資結束連四天買超，', '轉為賣超164億。', '精誠、安碁資訊都漲停。');
  const ok = planner.parseBlocks(回覆([
    { kind: 'banner', from: 'U0', to: 'U0', text: '籌碼也要留意！' },
    { kind: 'streak', from: 'U1', to: 'U2', label: '外資買賣超', runs: [{ text: '買', count: 4, tone: 'up' }, { text: '賣', count: 1, tone: 'down' }], result: { label: '轉為賣超', value: '164億', tone: 'down' } },
    { kind: 'stamps', from: 'U3', to: 'U3', title: '資安股', names: ['精誠', '安碁資訊'], stamp: '漲停', tone: 'up' },
  ]), { units });
  assert.deepEqual(ok.map((b) => b.kind), ['banner', 'streak', 'stamps']);
  assert.equal(ok[1].result.value, '164億');

  const bad = planner.parseBlocks(回覆([
    { kind: 'banner', from: 'U0', to: 'U0', text: '外資大逃亡！' },                                   // 不是原話
    { kind: 'banner', from: 'U0', to: 'U1', text: '籌碼也要留意' },                                   // 橫幅只能配一句
    { kind: 'streak', from: 'U1', to: 'U2', label: '外資買賣超', runs: [{ text: '買', count: 5 }, { text: '賣', count: 1 }] }, // 沒講五天
    { kind: 'stamps', from: 'U3', to: 'U3', names: ['精誠', '台積電'], stamp: '漲停' },               // 台積電沒講
  ]), { units });
  assert.deepEqual(bad, []);

  // 那幾句已經有截圖 → 不放
  const taken = [{ startCharIdx: units[1].startCharIdx, endCharIdx: units[2].endCharIdx }];
  const clipped = planner.parseBlocks(回覆([
    { kind: 'streak', from: 'U1', to: 'U2', label: '外資買賣超', runs: [{ text: '買', count: 4 }, { text: '賣', count: 1 }] },
    { kind: 'banner', from: 'U0', to: 'U0', text: '籌碼也要留意' },
  ]), { units, taken });
  assert.deepEqual(clipped.map((b) => b.kind), ['banner']);
});

test('對比條：另一個數字可以是前面講過的，但不能是整支都沒講過的', () => {
  const units = 子句('漲幅0.78%，', '今天最該注意的是，', '扣掉台積電，', '大盤只漲0.1%。');
  const rows = (a, b) => [{ kind: 'compare', from: 'U2', to: 'U3', rows: [{ label: '加權指數', value: a, tone: 'up' }, { label: '扣掉台積電', value: b, tone: 'up' }] }];
  assert.equal(planner.parseBlocks(回覆(rows('0.78%', '0.1%')), { units }).length, 1, '0.78% 在前面講過');
  assert.equal(planner.parseBlocks(回覆(rows('0.8%', '0.1%')), { units }).length, 0, '0.8% 整支都沒講過');
  // 兩個數字都不在這幾句 → 不是這裡該放的
  const far = [{ kind: 'compare', from: 'U1', to: 'U1', rows: [{ label: '加權指數', value: '0.78%' }, { label: '扣掉台積電', value: '0.1%' }] }];
  assert.equal(planner.parseBlocks(回覆(far), { units }).length, 0);
});

test('小元件：標籤與章要是旁白原話；重點詞驗不過只拿掉重點詞；跟面板分開算上限', () => {
  const units = 子句('早盤下跌，', '是因為昨晚美股收黑，', '收在39,075點，', '站回39,000。');
  const ok = planner.parseBlocks(回覆([
    { kind: 'chip', from: 'U1', to: 'U1', text: '昨晚美股', value: '收黑', tone: 'down' },
    { kind: 'stamp', from: 'U3', to: 'U3', text: '站回 39,000', tone: 'up' },
  ]), { units });
  assert.deepEqual(ok.map((b) => [b.kind, b.text, b.value]), [['chip', '昨晚美股', '收黑'], ['stamp', '站回 39,000', undefined]]);

  const bad = planner.parseBlocks(回覆([
    { kind: 'chip', from: 'U1', to: 'U1', text: '美股崩盤', value: '收黑' },          // 標籤不是原話
    { kind: 'stamp', from: 'U3', to: 'U3', text: '站回 40,000' },                    // 數字沒講過
    { kind: 'stamp', from: 'U0', to: 'U3', text: '站回39,000' },                     // 小元件最多 2 句
  ]), { units });
  assert.deepEqual(bad, []);

  const noValue = planner.parseBlocks(回覆([{ kind: 'chip', from: 'U1', to: 'U1', text: '昨晚美股', value: '大跌3%' }]), { units });
  assert.equal(noValue.length, 1);
  assert.equal('value' in noValue[0], false);

  // 上限分開算：面板 6 塊滿了，小元件還能放 6 個
  const many = 子句(...Array.from({ length: 16 }, (_, i) => `第${i}項漲了${i + 1}0點，`));
  const out = planner.parseBlocks(回覆(many.map((u, i) => (i % 2
    ? { kind: 'stamp', from: `U${i}`, to: `U${i}`, text: `漲了${i + 1}0點` }
    : { kind: 'stat', from: `U${i}`, to: `U${i}`, label: '漲幅', value: `${i + 1}0點` }))), { units: many });
  assert.equal(out.filter((b) => b.kind === 'stat').length, planner.BLOCK_MAX);
  assert.equal(out.filter((b) => b.kind === 'stamp').length, planner.BLOCK_SMALL_MAX);
});

test('對字：積木裡的數字等旁白唸到才出現，找不到那個詞有退路', () => {
  const tl = fs.readFileSync(path.join(app, 'src/DapanXiaobao/dapan-timeline.ts'), 'utf8');
  assert.match(tl, /export function spokenAtSec\(/);
  const blocks = fs.readFileSync(path.join(app, 'src/DapanXiaobao/LivelyBlocks.tsx'), 'utf8');
  assert.match(blocks, /const rel = at == null \? fallback : at - b\.startSec - CUE_LEAD_SEC/);
  for (const use of ['Math.min(cueSec(b, b.value, 0.15), STAT_WAIT_SEC)', 'cueSec(b, b.right.value, 0.6)', 'cueSec(b, b.result.value,', 'cueSec(b, n, 0.15 + i * 0.3)']) {
    assert.ok(blocks.includes(use), `少了 ${use}`);
  }
});

test('積木驗證：整支最多 6 塊；回覆沒有 blocks 或壞掉回空陣列', () => {
  const units = 子句(...Array.from({ length: 9 }, (_, i) => `第${i}項漲了${i + 1}0點，`));
  const many = planner.parseBlocks(回覆(units.map((u, i) => (
    { kind: 'stat', from: `U${i}`, to: `U${i}`, label: '漲幅', value: `${i + 1}0點`, tone: 'up' }))), { units });
  assert.equal(many.length, planner.BLOCK_MAX);
  assert.deepEqual(planner.parseBlocks('{"segments":[]}', { units }), []);
  assert.deepEqual(planner.parseBlocks('不是 JSON', { units }), []);
});

test('明日觀察：活潑版 2～4 件排成分列（rows），舊版排法不變；風格算進動態指紋', () => {
  const { finishOutlook } = require(path.join(app, 'scripts/render-motion.js'));
  const text = '明天有兩件事要注意。第一，美國CPI公布，如果高於預期，聯準會降息機率就會下降，科技股壓力很大。第二，台積電法說會。';
  const times = [...text].map((_, k) => ({ start: k * 0.2, end: k * 0.2 + 0.2 }));
  const range = { startCharIdx: 0, endCharIdx: text.length - 1, startSec: 0, endSec: text.length * 0.2 };
  const planned = () => ({ template: 'outlook', when: '明天', items: [{ text: 'CPI公布', at: '美國CPI' }, { text: '台積電法說', at: '找不到的片段' }] });
  const entry = { kind: 'outlook', markers: ['第一', '第二'], count: 2 };
  const classic = finishOutlook(planned(), entry, range, { times, text }, text);
  assert.equal(classic.layout, 'paged');
  const lively = finishOutlook(planned(), entry, range, { times, text }, text, { lively: true });
  assert.equal(lively.layout, 'rows');
  assert.equal(lively.items[0].atSec, 1.2, '第一列最晚 1.2 秒出來，不讓畫面只有標題');
  assert.equal(lively.items[1].atSec, classic.items[1].atSec);
  // 只有 1 件 → 分列沒意義，照舊版
  const one = finishOutlook({ template: 'outlook', items: [{ text: 'CPI公布', at: '美國CPI' }] }, { kind: 'outlook' }, range, { times, text }, text, { lively: true });
  assert.notEqual(one.layout, 'rows');

  const rm = fs.readFileSync(path.join(app, 'scripts/render-motion.js'), 'utf8');
  assert.match(rm, /const sigRaw = LIVELY \? `\$\{raw\}\\nstyle=lively` : raw;/, '同一份參數換了風格不能沿用舊動態');
  const card = fs.readFileSync(path.join(app, 'src/MotionClip/MotionClipComposition.tsx'), 'utf8');
  assert.match(card, /plain=\{spec\.template === 'outlook' && spec\.layout === 'rows'\}/, '分列用素底，不畫斜向光暈');
});

/** 每個字 0.2 秒 */
const 字幕 = (text, shift = 0) => ({
  text,
  times: [...text].map((_, i) => ({ start: +(i * 0.2 + shift).toFixed(3), end: +((i + 1) * 0.2 + shift).toFixed(3) })),
});

test('動態提早做：秒數只差幾毫秒 → 沿用；差超過 0.05 秒、片長變了、參數變了 → 重做', () => {
  const text = '今天大盤上漲三百點外資買超一百億';
  const entries = [{ startCharIdx: 2, endCharIdx: 8 }, { startCharIdx: 9, endCharIdx: 15 }];
  const raw = JSON.stringify(entries);
  const before = timingProbe(raw, entries, 字幕(text), 96.23);

  assert.equal(timingClose(before, timingProbe(raw, entries, 字幕(text, 0.02), 96.25)), true, '差 20 毫秒要沿用');
  assert.equal(timingClose(before, timingProbe(raw, entries, 字幕(text, 0.08), 96.23)), false, '差 80 毫秒要重做');
  assert.equal(timingClose(before, timingProbe(raw, entries, 字幕(text), 97.0)), false, '片長差太多要重做');
  const moved = [{ startCharIdx: 2, endCharIdx: 8 }, { startCharIdx: 10, endCharIdx: 15 }];
  assert.equal(timingClose(before, timingProbe(JSON.stringify(moved), moved, 字幕(text), 96.23)), false, '動態位置改了要重做');
  assert.equal(timingClose(null, before), false, '沒有上次的紀錄不能沿用');
});
