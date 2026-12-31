'use strict';

/**
 * Claude 排配圖的純邏輯（2026-11-12）—— 不碰檔案、不呼叫服務，測試在 90_系統/測試/Claude排配圖.test.js。
 *
 * 使用者定案（2026-11-12）：「連圖片辨識都由 Claude 來，APP 截圖都像 skill 那樣呈現，先不管人工的設定了」。
 * 第一步（這支）：Claude 看稿件的子句清單＋所有截圖，決定**哪張圖配哪幾個子句**，並給卡片上方的小標題；
 * 同時決定動態小影片放哪（2026-11-12 使用者定案：開頭一段、結尾總結一段，整支不要 3 段）。
 * 第二步（cell-picker.js 的 withCrop）：每段再各問一次要裁哪一塊做卡片、金框框哪裡。
 * 子句的切法與字元索引一律來自 auto-shot.js --sentences，這裡不另切一套。
 */

const SYSTEM_PROMPT =
  '你是財經短影音的剪輯助手：幫每張 APP 截圖找到旁白正在講它的那幾句。只輸出 JSON，不要說明文字，不要 markdown 圍欄。';

/** 截圖上的 OCR 文字摘要，幫它對得上旁白（太長的截掉） */
function ocrSummary(words, max = 160) {
  const t = (Array.isArray(words) ? words : []).map((w) => String(w.t || '').trim()).filter(Boolean).join(' ');
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * @param units  [{ i, text, startCharIdx, endCharIdx }]（auto-shot --sentences 的 units）
 * @param images [{ file, label, ocr }]，順序就是附圖的順序
 */
/** 開頭／結尾動態可以挑的子句範圍：前 25%、後 25%（至少各 3 句） */
function motionWindows(units) {
  const n = units.length;
  const k = Math.max(3, Math.ceil(n * 0.25));
  return { head: units.slice(0, Math.min(n, k)), tail: units.slice(Math.max(0, n - k)) };
}

/**
 *   outlook  結尾「明天要看的事」（outlook.js 的 findOutlook）：{ from, to } 是 units 的陣列位置。
 *            有的話那幾句固定做成明日觀察動畫（2026-11-16），Claude 只挑開頭那段動態。
 *   images[].hint  檔名提示（shot-name-hints.js）：{ from, to } 同上，那張圖一定配那幾句。
 */
function buildPrompt({ units, images, note = '', outlook = null, lessons = [], blocks = false }) {
  const win = motionWindows(units);
  const range = (list) => (list.length ? `U${list[0].i}～U${list[list.length - 1].i}` : '（無）');
  const span = (r) => (r.from === r.to ? `U${units[r.from].i}` : `U${units[r.from].i}～U${units[r.to].i}`);
  const hinted = images.filter((im) => im.hint);
  return [
    `這支財經短影音附了 ${images.length} 張 APP 截圖（依序是：${images.map((im) => im.label).join('、')}）。`,
    '下面是旁白，切成子句、每句有編號 U：',
    units.map((u) => `U${u.i}：${u.text}`).join('\n'),
    '',
    '每張截圖上 OCR 讀到的字（幫你對照，以圖為準）：',
    images.map((im) => `${im.label}：${im.ocr || '（沒讀到字）'}`).join('\n'),
    '',
    '"image" 請照抄上面的檔名（含副檔名，例「shot11.png」）；附圖的順序就是上面列的順序。',
    '',
    ...(hinted.length ? [
      '剪輯師用截圖的原始檔名指定了出現位置，**這幾張一定照指定的句子配**（可以往前後多配一兩句，但不能移走、也不能拿別張圖蓋掉）：',
      hinted.map((im) => `${im.file}（原檔名「${im.hint.name}」）→ ${span(im.hint)}`
        + (im.hint.order ? `（同一段話的第 ${im.hint.order[0]}／${im.hint.order[1]} 張，照順序接著出現，不要合併成一段）` : '')).join('\n'),
      '',
    ] : []),
    ...(outlook ? [
      `${span(outlook)} 是「明天要看的事」，已經固定做成明日觀察動畫（會蓋住整個畫面）：截圖、動態卡片、補充字卡都**不要**放在這幾句。`,
      '',
    ] : []),
    '請決定每張截圖要在旁白講到哪幾句時出現：',
    '1. 只有旁白**正在講圖上的內容**（圖上的數字、個股、指數、表格項目）才配圖；開場、結論、抽象評論、圖上沒有的東西不要配。',
    '2. 一段配 1～4 個連續子句。同一張圖**連續**講好幾項（例：「聯發科大漲、台達電漲停、日月光也強彈」）要合成**一段**，',
    '   title 用總稱（例：「電子股強彈」）—— 影片裡是同一張卡片、金框跟著旁白往下移。中間隔了別的內容才分成兩段。',
    '3. 段落不能重疊，照旁白順序排。沒有適合的句子的截圖可以不用。',
    '   同一個內容同時有「整頁截圖」和「只截那一塊的精簡圖」（例：整頁營收頁 vs 只有營收表格的圖）時，**優先用精簡的那張**——做成卡片會大很多、看得清楚。',
    '4. title 是卡片上方的小標題，2～8 個字，點出這段在看什麼（例：「加權指數」「今日漲停」「台積電貢獻」「量能觀察」），不要整句旁白。',
    '',
    '另外選「動態卡片」（重點整理的動畫字卡，會蓋住整個畫面）的位置：',
    outlook
      ? `5. **只要開頭 1 段**（結尾已經是明日觀察動畫），只能在 ${range(win.head)} 裡挑。`
      : `5. **剛好 2 段：開頭一段、結尾總結一段**，整支不要第 3 段。開頭那段只能在 ${range(win.head)} 裡挑，結尾那段只能在 ${range(win.tail)} 裡挑。`,
    '6. 每段 2～6 個連續子句，挑適合整理成重點的句子（關鍵數字、結論、明天要注意的事），**不能跟上面的截圖段重疊**。',
    '',
    '另外選「補充字卡」（講者畫面上、字幕正上方跳出的小數字卡，例：「外資賣超 816億｜投信買超 88.7億」）：',
    '7. 只放在**沒有配截圖、也不在動態卡片裡**的子句；旁白講到具體的「主詞＋數字」（法人買賣超、漲跌幅、家數、成交金額…）才放。整支 0～3 張，寧少勿多。',
    '8. 每張 1～2 項，每項 label 是主詞（2～6 字，例「外資賣超」「上漲家數」），value 是數字加單位（例「816億」「3.6倍」「-5.4%」），**數字一定要照旁白原文**，不能自己算或換單位。',
    '9. tone：漲、買超、增加 → "up"（紅）；跌、賣超、減少、虧損 → "down"（綠）；其他 → "gold"。from／to 指出那句話的子句範圍（1～3 句）。',
    '',
    ...(blocks ? blockPromptLines() : []),
    // 以前排錯被人改過的（2026-11-17 第三階段，scripts/claude-lessons.js）
    ...(lessons.length ? [require('./claude-lessons').planLessonsText(lessons), ''] : []),
    ...(note ? [
      `剪輯師對這支片的指示（優先照做；但動態仍是開頭、結尾各一段，段落不能重疊，格式照下面）：${note}`,
      '',
    ] : []),
    // 範例的檔名用這支實際的第一張圖：寫死 shot1.jpg 時，素材是 .png 的那支 Claude 照抄 .jpg，整批對不上（2026-11-12 7eov）
    `只輸出 JSON：{"segments":[{"image":${JSON.stringify((images[0] && images[0].file) || 'shot1.png')},"from":"U3","to":"U4","title":"加權指數","why":"一句話"}],`
      + (outlook ? '"motions":[{"from":"U0","to":"U2","why":"開頭"}],'
        : '"motions":[{"from":"U0","to":"U2","why":"開頭"},{"from":"U40","to":"U43","why":"結尾總結"}],')
      + '"facts":[{"from":"U20","to":"U21","items":[{"label":"外資賣超","value":"816億","tone":"down"},{"label":"投信買超","value":"88.7億","tone":"up"}]}]'
      + (blocks ? ',"blocks":[{"kind":"tug","from":"U12","to":"U13","left":{"label":"上漲","value":"620檔","tone":"up"},"right":{"label":"下跌","value":"1,050檔","tone":"down"}}]}' : '}'),
  ].join('\n');
}

function lastJsonObject(text) {
  return require('./cell-picker').lastJsonObject(text);
}

/**
 * 解析並驗證：圖要存在、子句要存在、from ≤ to、最多 4 句、段落不重疊（重疊的後者丟掉）。
 * 回傳 [{ src, startCharIdx, endCharIdx, title, why }]，照字元位置排序；格式不對回 null。
 */
function parseReply(text, { units, files }) {
  const o = lastJsonObject(text);
  if (!o || !Array.isArray(o.segments)) return null;
  const byId = new Map(units.map((u) => [`U${u.i}`, u]));
  const order = new Map(units.map((u, k) => [`U${u.i}`, k]));
  const segs = [];
  for (const s of o.segments) {
    const image = s ? resolveImage(s.image, files) : null;
    if (!image) continue;
    const from = String(s.from); const to = String(s.to || s.from);
    if (!byId.has(from) || !byId.has(to)) continue;
    let a = order.get(from); let b = order.get(to);
    if (a > b) [a, b] = [b, a];
    if (b - a > 3) b = a + 3;
    const ua = units[a]; const ub = units[b];
    if (ua.startCharIdx == null || ub.endCharIdx == null) continue;
    const title = typeof s.title === 'string' ? s.title.trim().replace(/[「」"]/g, '').slice(0, 10) : '';
    segs.push({
      src: image,
      startCharIdx: ua.startCharIdx,
      endCharIdx: ub.endCharIdx,
      title,
      why: typeof s.why === 'string' ? s.why.trim().slice(0, 200) : '',
    });
  }
  segs.sort((x, y) => x.startCharIdx - y.startCharIdx);
  const out = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev && s.startCharIdx <= prev.endCharIdx) continue;
    out.push(s);
  }
  return mergeSameImage(out, units);
}

/**
 * Claude 回的圖名 → 實際檔名。先比完整檔名；對不上就比去掉副檔名（shot1.jpg ↔ shot1.png，大小寫不計）；
 * 再不行就認「圖2」這種編號（files 的順序就是附圖順序）。都對不上回 null。
 * 2026-11-12 7eov：Claude 照抄 prompt 範例回 shot1.jpg，實際是 shot1.png，整支被判成「沒有句子適合配圖」。
 */
function resolveImage(name, files) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  if (files.includes(raw)) return raw;
  const stem = (f) => String(f).replace(/\.[A-Za-z0-9]+$/, '').toLowerCase();
  const byStem = files.filter((f) => stem(f) === stem(raw));
  if (byStem.length === 1) return byStem[0];
  const m = raw.match(/^圖\s*(\d+)/);
  if (m && files[Number(m[1]) - 1]) return files[Number(m[1]) - 1];
  return null;
}

