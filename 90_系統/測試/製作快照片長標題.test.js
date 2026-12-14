'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, write, loadServer, workFile } = require('./隔離服務');
const { applicationPath } = require('../paths');

// 2026-12-14：製作快照沒有存 src/video-meta.json（片長、開場卡標題、日期牌、補充字卡）。
// 佇列在 A 停到配圖計畫頁（review）時就放開（index.js 開頭「審核不卡別人」，tick() 的 busy 在
// doPrepare 結束就歸零），B 接著準備會覆寫 video-meta.json；A 按確認後 restoreWorkspace 只還原
// public/ 與 *.generated.json／subtitles，run.js --render-only 不重產 meta —— 出片用的是 B 的。

const META_A = { heygenDurationSec: 83.4, outroDurationSec: 6, headerDate: '1211', titleText: 'A 的標題\n第二行', factCards: [{ items: [{ label: 'A', value: '1' }] }] };
const META_B = { heygenDurationSec: 61.2, outroDurationSec: 6, headerDate: '1212', titleText: 'B 的標題\n第二行', factCards: [] };

const metaPath = (root) => applicationPath(root, 'src/video-meta.json');
const readMeta = (root) => JSON.parse(fs.readFileSync(metaPath(root), 'utf8'));

function job(root, id, extra = {}) {
  write(path.join(root, '工作紀錄', id, '_製作資料', 'job.json'), {
    id, template: 'dapan', owner: '合成', title: '合成標題', status: 'review',
    createdAt: '2026-12-11T08:00:00.000Z', preparedAt: '2026-12-11T08:20:00.000Z',
    skipGenerate: true, pendingEdits: [], ...extra,
  });
  return id;
}

/**
 * 假子程序：每支都立刻正常結束。run.js 被叫起來的那一刻記下工作區的 video-meta ——
 * 那就是 Remotion 會 bundle 進成品的那一份。ffprobe 回 durations[檔名]。
 */
function 假子程序(root, durations = {}) {
  const 出片時 = [];
  const ffprobe = [];
  return {
    出片時, ffprobe,
    execFileSync(cmd, args) {
      if (cmd !== 'ffprobe') return '';
      const file = args[args.length - 1];
      ffprobe.push(file);
      const d = durations[path.basename(file)];
      if (d === undefined) throw new Error('ffprobe 讀不到 ' + file);
      return `${d}\n`;
    },
    spawn(cmd, args) {
      if ((args || []).includes('run.js')) {
        出片時.push(fs.existsSync(metaPath(root)) ? readMeta(root) : null);
      }
      const { EventEmitter } = require('node:events');
      const child = new EventEmitter();
      child.pid = 4242;
      child.unref = () => {};
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setImmediate(() => child.emit('close', 0, null));
      return child;
    },
  };
}

test('交錯：A 停在配圖計畫頁、B 接著準備，A 確認出片時用的是 A 自己的片長／標題／日期／字卡', async (t) => {
  const root = fixture(t);
  const A = job(root, '20261211-162344-aaaa');
  const B = job(root, '20261211-163000-bbbb', { status: 'queued', preparedAt: null });
  const 子程序 = 假子程序(root);
  const api = loadServer(root, { childProcess: 子程序, idleTimers: true });

  // A 的準備階段跑完（run.js --stop-before-render 寫好 meta），拍快照、停在 review
  write(applicationPath(root, 'public/heygen.mp4'), 'A 的講者影片');
  write(metaPath(root), META_A);
  api.snapshotWorkspace(api.getJob(A));
  // B 接著準備：清場 → run.js 的 transcribe／parse 重寫 meta → 拍快照
  api.clearWorkspaceInputs();
  write(applicationPath(root, 'public/heygen.mp4'), 'B 的講者影片');
  write(metaPath(root), META_B);
  api.snapshotWorkspace(api.getJob(B));

  // A 按確認，出片
  await assert.rejects(api.doRender(api.getJob(A)), /找不到輸出檔案/);   // 合成環境沒有成品檔
  assert.equal(子程序.出片時.length, 1, 'run.js --render-only 應該被叫起來一次');
  assert.deepEqual(子程序.出片時[0], META_A, '出片時工作區的 video-meta 必須是 A 自己的');
  assert.deepEqual(子程序.ffprobe, [], '快照有 meta 就照用，不重量片長');
});

