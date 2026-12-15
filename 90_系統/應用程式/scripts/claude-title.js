#!/usr/bin/env node
'use strict';

/**
 * Claude 排標題（大盤小報）：問 Claude 標題怎麼分白字、黃字，以及畫面上每一行怎麼折 → public/claude-title.json。
 *
 * 2026-11-12 使用者定案：「建立工作那標題改一行就好，之後給 Claude 自己辨識」（當時只分白黃，寫 claude-title.txt）。
 * 2026-12-15 使用者選「A＋B1」：連畫面上的每一行也由 Claude 排，渲染端照行整組放大（規則見 title-splitter.js）。
 * run.js 在一開始就背景執行（跟 HeyGen 平行，不多花時間）；parse-dapan-script.js 寫 video-meta 時
 * 看到這個檔、而且是這支的標題才用它。失敗、標題每行都放得下、或 CELL_PICKER=off → 不寫檔，
 * 渲染端照標點自己分、在詞與詞之間折（title-layout.ts）。
 * 不寫字幕、不碰其他欄位；回覆一定要跟原標題一字不差（title-splitter.js 的 parseReply 驗證）。
 *
 * 輸出：{ "title": 稿件標題, "white": [每一行], "yellow": [每一行], "whiteText", "yellowText" }
 * 用法：node scripts/claude-title.js [--script=public/script.txt] [--out=public/claude-title.json]
 */

const fs = require('node:fs');
const path = require('node:path');
const { workspaceRoot } = require('../../paths');

const ROOT = path.resolve(__dirname, '..');
try { require('dotenv').config({ path: path.join(workspaceRoot(ROOT), '.env'), quiet: true }); } catch (_) {}

const splitter = require('./title-splitter');

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return path.resolve(ROOT, hit ? hit.slice(name.length + 3) : fallback);
}

const SCRIPT = arg('script', 'public/script.txt');
const OUT = arg('out', 'public/claude-title.json');
/** 2026-12-15 以前的輸出（只有白黃兩行）。舊快照還會有；這裡照樣清掉，免得留給下一支 */
const LEGACY_OUT = path.join(path.dirname(OUT), 'claude-title.txt');

function done(msg) {
  console.log(msg);
  process.exit(0);
}

/** 跟 parse-dapan-script.js 同一個取法：「body 前一段」 */
function titleOf(raw) {
  const parts = raw.split('===');
  return parts.length >= 3 ? parts[parts.length - 2].trim() : '';
}

function main() {
  for (const f of [OUT, LEGACY_OUT]) { try { fs.unlinkSync(f); } catch (_) {} }   // 上一支留下的一定先清，不能套到別支的標題
  if ((process.env.CELL_PICKER || 'claude-cli').toLowerCase() === 'off') done('Claude 排標題：已關閉（CELL_PICKER=off），照標點切');
  let title = '';
  try { title = titleOf(fs.readFileSync(SCRIPT, 'utf-8')); } catch (e) { done(`Claude 排標題：讀不到稿件（${e.message}）`); }
  if (!title) done('Claude 排標題：稿件沒有標題段');
  if (!splitter.needsClaude(title)) done('Claude 排標題：標題本來就分好行、每行都放得下，照原樣');
  const { runClaude } = require('./claude-cli');
  const r = runClaude({ prompt: splitter.buildPrompt(title), system: splitter.SYSTEM_PROMPT, timeoutMs: 120000 });
  if (!r.ok) done(`Claude 排標題：失敗（${r.error}），照標點切`);
  const got = splitter.parseReply(r.text, title);
  if (!got) done(`Claude 排標題：回覆不合格（要一字不差、白黃各至少一行、最多 ${splitter.MAX_LINES} 行）：${r.text.slice(0, 160)}，照標點切`);
  fs.writeFileSync(OUT, JSON.stringify({ title, ...got }, null, 2) + '\n');
  done(`Claude 排標題：白「${got.white.join(' ／ ')}」黃「${got.yellow.join(' ／ ')}」`);
}

main();