/**
 * 同一張圖、中間沒有夾別的子句的相鄰段落併成一段（標題用第一段的）。
 * Claude 有時會把「聯發科、台達電、日月光」拆成三段，影片就會變成同一張圖左右輪播三次；
 * 使用者要的是同一張卡片、金框往下移（2026-11-12）。併完最多 6 個子句。
 */
function mergeSameImage(segs, units) {
  const unitsIn = (a, b) => units.filter((u) => u.startCharIdx >= a && u.endCharIdx <= b).length;
  const out = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    const between = prev ? units.filter((u) => u.startCharIdx > prev.endCharIdx && u.endCharIdx < s.startCharIdx).length : 1;
    if (prev && prev.src === s.src && between === 0 && unitsIn(prev.startCharIdx, s.endCharIdx) <= 6) {
      prev.endCharIdx = s.endCharIdx;
      continue;
    }
    out.push({ ...s });
  }
  return out;
}

/**
 * 動態卡片的位置：子句要存在、最多 8 句、不能跟截圖段或彼此重疊；超過 2 段只留最前與最後。
 * 回傳 [{ startCharIdx, endCharIdx, why }]，排不出來回空陣列。
 */
function parseMotions(text, { units, segments, outlook = null }) {
  const fixed = outlook ? outlookMotion(outlook, units) : null;
  const o = lastJsonObject(text);
  if (!o || !Array.isArray(o.motions)) return fixed ? [fixed] : [];
  const order = new Map(units.map((u, k) => [`U${u.i}`, k]));
  const taken = (segments || []).map((s) => [s.startCharIdx, s.endCharIdx]);
  const overlaps = (a, b) => taken.some(([x, y]) => !(b < x || a > y));
  const out = [];
  const list = o.motions
    .map((m) => {
      if (!m || !order.has(String(m.from))) return null;
      let a = order.get(String(m.from));
      let b = order.has(String(m.to)) ? order.get(String(m.to)) : a;
      if (a > b) [a, b] = [b, a];
      if (b - a > 7) b = a + 7;
      return { startCharIdx: units[a].startCharIdx, endCharIdx: units[b].endCharIdx,
        why: typeof m.why === 'string' ? m.why.trim().slice(0, 200) : '' };
    })
    .filter((m) => m && m.startCharIdx != null && m.endCharIdx != null)
    .sort((x, y) => x.startCharIdx - y.startCharIdx);
  // 開頭那段要落在前 25% 的子句裡、結尾那段落在後 25%，不在範圍內的不採用
  const win = motionWindows(units);
  const inWin = (m, list) => list.length > 0
    && m.startCharIdx >= list[0].startCharIdx && m.endCharIdx <= list[list.length - 1].endCharIdx;
  // 明日觀察的位置是程式定的：Claude 排在那裡的動態一律讓開
  if (fixed) taken.push([fixed.startCharIdx, fixed.endCharIdx]);
  for (const m of list) {
    if (overlaps(m.startCharIdx, m.endCharIdx)) continue;
    if (!inWin(m, win.head) && !inWin(m, win.tail)) continue;
    taken.push([m.startCharIdx, m.endCharIdx]);
    out.push(m);
  }
  const head = out.find((m) => inWin(m, win.head));
  if (fixed) return [head, fixed].filter(Boolean);
  const tail = [...out].reverse().find((m) => inWin(m, win.tail) && m !== head);
  return [head, tail].filter(Boolean);
}

