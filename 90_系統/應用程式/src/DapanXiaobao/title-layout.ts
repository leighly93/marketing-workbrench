/**
 * 右側面板標題的排版（2026-11-12 使用者：「標題文字你也能放得好嗎？自動判斷第一句白色第二句黃色？」）。
 *
 * 2026-12-15 使用者看完比較圖選「A＋B1」：
 *   A. 畫面上的每一行由 Claude 排（scripts/claude-title.js → video-meta.json.titleLines），只切在詞與詞之間。
 *      以前 Claude 只分白黃，太長的那句由這裡從中間硬切，切出「為什麼跌的股／票」「愛普逆／勢飆」。
 *   B1. 整組同一個字級，填滿面板：寧可多排一行也不縮小；短標題放大到 TITLE_MAX_SIZE。
 *       （B2「白黃各自放大」沒選：白字通常比較短，會變成白字比黃字重點句還大。）
 *
 * 後備（沒有 titleLines、或對不上這支的標題）：
 *   1. 稿件標題段有換行 → 照換行分白黃（第一句白、其餘黃，配色在元件裡）。
 *   2. 只有一行且太長 → 在最靠近中間的標點後面拆成兩句；沒有標點就不拆（不在字詞中間硬切）。
 *      空白不當切點：「跌掉 800 點」的空白夾在數字旁邊，切了會把「800」跟「點」拆開。
 *   3. 還有放不下基準字級的行 → 從最寬那行開始折，最多 TITLE_MAX_LINES 行；
 *      切點優先標點，否則在詞與詞之間（瀏覽器內建的中文斷詞 Intl.Segmenter，沒有就只避開數字英文中間）。
 * 字寬用估的（沒有量字套件，不為這個加依賴）：中文／全形 1em、英數 0.62em、空白 0.3em。
 * ⚠️ scripts/title-splitter.js 有同一套 textEm 與 LINE_EM，改這裡要一起改。
 */

const PUNCT_RE = /[，。！？、：；,!?:;]/;
/** 行尾的這些標點畫面上不留（問號、驚嘆號是語氣，留著） */
const TRIM_END_RE = /[，、：；,:;]$/;
const WORDISH_RE = /[0-9A-Za-z.,%]/;

/** 一行的字寬上限（em）：面板寬 706px ÷（基準字級 74px × 1.08）。跟 title-splitter.js 的 LINE_EM 一致 */
export const TITLE_LINE_EM = 8.8;
export const TITLE_MAX_LINES = 4;
export const TITLE_LINE_HEIGHT = 1.3;
/** italic 與描邊多留的寬度 */
const STROKE_PAD = 1.08;

export type TitleRow = { text: string; group: number };

/** 第 k 個字是能切的標點：數字裡的千分位逗號、小數點不算（「2,548」「1.69」） */
function isCutPunct(chars: string[], k: number): boolean {
  const ch = chars[k];
  if (!PUNCT_RE.test(ch)) return false;
  if (/[,.:]/.test(ch) && /\d/.test(chars[k - 1] || '') && /\d/.test(chars[k + 1] || '')) return false;
  return true;
}

function charEm(ch: string): number {
  if (/\s/.test(ch)) return 0.3;
  if (/[\u0000-ÿ]/.test(ch)) return 0.62;
  return 1;
}

export function textEm(text: string): number {
  let w = 0;
  for (const ch of text) w += charEm(ch);
  return w;
}

const squash = (s: string) => String(s || '').replace(/\s+/g, '');

/** 只有一行而且超過 maxEm 才拆；切在最靠近中間的標點後面 */
export function splitTitle(title: string, maxEm = 9): string[] {
  const lines = title.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1) return lines;
  const line = lines[0];
  if (textEm(line) <= maxEm) return lines;
  const chars = [...line];
  const total = textEm(line);
  let best = -1;
  let bestDist = Infinity;
  let acc = 0;
  chars.forEach((ch, k) => {
    acc += charEm(ch);
    if (k === chars.length - 1 || !isCutPunct(chars, k)) return;
    const d = Math.abs(acc - total / 2);
    if (d < bestDist) { bestDist = d; best = k; }
  });
  if (best < 0) return lines;
  const a = chars.slice(0, best + 1).join('').trim().replace(TRIM_END_RE, '');
  const b = chars.slice(best + 1).join('').trim();
  return a && b ? [a, b] : lines;
}

/**
 * 第 k 個字後面是不是詞與詞的邊界。用瀏覽器內建的中文斷詞（Remotion 渲染跑在 Chrome，Node 也有）；
 * 沒有 Intl.Segmenter 時回 null，呼叫端只靠「不切在數字英文中間」。
 */
