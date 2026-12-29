'use strict';

// 分段產講者（2026-12-14）：被動態小影片整片蓋住的時間不產 HeyGen。
//
// 這支盯的是「算錯只能多產、不能少產」：
//   ① 跳過的範圍要往內縮掉淡入淡出與接縫緩衝，看得到講者的地方一格都不能少。
//   ② 做在結尾的動態一路跳到片尾（它不淡出）。
//   ③ 太短的跳過不值得多一支 HeyGen；太短的講者段要往旁邊借時間。
//   ④ 出片前檢查：動態被人改小、拿掉 → 那段要補產；兩次轉字幕的幾十毫秒差不算。

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { applicationPath } = require('../paths');

const app = applicationPath(path.resolve(__dirname, '../..'));
const C = require(path.join(app, 'scripts/avatar-coverage.js'));

/** 每個字剛好 0.2 秒：第 n 個字從 n×0.2 秒開始 */
function 字時間(n) {
  return Array.from({ length: n }, (_, i) => ({ start: +(i * 0.2).toFixed(2), end: +((i + 1) * 0.2).toFixed(2) }));
}

const 涵蓋 = (parts, t) => parts.some((p) => p.start <= t + 1e-9 && p.end >= t - 1e-9);

test('沒有動態：整支照產一段', () => {
  const r = C.planParts({ motions: [], times: 字時間(400), audioEnd: 80 });
  assert.deepEqual(r.parts, [{ start: 0, end: 80 }]);
  assert.equal(r.skippedSec, 0);
});

test('中間一段動態：只跳全亮又離接縫夠遠的部分', () => {
  // 字 50–114 → 10.0s～23.0s
  const r = C.planParts({ motions: [{ startCharIdx: 50, endCharIdx: 114 }], times: 字時間(400), audioEnd: 80 });
  const pad = C.MOTION_FADE_SEC + C.SEAM_PAD_SEC;
  assert.equal(r.skips.length, 1);
  assert.ok(r.skips[0].start >= 10 + pad - 1e-9, '跳過不能早於淡入完再留緩衝');
  assert.ok(r.skips[0].end <= 23 - pad + 1e-9, '跳過不能晚於淡出前留緩衝');
  assert.equal(r.parts.length, 2);
  // 淡入淡出期間講者看得到 → 一定要有
  for (const t of [0, 9.9, 10, 10.3, 22.7, 23, 40, 80]) assert.ok(涵蓋(r.parts, t), `${t}s 要有講者`);
});

test('跳過的範圍對齊影格時往內取整', () => {
  const r = C.planParts({ motions: [{ startCharIdx: 51, endCharIdx: 114 }], times: 字時間(400), audioEnd: 80 });
  const s = r.skips[0];
  assert.ok(Math.abs(s.start * C.FPS - Math.round(s.start * C.FPS)) < 1e-3);
  assert.ok(s.start >= 10.2 + C.MOTION_FADE_SEC + C.SEAM_PAD_SEC - 1e-9);
});

test('做在結尾的動態：一路跳到片尾，不留尾巴給 HeyGen', () => {
  // 400 個字 → 最後一個字結束在 80.0s；動態拖到最後一個字，影片 80.4s
  const r = C.planParts({ motions: [{ startCharIdx: 300, endCharIdx: 399 }], times: 字時間(400), audioEnd: 80.4 });
  assert.equal(r.parts.length, 1);
  assert.equal(r.skips[r.skips.length - 1].end, 80.4);
  assert.ok(r.parts[0].end >= 60 + C.MOTION_FADE_SEC + C.SEAM_PAD_SEC - 1e-9);
});

test('結尾判定：離最後一個字超過 5 個字就不算做在結尾', () => {
  const r = C.planParts({ motions: [{ startCharIdx: 300, endCharIdx: 390 }], times: 字時間(400), audioEnd: 80.4 });
  assert.ok(涵蓋(r.parts, 79), '動態結束後回到講者，要有講者');
  assert.ok(涵蓋(r.parts, 80.4));
});