/**
 * 明日觀察那段動態（claude-motion.json 的一筆）：kind 讓 render-motion 一定做成 outlook 卡片；
 * markers 是旁白裡的序號（第一、第二…），count 有值＝明確的件數。
 */
function outlookMotion(outlook, units) {
  return {
    startCharIdx: units[outlook.from].startCharIdx,
    endCharIdx: units[outlook.to].endCharIdx,
    kind: 'outlook',
    ...(outlook.markers && outlook.markers.length ? { markers: outlook.markers } : {}),
    ...(outlook.count ? { count: outlook.count } : {}),
    why: '結尾明日觀察（程式偵測）',
  };
}

/**
 * 截圖段讓開一個固定範圍（明日觀察）：整段在裡面的丟掉；只蓋到頭或尾的，裁到範圍外最近的子句。
 * 回傳 { kept, dropped }，kept 照字元位置排序。
 */
function clipSegments(segments, range, units) {
  if (!range) return { kept: segments.slice(), dropped: [] };
  const a = range.startCharIdx; const b = range.endCharIdx;
  const kept = []; const dropped = [];
  for (const s of segments) {
    if (s.endCharIdx < a || s.startCharIdx > b) { kept.push(s); continue; }
    if (s.startCharIdx < a) {
      const before = units.filter((u) => u.endCharIdx < a && u.startCharIdx >= s.startCharIdx);
      if (before.length) { kept.push({ ...s, endCharIdx: before[before.length - 1].endCharIdx }); continue; }
    } else if (s.endCharIdx > b) {
      const after = units.filter((u) => u.startCharIdx > b && u.endCharIdx <= s.endCharIdx);
      if (after.length) { kept.push({ ...s, startCharIdx: after[0].startCharIdx }); continue; }
    }
    dropped.push(s);
  }
  kept.sort((x, y) => x.startCharIdx - y.startCharIdx);
  return { kept, dropped };
}