function wordBoundaries(chars: string[]): Set<number> | null {
  const Seg = (Intl as any).Segmenter;
  if (!Seg) return null;
  const ends = new Set<number>();
  let pos = 0;
  for (const s of new Seg('zh-Hant', { granularity: 'word' }).segment(chars.join(''))) {
    pos += [...(s.segment as string)].length;
    ends.add(pos - 1);
  }
  return ends;
}

/**
 * 一句切成兩段。切點：最靠近中間的標點後面；沒有標點就切在最靠近中間的詞與詞之間，
 * 不在數字或英文中間、不讓「開括號」留在行尾、「閉括號」跑到行首。切不了回 null。
 */
function cutOnce(line: string): [string, string] | null {
  const chars = [...line];
  const total = textEm(line);
  const words = wordBoundaries(chars);
  let best = -1;
  let bestScore = Infinity;
  let acc = 0;
  chars.forEach((ch, k) => {
    acc += charEm(ch);
    if (k === chars.length - 1) return;
    const next = chars[k + 1];
    const isPunct = isCutPunct(chars, k);
    if (!isPunct && (WORDISH_RE.test(ch) && WORDISH_RE.test(next))) return;
    if (!isPunct && words && !words.has(k)) return;
    if (/[「『（(]/.test(ch) || /[」』）)，。！？、：；]/.test(next)) return;
    const d = Math.abs(acc - total / 2);
    // 標點後面、開括號前面優先，除非離中間太遠（「台股收盤險守／「修正線」」，不要「台股收盤險／守…」）
    const score = isPunct || /[「『（(]/.test(next) ? d : d + total * 0.2;
    if (score < bestScore) { bestScore = score; best = k; }
  });
  if (best < 0) return null;
  const a = chars.slice(0, best + 1).join('').trim().replace(TRIM_END_RE, '');
  const b = chars.slice(best + 1).join('').trim();
  return a && b ? [a, b] : null;
}

/** 後備排行：標點分白黃，放不下基準字級的行從最寬的開始折，最多 TITLE_MAX_LINES 行 */
export function fallbackRows(title: string): TitleRow[] {
  const rows: TitleRow[] = splitTitle(title).map((text, group) => ({ text: text.replace(TRIM_END_RE, ''), group: Math.min(group, 1) }));
  while (rows.length < TITLE_MAX_LINES) {
    let widest = -1;
    rows.forEach((r, i) => {
      if (textEm(r.text) > TITLE_LINE_EM && (widest < 0 || textEm(r.text) > textEm(rows[widest].text))) widest = i;
    });
    if (widest < 0) break;
    const parts = cutOnce(rows[widest].text);
    if (!parts) break;
    rows.splice(widest, 1, { text: parts[0], group: rows[widest].group }, { text: parts[1], group: rows[widest].group });
  }
  return rows;
}

/** Claude 排好的行（video-meta.json.titleLines）能不能用：格式對、行數沒超過、接起來就是這支的標題 */
export function validTitleLines(lines: unknown, title: string): TitleRow[] | null {
  if (!Array.isArray(lines) || !lines.length || lines.length > TITLE_MAX_LINES) return null;
  const rows: TitleRow[] = [];
  for (const l of lines) {
    if (!l || typeof (l as any).text !== 'string' || !(l as any).text.trim()) return null;
    const group = (l as any).group === 1 ? 1 : 0;
    rows.push({ text: (l as any).text.trim().replace(TRIM_END_RE, ''), group });
  }
  if (squash(rows.map((r) => r.text).join('')).replace(/[，、：；,:;]/g, '')
    !== squash(title).replace(/[，、：；,:;]/g, '')) return null;
  return rows;
}

/**
 * 排版結果：每一行與整組字級。字級 = 下列最小值（整組同一個，B1）：
 *   maxSize、最寬那行塞進 maxWidthPx、全部行數塞進 maxHeightPx。
 */
export function layoutTitle(
  title: string,
  titleLines: unknown,
  opts: { maxWidthPx: number; maxHeightPx: number; maxSize: number },
): { rows: TitleRow[]; fontSize: number; byClaude: boolean } {
  const claude = validTitleLines(titleLines, title);
  const rows = claude || fallbackRows(title);
  const widest = Math.max(0, ...rows.map((r) => textEm(r.text)));
  if (!widest) return { rows, fontSize: opts.maxSize, byClaude: !!claude };
  const fontSize = Math.min(
    opts.maxSize,
    Math.floor(opts.maxWidthPx / (widest * STROKE_PAD)),
    Math.floor(opts.maxHeightPx / (rows.length * TITLE_LINE_HEIGHT)),
  );
  return { rows, fontSize, byClaude: !!claude };
}
