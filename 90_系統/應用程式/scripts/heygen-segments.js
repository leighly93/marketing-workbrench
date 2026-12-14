'use strict';

/**
 * 分段產講者（2026-12-14）的 ffmpeg 三件事，跟 HeyGen API 無關：
 *   cutAudio  ：從 MiniMax 音檔切出一段，送 HeyGen 對嘴用
 *   assemble  ：幾段講者影片 ＋ 整條 MiniMax 音檔 → 一支完整長度的 heygen.mp4
 *   splice    ：出片前補產的那段蓋回既有的 heygen.mp4
 *
 * 組回來的 heygen.mp4 跟以前「整支產」的檔案用法完全一樣（Remotion、備份、重新出片都不用改），
 * 差別只在被動態蓋住的那幾段：畫面停在前一段講者的最後一格（反正看不到）。
 *
 * 時間一律換成影格（30fps）再算：每段的長度用「下一段起點格 − 這段起點格」，
 * 跟 timeline.ts 的 frameSpan 同一個道理 —— 各自四捨五入會差一格，段數一多就累積成對嘴偏移。
 * 聲音不從 HeyGen 的段落拿，整條用 MiniMax 原檔：切段再接回去，接縫的聲音會有小斷點。
 */

const { execFileSync } = require('node:child_process');

const FPS = 30;
const frame = (sec) => Math.round(sec * FPS);

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
}

function probeDuration(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf-8' });
  return Number(out.trim()) || 0;
}

function probeSize(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
    '-of', 'csv=p=0:s=x', file], { encoding: 'utf-8' }).trim();
  const [w, h] = out.split('x').map(Number);
  if (!(w > 0 && h > 0)) throw new Error(`讀不到影片尺寸：${file}`);
  return { w, h };
}

/** 前 sec 秒的聲音 → 8kHz 單聲道樣本 */
function pcm(file, sec) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-t', String(sec), '-map', '0:a:0', '-ac', '1', '-ar', '8000',
    '-f', 's16le', '-'], { maxBuffer: 64 * 1024 * 1024 });
  return new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
}

/**
 * HeyGen 回來的影片，聲音比送去的音檔晚多少秒（正數＝晚）。用互相關找最對得上的位移。
 * 為什麼要量：HeyGen 解 mp3 不扣編碼延遲，回來的聲音整條晚 20～25 毫秒（2026-12 三支實測），
 * 嘴型對齊的是它自己的聲音。組片時聲音改用 MiniMax 原檔，就要往後推同樣的量，嘴型才對得上。
 */
function measureDelay(heygenFile, sentAudio, { sec = 8, maxMs = 200 } = {}) {
  const a = pcm(sentAudio, sec);
  const b = pcm(heygenFile, sec + maxMs / 1000);
  const maxLag = Math.round((maxMs / 1000) * 8000);
  const n = Math.min(a.length, b.length - maxLag);
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = Math.max(0, -lag); i < n; i++) sum += a[i] * b[i + lag];
    if (sum > bestScore) { bestScore = sum; best = lag; }
  }
  return best / 8000;
}

/** 切音檔：-ss/-to 放在 -i 後面才是逐樣本精準切，不會對齊到 mp3 的 frame 邊界 */
function cutAudio(src, start, end, out) {
  ffmpeg(['-i', src, '-ss', String(start), '-to', String(end), '-ac', '1', '-c:a', 'libmp3lame', '-q:a', '2', out]);
}

/**
 * 一段講者影片 → 剛好 n 格：先補長（HeyGen 回來的可能少一兩格）再切齊，
 * 之後再停在最後一格 hold 格（被動態蓋住的那段）。
 */
function partFilter(input, n, hold, size, lead = 0) {
  return `[${input}:v]fps=${FPS},scale=${size.w}:${size.h},setsar=1,tpad=stop_mode=clone:stop=${n + FPS},`
    + `trim=end_frame=${n},setpts=PTS-STARTPTS`
    + (hold > 0 || lead > 0 ? `,tpad=stop_mode=clone:stop=${hold}:start_mode=clone:start=${lead}` : '');
}

/**
 * @param {object} o
 * @param {string} o.audio     整條 MiniMax 音檔
 * @param {number} o.duration  成品長度（＝音檔長度）
 * @param {{start:number,end:number,file:string}[]} o.parts  依時間排序、互不重疊
 * @param {string} o.out
 * @param {string} [o.comment] 寫進 metadata 的 comment（加速記號，見 run.js stampSpedByMinimax）
 * @param {number} [o.audioDelaySec] 聲音整條往後推多少（＝HeyGen 回來的延遲，見 measureDelay）
 * @param {number} [o.gainDb]  音量調整：HeyGen 回來的聲音比 MiniMax 原檔小約 3.3 dB，照它調才跟以前一樣大聲
 */
function assemble({ audio, duration, parts, out, comment, audioDelaySec = 0, gainDb = 0 }) {
  if (!parts.length) throw new Error('assemble：沒有任何講者段落');
  const sorted = [...parts].sort((a, b) => a.start - b.start);
  const size = probeSize(sorted[0].file);
  const total = frame(duration);
  const chains = sorted.map((p, k) => {
    const from = frame(p.start);
    const to = Math.min(frame(p.end), total);
    const next = k + 1 < sorted.length ? frame(sorted[k + 1].start) : total;
    if (to <= from) throw new Error(`assemble：第 ${k + 1} 段長度是 0（${p.start}～${p.end}）`);
    if (next < to) throw new Error(`assemble：第 ${k + 1}、${k + 2} 段時間重疊`);
    // 第一段之前（片頭就被動態蓋住）：停在第一段的第一格
    return partFilter(k + 1, to - from, next - to, size, k === 0 ? from : 0) + `[v${k}]`;
  });
  const delayMs = Math.max(0, Math.round(audioDelaySec * 1000));
  const filter = chains.join(';') + ';' + sorted.map((_, k) => `[v${k}]`).join('') + `concat=n=${sorted.length}:v=1:a=0[v];`
    + `[0:a]adelay=${delayMs}:all=1,volume=${gainDb}dB[a]`;
  ffmpeg([
    '-i', audio, ...sorted.flatMap((p) => ['-i', p.file]),
    '-filter_complex', filter,
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k',
    '-t', String(total / FPS),
    ...(comment ? ['-metadata', `comment=${comment}`] : []),
    out,
  ]);
}

/**
 * 補產的那段蓋回去：只換那幾格的畫面，聲音與 metadata（加速記號）照原檔。
 */
function splice({ base, part, start, end, out }) {
  const size = probeSize(base);
  const from = frame(start);
  const n = frame(end) - from;
  if (n <= 0) throw new Error(`splice：長度是 0（${start}～${end}）`);
  const filter = `${partFilter(1, n, 0, size)},setpts=PTS+${from}/(${FPS}*TB)[p];`
    + `[0:v][p]overlay=eof_action=pass:enable='between(n,${from},${from + n - 1})'[v]`;
  ffmpeg([
    '-i', base, '-i', part,
    '-filter_complex', filter,
    '-map', '[v]', '-map', '0:a', '-map_metadata', '0',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'copy',
    out,
  ]);
}

module.exports = { FPS, cutAudio, assemble, splice, measureDelay, probeDuration, probeSize };