/**
 * 檔名提示一定照做（2026-11-16 使用者：截圖檔名寫旁白的一小段原文＝這張圖在那裡出現）。
 *   hints [{ file, from, to, name }]（from／to 是 units 的陣列位置）
 * Claude 已經把那張圖配在包含提示句的位置 → 照它的（它可能多配了前後一兩句）；
 * 否則用提示的句子新增一段，別張圖蓋到這幾句的就裁開或讓出。小標題沿用 Claude 給那張圖的，沒有就用檔名。
 */
function applyHints(segments, hints, units) {
  let segs = segments.map((s) => ({ ...s }));
  // 同一段切給好幾張的（h.group）：共用一個小標題，疊起來時才有一個總標題（取 Claude 給這組任一張、或蓋到那段的標題）
  const groupTitle = {};
  for (const h of hints || []) {
    if (!h.group || groupTitle[h.group]) continue;
    const mates = (hints || []).filter((x) => x.group === h.group).map((x) => x.file);
    const [g0, g1] = h.group.split('-').map(Number);
    const a = units[g0].startCharIdx; const b = units[g1].endCharIdx;
    const hit = segs.find((s) => s.title && mates.includes(s.src))
      || segs.find((s) => s.title && s.startCharIdx <= b && s.endCharIdx >= a);
    if (hit) groupTitle[h.group] = hit.title;
  }
  for (const h of hints || []) {
    const a = h.startCharIdx ?? units[h.from].startCharIdx; const b = h.endCharIdx ?? units[h.to].endCharIdx;
    // 同一段切給好幾張的（h.order）一定照切好的位置，Claude 配得比較大也不沿用，否則會蓋到下一張
    const covers = !h.order && segs.find((s) => s.src === h.file && s.startCharIdx <= a && s.endCharIdx >= b);
    if (covers) continue;
    const same = segs.find((s) => s.src === h.file);
    const seg = { src: h.file, startCharIdx: a, endCharIdx: b,
      title: (h.group && groupTitle[h.group]) || (same && same.title) || String(h.name || '').slice(0, 8).replace(/[、，,。；;：:\s]+$/, ''), why: `檔名指定（${h.name}）`, hinted: true, ...(h.group ? { group: h.group } : {}) };
    const { kept } = clipSegments(segs, seg, units);
    segs = kept.concat(seg).sort((x, y) => x.startCharIdx - y.startCharIdx);
  }
  return mergeSameImage(segs, units);
}