test('出片前用 motion.generated.json 的 toEnd 旗標，不自己猜', () => {
  const m = [{ startCharIdx: 300, endCharIdx: 390, toEnd: true }];
  const r = C.planParts({ motions: m, times: 字時間(400), audioEnd: 80.4, toEndBy: 'flag' });
  assert.equal(r.skips[r.skips.length - 1].end, 80.4);
});

test('太短的動態不跳：多一支 HeyGen 不划算', () => {
  // 字 50–60 → 10.0～12.2s，扣掉兩邊 0.8 只剩 0.6 秒
  const r = C.planParts({ motions: [{ startCharIdx: 50, endCharIdx: 60 }], times: 字時間(400), audioEnd: 80 });
  assert.deepEqual(r.parts, [{ start: 0, end: 80 }]);
});

test('兩段動態中間只露一下講者：那一段講者至少留 MIN_PART_SEC', () => {
  // 動態 A 10.0～23.0s、動態 B 23.4～40.0s：中間能看到講者的只有一小段
  const r = C.planParts({
    motions: [{ startCharIdx: 50, endCharIdx: 114 }, { startCharIdx: 117, endCharIdx: 199 }],
    times: 字時間(400), audioEnd: 80,
  });
  for (const p of r.parts) assert.ok(p.end - p.start >= C.MIN_PART_SEC - 1e-9, `段 ${p.start}～${p.end} 太短`);
  for (const t of [22.7, 23, 23.2, 23.4, 23.7]) assert.ok(涵蓋(r.parts, t), `${t}s 是淡出淡入，要有講者`);
});

test('解不出時間的動態當作沒有（渲染端也不會貼）', () => {
  const r = C.planParts({ motions: [{ startCharIdx: 50, endCharIdx: 999 }], times: 字時間(400), audioEnd: 80 });
  assert.deepEqual(r.parts, [{ start: 0, end: 80 }]);
});

test('出片前檢查：時間一樣 → 不用補產', () => {
  const input = { motions: [{ startCharIdx: 50, endCharIdx: 114 }], times: 字時間(400), audioEnd: 80 };
  assert.deepEqual(C.missingParts(input, C.planParts(input).parts), []);
});

test('出片前檢查：兩次轉字幕差幾十毫秒不算缺', () => {
  const have = C.planParts({ motions: [{ startCharIdx: 50, endCharIdx: 114 }], times: 字時間(400), audioEnd: 80 }).parts;
  const shifted = 字時間(400).map((t) => ({ start: t.start + 0.05, end: t.end + 0.05 }));
  assert.deepEqual(C.missingParts({ motions: [{ startCharIdx: 50, endCharIdx: 114 }], times: shifted, audioEnd: 80 }, have), []);
});

test('2026-12-29 那支：動態結束時間差 0.33 秒，缺的部分被動態蓋住 → 不補產', () => {
  // 出片時算到動態 58.02～85.02s；第一次產了 0～58.7、84.533～90.216s，影片量到 90.2s
  const have = [{ start: 0, end: 58.7 }, { start: 84.533, end: 90.216 }];
  const input = (end) => ({ motions: [{ startCharIdx: 0, endCharIdx: 0 }], times: [{ start: 58.02, end }], audioEnd: 90.2 });
  assert.deepEqual(C.missingParts(input(85.02), have), []);
  // 再早到淡出時講者還沒接上（84.6 − 0.3 ＝ 84.3 就開始淡出）→ 真的看得到，要補
  const miss = C.missingParts(input(84.6), have);
  assert.equal(miss.length, 1);
  assert.equal(miss[0].end, 90.2);
});