test('清場只清空 video-meta 不刪檔（Remotion 靜態 import），也不留上一支的內容', (t) => {
  const root = fixture(t);
  write(metaPath(root), META_B);
  const api = loadServer(root);
  api.clearWorkspaceInputs();
  assert.ok(fs.existsSync(metaPath(root)), 'timeline.ts 等靜態 import 它，不能刪');
  const meta = readMeta(root);
  assert.equal(meta._cleared, true, '要換成清場佔位，不留 B 的內容');
  assert.equal(meta.titleText, '');
  assert.equal(meta.headerDate, '');
  // tsc 照 JSON 內容推型別：欄位要齊，不能是 {}（init.js 的空結構同形）
  assert.equal(typeof meta.heygenDurationSec, 'number');
  assert.equal(typeof meta.outroDurationSec, 'number');
});

test('舊快照沒有 video-meta：用這支自己的講者影片、稿件、準備日期與字卡重建，不沿用別支的', async (t) => {
  const root = fixture(t);
  const A = job(root, '20261211-162344-kk67');   // preparedAt 2026-12-11 16:20 台北
  const state = workFile(root, A, 'state');
  write(path.join(state, 'public', 'heygen.mp4'), 'A 的講者影片');
  write(path.join(state, 'public', 'outro.mp4'), '片尾');
  write(path.join(state, 'public', 'script.txt'), '反彈→反談\n===\n===\n今天大盤怎麼走\n===\n內文內文\n');
  write(path.join(state, 'public', 'claude-title.txt'), '今天大盤\n怎麼走\n');
  write(path.join(state, 'public', 'claude-facts.json'), META_A.factCards);
  write(path.join(state, 'src', 'subtitles.json'), { words: [] });
  // 工作區留著 B 的
  write(metaPath(root), META_B);

  const 子程序 = 假子程序(root, { 'heygen.mp4': '83.399', 'outro.mp4': '6.0' });
  const api = loadServer(root, { childProcess: 子程序, idleTimers: true });
  await assert.rejects(api.doRender(api.getJob(A)), /找不到輸出檔案/);

  assert.deepEqual(子程序.出片時[0], {
    heygenDurationSec: 83.4, outroDurationSec: 6, headerDate: '1211',
    titleText: '今天大盤\n怎麼走', factCards: META_A.factCards,
  });
  const log = fs.readFileSync(workFile(root, A, 'log.txt'), 'utf8');
  assert.match(log, /舊版製作快照沒有 video-meta/);
});

test('舊快照、midday：標題用稿件倒數第二段，不套 Claude 拆行，也沒有字卡欄位', async (t) => {
  const root = fixture(t);
  const A = job(root, '20261211-090000-mmmm', { template: 'midday', preparedAt: '2026-12-10T16:30:00.000Z' });
  const state = workFile(root, A, 'state');
  write(path.join(state, 'public', 'heygen.mp4'), '講者影片');
  write(path.join(state, 'public', 'script.txt'), '===\n盤中標題\n第二行\n===\n內文\n');
  write(path.join(state, 'public', 'claude-title.txt'), '不該\n被用到\n');
  write(metaPath(root), META_B);

  const 子程序 = 假子程序(root, { 'heygen.mp4': '45' });
  const api = loadServer(root, { childProcess: 子程序, idleTimers: true });
  await assert.rejects(api.doRender(api.getJob(A)), /找不到輸出檔案/);

  // 2026-12-10T16:30Z ＝ 台北 12/11 00:30 → 日期牌要照台北時間
  assert.deepEqual(子程序.出片時[0], {
    heygenDurationSec: 45, outroDurationSec: 0, headerDate: '1211', titleText: '盤中標題\n第二行',
  });
});

test('舊快照又量不到片長：不出片、說清楚怎麼補救，絕不拿別支的 meta 頂替', async (t) => {
  const root = fixture(t);
  const A = job(root, '20261211-162344-zzzz');
  write(path.join(workFile(root, A, 'state'), 'public', 'script.txt'), '===\n標題\n===\n內文\n');
  write(metaPath(root), META_B);

  const 子程序 = 假子程序(root, {});   // ffprobe 一律失敗
  const api = loadServer(root, { childProcess: 子程序, idleTimers: true });
  await assert.rejects(api.doRender(api.getJob(A)), /重新出片/);
  assert.equal(子程序.出片時.length, 0, '不能往下叫 run.js');
  assert.notDeepEqual(readMeta(root), META_B, '工作區不能留著別支的 meta');
});