/**
 * 補充字卡（2026-11-13 使用者選定，cmoney-ad-subtitles skill 的「補充數字字卡」）：
 * 講者畫面、字幕正上方的小數字卡，只放在沒配截圖、也沒動態的句子。
 * 驗證：子句要存在、最多 3 句；不能跟截圖段、動態段或彼此重疊；每項 label 2～6 字、value 要有數字，
 * 而且 value 裡的數字（去掉逗號）一定要出現在那幾句旁白裡 —— 財經影片放錯數字比少一張卡嚴重。
 * 整支最多 3 張。回傳 [{ startCharIdx, endCharIdx, items: [{ label, value, tone }] }]。
 *   taken：[{ startCharIdx, endCharIdx }]（最終的截圖段＋動態段）
 */
const FACT_TONES = ['up', 'down', 'gold'];
function parseFacts(text, { units, taken = [] }) {
  const o = lastJsonObject(text);
  if (!o || !Array.isArray(o.facts)) return [];
  const order = new Map(units.map((u, k) => [`U${u.i}`, k]));
  const busy = taken.map((t) => [t.startCharIdx, t.endCharIdx]);
  const overlaps = (a, b) => busy.some(([x, y]) => !(b < x || a > y));
  const digits = (str) => String(str).replace(/[,，\s]/g, '');
  const out = [];
  const cands = o.facts.map((f) => {
    if (!f || !order.has(String(f.from))) return null;
    let a = order.get(String(f.from));
    let b = order.has(String(f.to)) ? order.get(String(f.to)) : a;
    if (a > b) [a, b] = [b, a];
    if (b - a > 2) return null;
    const said = digits(units.slice(a, b + 1).map((u) => u.text).join(''));
    const items = (Array.isArray(f.items) ? f.items : []).slice(0, 2).map((it) => {
      const label = String((it && it.label) || '').trim();
      const value = String((it && it.value) || '').trim();
      const nums = value.match(/\d[\d,]*(?:\.\d+)?/g) || [];
      if ([...label].length < 2 || [...label].length > 6 || !value || [...value].length > 9 || !nums.length) return null;
      if (!nums.every((n) => said.includes(digits(n)))) return null;
      return { label, value, tone: FACT_TONES.includes(it.tone) ? it.tone : 'gold' };
    });
    if (!items.length || items.some((x) => !x)) return null;
    return { startCharIdx: units[a].startCharIdx, endCharIdx: units[b].endCharIdx, items };
  }).filter((f) => f && f.startCharIdx != null && f.endCharIdx != null)
    .sort((x, y) => x.startCharIdx - y.startCharIdx);
  for (const f of cands) {
    if (out.length >= 3 || overlaps(f.startCharIdx, f.endCharIdx)) continue;
    busy.push([f.startCharIdx, f.endCharIdx]);
    out.push(f);
  }
  return out;
}

/**
 * 活潑版的動態積木（2026-12-31，畫面在 src/DapanXiaobao/LivelyBlocks.tsx，規則見 02_影片模板/大盤小報/活潑版基準.md）。
 * 講者畫面下半部的深色面板，只放在沒配截圖、也不在動態卡片裡的句子。六種：
 *   stat     一個大數字＋小標，可加一個章      { label, value, tone, tag? }
 *   tug      兩個數字拉鋸（上漲／下跌家數）    { left:{label,value,tone}, right:{...} }
 *   compare  兩列對比條                        { rows:[{label,value,tone}×2] }
 *   streak   連續方塊（連四買、轉賣）          { label, runs:[{text,count,tone}], result?:{label,value,tone} }
 *   banner   段落橫幅                          { text }
 *   stamps   2～3 個名稱各蓋一個章            { title?, names:[...], stamp, tone }
 * 小元件（2026-12-31 使用者：「加標籤、章這類小元件」；貼在講者畫面上、不是面板，另計 BLOCK_SMALL_MAX 個）：
 *   chip     小標籤，可帶一個重點詞            { text, value?, tone }
 *   stamp    一句結論蓋章                      { text, tone }
 */