test('出片前檢查：可跳的長度掉到 3 秒以下，看得到的地方都有講者 → 不能整支重產', () => {
  const at = (end) => ({ motions: [{ startCharIdx: 0, endCharIdx: 0 }], times: [{ start: 10, end }], audioEnd: 80, toEndBy: 'flag' });
  const have = C.planParts(at(14.7)).parts;
  assert.equal(have.length, 2);
  assert.equal(C.planParts(at(14.5)).parts.length, 1);
  assert.deepEqual(C.missingParts(at(14.5), have), []);
});

test('出片前檢查：動態被拿掉 → 中間那段要整段補產（接縫仍藏在原本的動態裡）', () => {
  const two = [{ startCharIdx: 50, endCharIdx: 114 }, { startCharIdx: 300, endCharIdx: 399 }];
  const have = C.planParts({ motions: two, times: 字時間(400), audioEnd: 80.4 }).parts;
  const miss = C.missingParts({ motions: [two[1]], times: 字時間(400), audioEnd: 80.4, toEndBy: 'rule' }, have);
  assert.equal(miss.length, 1);
  assert.equal(miss[0].start, 0);
});

// ── ffmpeg：切音檔、組片、補產（用合成的純色影片，不碰正式工作）──────────
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const S = require(path.join(app, 'scripts/heygen-segments.js'));

const 有ffmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } })();
const ff = (...a) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a]);
/** 某一秒那一格縮成 1×1 的顏色：紅／綠／藍哪個最大 */
function 顏色(file, t) {
  const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
    '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return r > g && r > b ? '紅' : g > b ? '綠' : '藍';
}
const 格數 = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
  '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f], { encoding: 'utf-8' }).trim());
function 純色(dir, name, color, sec, size = '320x180', fps = 25) {
  const f = path.join(dir, name);
  ff('-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=${fps}:d=${sec}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f);
  return f;
}

test('組片：片頭與中間被動態蓋住 → 長度照音檔、每段落在對的秒數、空檔停在前一格', { skip: !有ffmpeg && '沒有 ffmpeg' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '分段講者-'));
  const audio = path.join(dir, 'a.mp3');
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-c:a', 'libmp3lame', audio);
  // HeyGen 回來的長度、尺寸、fps 都可能跟要的不一樣：紅段少 0.04 秒、藍段多 0.06 秒
  const red = 純色(dir, 'r.mp4', 'red', 2.96);
  const blue = 純色(dir, 'b.mp4', 'blue', 3.06);
  const out = path.join(dir, 'o.mp4');
  S.assemble({ audio, duration: 10, parts: [{ start: 1, end: 4, file: red }, { start: 7, end: 10, file: blue }], out, comment: 'sped=測試' });
  assert.equal(格數(out), 300);
  assert.ok(Math.abs(S.probeDuration(out) - 10) < 0.05);
  assert.deepEqual([0.2, 1.5, 3.9, 5.5, 6.9, 7.1, 9.9].map((t) => 顏色(out, t)), ['紅', '紅', '紅', '紅', '紅', '藍', '藍']);

  // 補產 4～7 秒：只換那幾格，聲音與加速記號照舊
  const green = 純色(dir, 'g.mp4', 'green', 3, '640x360', 30);
  const out2 = path.join(dir, 'o2.mp4');
  S.splice({ base: out, part: green, start: 4, end: 7, out: out2 });
  assert.equal(格數(out2), 300);
  assert.deepEqual([3.9, 4.05, 6.95, 7.05].map((t) => 顏色(out2, t)), ['紅', '綠', '綠', '藍']);
  const tag = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=comment', '-of', 'csv=p=0', out2], { encoding: 'utf-8' }).trim();
  assert.equal(tag, 'sped=測試');

  // 切音檔：逐樣本切，不是對齊 mp3 frame
  const cut = path.join(dir, 'c.mp3');
  S.cutAudio(audio, 7, 10, cut);
  assert.ok(Math.abs(S.probeDuration(cut) - 3) < 0.06);
  fs.rmSync(dir, { recursive: true, force: true });
});