const BLOCK_MAX = 6;
const BLOCK_SMALL_MAX = 6;
const SMALL_KINDS = ['chip', 'stamp'];
function blockPromptLines() {
  return [
    '另外選「動態積木」（講者畫面下半部的動畫面板，比補充字卡大、更有畫面感）：',
    `B1. 只放在**沒有配截圖、也不在動態卡片裡**的子句，每塊 1～3 個連續子句；整支 0～${BLOCK_MAX} 塊，彼此不重疊。同一句話放了積木就不要再放補充字卡。`,
    'B2. 有適合的句子才放，寧少勿多。六種 kind，挑最貼切的：',
    '    "stat"：一個重點數字。{"label":"成交量","value":"5,820億","tone":"up","tag":"近一個月最大"}（tag 可省略，要是旁白裡的原話）',
    '    "tug"：兩個相對的數字比大小（上漲／下跌家數、買超／賣超）。{"left":{"label":"上漲","value":"620檔","tone":"up"},"right":{"label":"下跌","value":"1,050檔","tone":"down"}}',
    '    "compare"：兩個數字的落差（大盤 vs 扣掉某檔、今天 vs 昨天）；其中一個可以是前面旁白講過的數字。{"rows":[{"label":"加權指數","value":"-1.2%","tone":"down"},{"label":"櫃買指數","value":"-2.6%","tone":"down"}]}，要強調的放第二列',
    '    "streak"：連續幾天同方向後反轉。{"label":"投信買賣超","runs":[{"text":"賣","count":3,"tone":"down"},{"text":"買","count":1,"tone":"up"}],"result":{"label":"轉為買超","value":"52億","tone":"up"}}（text 一個字；count 要是旁白講的天數）',
    '    "banner"：換話題的那一句（例「接著看籌碼面」）。{"text":"接著看籌碼面！"}，4～10 個字，**照旁白原文**，只能加減標點；只配 1 個子句，整支最多 2 個',
    '    "stamps"：旁白連續點名 2～3 檔個股或族群、而且沒有截圖。{"title":"航運股","names":["長榮","陽明"],"stamp":"大漲","tone":"up"}，names 與 stamp 都要是旁白裡的原話',
    `    另外有兩種「小元件」（貼在講者身上的小字，不是面板；跟上面六種分開算，整支 0～${BLOCK_SMALL_MAX} 個，一樣不能跟截圖、動態、其他積木重疊，每個配 1～2 個子句）：`,
    '    "chip"：小標籤，點出這句在講什麼。{"text":"昨晚美股","value":"收黑","tone":"down"}（text 2～8 個字；value 可省略、1～8 個字，是這句的重點詞或數字；兩者都要是旁白裡的原話）',
    '    "stamp"：一句結論蓋章（站上、跌破、創高、沒跟上這類判斷句）。{"text":"站回 21,000","tone":"up"}，3～10 個字，**照旁白原文**，只能加減標點空白',
    '    小元件適合放在面板與截圖之間的空檔，讓畫面不要一直只有講者；但一句話只是過場、沒有重點詞就不要放。',
    '    （以上範例的數字與名稱都是假的，只示範格式，**不要照抄**。）',
    'B3. **所有數字一定要照旁白原文**，不能自己算、不能換單位、不能補旁白沒講的數字；label 2～8 個字。',
    'B4. tone 同補充字卡：漲、買超、增加 → "up"；跌、賣超、減少、萎縮 → "down"；其他 → "gold"。',
    '',
  ];
}

const CN_NUM = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
/**
 * 解析並驗證動態積木。驗證不過的那一塊直接丟掉（財經影片放錯數字比少一塊嚴重）：
 *   子句要存在、最多 3 句（banner 1 句）；不能跟 taken（截圖段＋動態段）或彼此重疊；
 *   value 裡的每個數字（去逗號）都要出現在那幾句旁白裡（compare 例外：兩列都要是整支旁白講過的，至少一列在這幾句）；banner／names／stamp／tag 要是旁白裡的原話（不計標點空白）；
 *   streak 的 count 大於 1 時，那個數字（阿拉伯或中文）要出現在旁白裡。
 * 整支面板最多 BLOCK_MAX 塊、banner 最多 2 個、小元件（chip／stamp）另計最多 BLOCK_SMALL_MAX 個。回傳 [{ kind, startCharIdx, endCharIdx, ... }]，照字元位置排序。
 */
function parseBlocks(text, { units, taken = [] }) {
  const o = lastJsonObject(text);
  if (!o || !Array.isArray(o.blocks)) return [];
  const order = new Map(units.map((u, k) => [`U${u.i}`, k]));
  const busy = taken.map((t) => [t.startCharIdx, t.endCharIdx]);
  const overlaps = (a, b) => busy.some(([x, y]) => !(b < x || a > y));
  const digits = (str) => String(str).replace(/[,，\s]/g, '');
  const plain = (str) => String(str).replace(/[\s，,。、！!？?：:；;「」『』（）()…—\-+＋%％]/g, '');
  const len = (str) => [...String(str)].length;
  const tone = (t) => (FACT_TONES.includes(t) ? t : 'gold');
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const saidAll = digits(units.map((u) => u.text).join(''));

  const cands = o.blocks.map((b) => {
    if (!b || !order.has(String(b.from))) return null;
    let a = order.get(String(b.from));
    let z = order.has(String(b.to)) ? order.get(String(b.to)) : a;
    if (a > z) [a, z] = [z, a];
    if (z - a > (b.kind === 'banner' ? 0 : SMALL_KINDS.includes(b.kind) ? 1 : 2)) return null;
    const saidRaw = units.slice(a, z + 1).map((u) => u.text).join('');
    const said = digits(saidRaw);
    const saidPlain = plain(saidRaw);
    const numsIn = (value, where) => {
      const nums = String(value).match(/\d[\d,]*(?:\.\d+)?/g) || [];
      return nums.length > 0 && nums.every((n) => where.includes(digits(n)));
    };
    const numsOk = (value) => numsIn(value, said);
    const spoken = (s, min, max) => len(s) >= min && len(s) <= max && plain(s).length > 0 && saidPlain.includes(plain(s));
    const val = (v, maxLabel = 8, where = said) => {
      const label = str(v && v.label); const value = str(v && v.value);
      if (len(label) < 2 || len(label) > maxLabel || !value || len(value) > 10 || !numsIn(value, where)) return null;
      return { label, value, tone: tone(v.tone) };
    };
    const base = { startCharIdx: units[a].startCharIdx, endCharIdx: units[z].endCharIdx };
    if (base.startCharIdx == null || base.endCharIdx == null) return null;
    switch (b.kind) {
      case 'stat': {
        const v = val(b);
        if (!v) return null;
        const tag = str(b.tag);
        return { kind: 'stat', ...base, ...v, ...(tag && spoken(tag, 2, 8) ? { tag } : {}) };
      }
      case 'tug': {
        const l = val(b.left, 6); const r = val(b.right, 6);
        return l && r ? { kind: 'tug', ...base, left: l, right: r } : null;
      }
      case 'compare': {
        // 對比的另一個數字常常是前面講過的（例：開頭講「漲幅0.78%」，後面才講「扣掉台積電只漲0.1%」，
        // 2026-12-31 實排）：兩列的數字都要是這支旁白講過的原文，而且至少一列就在這幾句裡。
        const list = (Array.isArray(b.rows) ? b.rows : []).slice(0, 2);
        const rows = list.map((r) => val(r, 8, saidAll));
        if (rows.length !== 2 || !rows.every(Boolean) || !list.some((r) => numsOk(str(r && r.value)))) return null;
        return { kind: 'compare', ...base, rows };
      }
      case 'streak': {
        const label = str(b.label);
        const runs = (Array.isArray(b.runs) ? b.runs : []).slice(0, 3).map((r) => {
          const t = str(r && r.text); const n = Number(r && r.count);
          if (len(t) !== 1 || !Number.isInteger(n) || n < 1 || n > 8) return null;
          const said1 = n === 1 || said.includes(String(n)) || Object.entries(CN_NUM).some(([c, v]) => v === n && saidRaw.includes(c));
          return said1 ? { text: t, count: n, tone: tone(r.tone) } : null;
        });
        if (len(label) < 2 || len(label) > 8 || runs.length < 2 || runs.some((r) => !r)) return null;
        if (runs.reduce((s, r) => s + r.count, 0) > 8 || !runs.some((r) => r.count > 1)) return null;
        const result = b.result ? val(b.result) : null;
        return { kind: 'streak', ...base, label, runs, ...(result ? { result } : {}) };
      }
      case 'banner': {
        const t = str(b.text);
        return spoken(t, 4, 10) ? { kind: 'banner', ...base, text: t } : null;
      }
      case 'stamps': {
        const names = (Array.isArray(b.names) ? b.names : []).map(str).filter(Boolean).slice(0, 3);
        const stamp = str(b.stamp); const title = str(b.title);
        if (names.length < 2 || !names.every((n) => spoken(n, 2, 6)) || !spoken(stamp, 1, 4)) return null;
        return { kind: 'stamps', ...base, names, stamp, tone: tone(b.tone), ...(title && len(title) <= 8 ? { title } : {}) };
      }
      case 'chip': {
        const t = str(b.text); const value = str(b.value);
        if (!spoken(t, 2, 8)) return null;
        // 重點詞：有數字照數字驗，沒數字要是原話；驗不過只拿掉重點詞，標籤留著
        const okValue = value && len(value) <= 8 && (/\d/.test(value) ? numsOk(value) && spoken(value, 1, 8) : spoken(value, 1, 8));
        return { kind: 'chip', ...base, text: t, tone: tone(b.tone), ...(okValue ? { value } : {}) };
      }
      case 'stamp': {
        const t = str(b.text);
        return spoken(t, 3, 10) ? { kind: 'stamp', ...base, text: t, tone: tone(b.tone) } : null;
      }
      default: return null;
    }
  }).filter(Boolean).sort((x, y) => x.startCharIdx - y.startCharIdx);

  const out = [];
  let banners = 0;
  let big = 0;
  let small = 0;
  for (const b of cands) {
    const isSmall = SMALL_KINDS.includes(b.kind);
    if ((isSmall ? small >= BLOCK_SMALL_MAX : big >= BLOCK_MAX) || overlaps(b.startCharIdx, b.endCharIdx)) continue;
    if (b.kind === 'banner' && ++banners > 2) continue;
    if (isSmall) small++; else big++;
    busy.push([b.startCharIdx, b.endCharIdx]);
    out.push(b);
  }
  return out;
}

/**
 * 句子最後一張圖留到句子講完（2026-11-12 使用者：「有的圖出現一秒不到就沒了，如果是這段落連續出現圖片後的
 * 最後一張圖，可以讓他多出現到後面句子講完嗎」）。
 * 例：「台郡、和益、德淵，逆勢飆漲停！」Claude 只配到「德淵」兩個字（0.3 秒）→ 德淵那張延到「漲停」講完。
 * 規則：一筆的下一筆（照字元位置）不在同一句（sid 不同）或沒有下一筆 → 結尾延到這句最後一個字；
 * 不跨進下一筆、也不跨進動態卡片。同一句後面還有圖的不延（輪播中間那幾張照旁白換）。
 *   shots   [{ startCharIdx, endCharIdx, ... }]（會複製，不改原物件）
 *   units   auto-shot --sentences 的 units（要有 sid）
 *   motions [{ startCharIdx, endCharIdx }]
 */
function extendToSentenceEnd(shots, units, motions = []) {
  const sorted = [...shots].map((s) => ({ ...s })).sort((a, b) => a.startCharIdx - b.startCharIdx || a.endCharIdx - b.endCharIdx);
  const unitAt = (idx) => units.find((u) => u.startCharIdx <= idx && idx <= u.endCharIdx);
  const sentenceEnd = (sid) => Math.max(...units.filter((u) => u.sid === sid).map((u) => u.endCharIdx));
  for (let k = 0; k < sorted.length; k++) {
    const s = sorted[k];
    const u = unitAt(s.endCharIdx);
    if (!u || u.sid == null) continue;
    const next = sorted[k + 1];
    const nu = next ? unitAt(next.startCharIdx) : null;
    if (nu && nu.sid === u.sid) continue;
    let end = sentenceEnd(u.sid);
    if (next) end = Math.min(end, next.startCharIdx - 1);
    for (const m of motions) if (m.startCharIdx > s.endCharIdx) end = Math.min(end, m.startCharIdx - 1);
    if (end > s.endCharIdx) s.endCharIdx = end;
  }
  return sorted;
}

/**
 * 同一段話分給好幾張的那一疊（2026-11-18 使用者：「閃太快」）：最後一張出來後，整疊至少再留 HOLD_CHARS 個字
 * （大盤小報 150% 語速約 2 秒），往後面的子句延，但不蓋到下一張圖或動態，最多多佔 HOLD_MAX_UNITS 個子句（再多就講到下一件事了）。
 *   shots 要帶 _claude.group（claude-shot-plan 從 applyHints 的 group 帶過來）
 */
const HOLD_CHARS = 14;
const HOLD_MAX_UNITS = 1;
function holdStacks(shots, units, motions = []) {
  const sorted = [...shots].map((s) => ({ ...s })).sort((a, b) => a.startCharIdx - b.startCharIdx);
  const groupOf = (s) => s._claude && s._claude.group;
  for (let k = 0; k < sorted.length; k++) {
    const s = sorted[k];
    const g = groupOf(s);
    if (!g) continue;
    const next = sorted[k + 1];
    if (next && groupOf(next) === g) continue; // 不是這疊的最後一張
    let limit = next ? next.startCharIdx - 1 : Infinity;
    for (const m of motions) if (m.startCharIdx > s.endCharIdx) limit = Math.min(limit, m.startCharIdx - 1);
    let end = s.endCharIdx;
    let added = 0;
    for (const u of units) {
      if (end - s.startCharIdx + 1 >= HOLD_CHARS || added >= HOLD_MAX_UNITS) break;
      if (u.startCharIdx <= end) continue;
      if (u.endCharIdx > limit) break;
      end = u.endCharIdx;
      added++;
    }
    s.endCharIdx = end;
  }
  return sorted;
}

module.exports = { parseBlocks, blockPromptLines, BLOCK_MAX, BLOCK_SMALL_MAX, SYSTEM_PROMPT, holdStacks, HOLD_CHARS, ocrSummary, buildPrompt, parseReply, resolveImage, parseMotions, parseFacts, motionWindows, mergeSameImage, extendToSentenceEnd,
  outlookMotion, clipSegments, applyHints };
