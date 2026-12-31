import React from 'react';
import { AbsoluteFill, Easing, Sequence, interpolate, useCurrentFrame } from 'remotion';
import { VIDEO_FPS, resolveByCharIdx, spokenAtSec } from './dapan-timeline';

/**
 * 活潑版的動態積木（2026-12-31 使用者以 v5 試片定案，規則見 02_影片模板/大盤小報/活潑版基準.md）。
 *
 * 旁白講到適合的句子、而且那幾句沒有截圖也沒有動態小影片時，在講者畫面下半部疊一塊深色面板。
 * 放哪幾句、用哪一種、填什麼字由 Claude 排配圖時一起決定（scripts/shot-planner.js 的 parseBlocks，
 * **數字與名稱一定要逐字出現在那幾句旁白裡**），parse-dapan-script.js 寫進 video-meta.json.blocks。
 *
 * 畫面上只畫旁白講到的東西：長條的長度照旁白的數字比例算，不補旁白沒講的資料。
 *
 * 樣式照 v5：深藍面板（不透明度 .97）、字不描邊、紅漲綠跌、重點黃；進場不回彈、不晃、沒有持續在動的小動作。
 * 時間：那句一開始講就出現，至少停 MIN_SEC（小元件 MIN_SMALL_SEC），但不壓進下一段截圖、動態或下一塊積木。
 * 對字（2026-12-31 使用者：「讓每個元件講到才出現」）：面板裡的每個數字、名稱等旁白唸到那個詞才出現
 * （dapan-timeline.ts 的 spokenAtSec，提早 CUE_LEAD_SEC 讓它唸到時已經在畫面上）；找不到那個詞就照固定間隔依序出現。
 */

export type Tone = 'up' | 'down' | 'gold';
type Val = { label: string; value: string; tone: Tone };
export type LivelyBlock = { startCharIdx: number; endCharIdx: number } & (
  | { kind: 'stat'; label: string; value: string; tone: Tone; tag?: string }
  | { kind: 'tug'; left: Val; right: Val }
  | { kind: 'compare'; rows: Val[] }
  | { kind: 'streak'; label: string; runs: { text: string; count: number; tone: Tone }[]; result?: Val }
  | { kind: 'banner'; text: string }
  | { kind: 'stamps'; title?: string; names: string[]; stamp: string; tone: Tone }
  // 小元件（貼在講者畫面上，不是面板）
  | { kind: 'chip'; text: string; value?: string; tone: Tone }
  | { kind: 'stamp'; text: string; tone: Tone }
);
const SMALL = new Set(['chip', 'stamp', 'banner']);

const MIN_SEC = 2.0;
const MIN_SMALL_SEC = 1.6;
const CUE_LEAD_SEC = 0.1;
const STAT_WAIT_SEC = 0.45;
const GAP_SEC = 0.05;
const ZONE_W = 1178;
const PANEL = { x: 70, w: 1038, bottom: 884 }; // 字幕黑底框頂約 y900
const RED = '#ff3d3d';
const GREEN = '#1fd07f';
const YEL = '#ffd60a';
const COLOR: Record<Tone, string> = { up: RED, down: GREEN, gold: YEL };
const FILL: Record<Tone, string> = {
  up: `linear-gradient(90deg,#b81616,${RED})`,
  down: `linear-gradient(90deg,#0c8a50,${GREEN})`,
  gold: `linear-gradient(90deg,#ffb300,${YEL})`,
};
const FONT = '"Noto Sans TC", sans-serif';
const CL = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
const outCubic = Easing.out(Easing.cubic);

type Timed = LivelyBlock & { startSec: number; endSec: number };

/** 字元位置 → 時間；至少 MIN_SEC，但不跨進 blockers（截圖／動態）或下一塊積木 */
export function timeBlocks(blocks: LivelyBlock[], blockers: { startSec: number; endSec?: number }[],
  resolve = resolveByCharIdx): Timed[] {
  const timed = blocks
    .flatMap((b) => {
      const t = resolve(b.startCharIdx, b.endCharIdx);
      return t ? [{ ...b, startSec: t.start, endSec: t.end } as Timed] : [];
    })
    .sort((a, b) => a.startSec - b.startSec);
  return timed.flatMap((b, k) => {
    // 開始的時候正好在截圖或動態裡 → 這塊不放
    if (blockers.some((x) => x.endSec != null && x.startSec <= b.startSec && b.startSec < x.endSec)) return [];
    const nexts = blockers.map((x) => x.startSec).concat(timed.slice(k + 1).map((x) => x.startSec))
      .filter((s) => s > b.startSec);
    const limit = nexts.length ? Math.min(...nexts) - GAP_SEC : Infinity;
    const endSec = Math.min(Math.max(b.endSec, b.startSec + (SMALL.has(b.kind) ? MIN_SMALL_SEC : MIN_SEC)), limit);
    return endSec - b.startSec >= 0.8 ? [{ ...b, endSec }] : [];
  });
}

/** 字串裡第一個數字（去逗號）；沒有回 null。長條比例用 */
export function numberOf(s: string): number | null {
  const m = String(s).replace(/[,，]/g, '').match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** 找詞用的字：有數字就拿第一個數字（旁白原文的字可能被發音替換過，數字不會），沒有就拿整段字 */
export function needleOf(s: string): string {
  const m = String(s).match(/\d[\d,，]*(?:\.\d+)?/);
  return m ? m[0] : String(s);
}

/**
 * 這個詞在這塊積木開始後第幾秒出現：旁白唸到它的時間（提早 CUE_LEAD_SEC），找不到用 fallback。
 * 夾在 [0, 這塊的長度 − 0.5 秒]，太晚才唸到的也至少露出半秒。
 */
export function cueSec(b: { startCharIdx: number; endCharIdx: number; startSec: number; endSec: number }, text: string, fallback: number,
  find = spokenAtSec): number {
  const at = find(b.startCharIdx, b.endCharIdx, needleOf(text));
  const rel = at == null ? fallback : at - b.startSec - CUE_LEAD_SEC;
  return Math.max(0, Math.min(rel, Math.max(0, b.endSec - b.startSec - 0.5)));
}

/** 進場進度：第 at 秒起 dur 秒內 0→1（不回彈） */
const useIn = (at = 0, dur = 0.3) => {
  const f = useCurrentFrame();
  return interpolate(f, [at * VIDEO_FPS, (at + dur) * VIDEO_FPS], [0, 1], { ...CL, easing: outCubic });
};

const Panel: React.FC<{ h: number; dur: number; children: React.ReactNode }> = ({ h, dur, children }) => {
  const f = useCurrentFrame();
  const enter = interpolate(f, [0, 0.3 * VIDEO_FPS], [0, 1], { ...CL, easing: outCubic });
  const out = interpolate(f, [dur - 0.2 * VIDEO_FPS, dur], [1, 0], CL);
  return (
    <div
      style={{
        position: 'absolute', left: PANEL.x, top: PANEL.bottom - h, width: PANEL.w, height: h,
        opacity: enter * out, transform: `translateY(${(1 - enter) * 50}px)`,
        borderRadius: 34, background: 'linear-gradient(160deg, rgba(10,18,52,.97), rgba(4,7,22,.97))',
        border: '3px solid rgba(255,214,10,.55)', boxShadow: '0 24px 60px rgba(0,0,0,.5)',
        fontFamily: FONT, fontWeight: 900, color: '#fff', whiteSpace: 'nowrap',
      }}
    >
      {children}
    </div>
  );
};

/** 由左往右長出來的條 */
const Bar: React.FC<{ w: number; h: number; tone: Tone; at: number; style?: React.CSSProperties }> = ({ w, h, tone, at, style }) => {
  const g = useIn(at, 0.6);
  return <div style={{ width: Math.max(h / 2, w * g), height: h, borderRadius: h / 4, background: FILL[tone], ...style }} />;
};

const FadeUp: React.FC<{ at: number; style?: React.CSSProperties; children: React.ReactNode }> = ({ at, style, children }) => {
  const p = useIn(at, 0.25);
  return <div style={{ opacity: p, transform: `translateY(${(1 - p) * 18}px)`, ...style }}>{children}</div>;
};

type T<K extends LivelyBlock['kind']> = Extract<Timed, { kind: K }>;

const Stat: React.FC<{ b: T<'stat'>; dur: number }> = ({ b, dur }) => (
  <Panel h={250} dur={dur}>
    <div style={{ position: 'absolute', left: 48, top: 34, fontSize: 44 }}>{b.label}</div>
    {/* 只有一個數字的面板不能空著等：最多等 STAT_WAIT_SEC（2026-12-31 抽格：「成交持續萎縮到」那一秒面板是空的） */}
    <FadeUp at={Math.min(cueSec(b, b.value, 0.15), STAT_WAIT_SEC)} style={{ position: 'absolute', left: 46, top: 92, fontSize: 118, lineHeight: 1.1, color: COLOR[b.tone] }}>{b.value}</FadeUp>
    {b.tag ? (
      <FadeUp at={Math.max(cueSec(b, b.tag, 0.7), Math.min(cueSec(b, b.value, 0.15), STAT_WAIT_SEC) + 0.2)} style={{ position: 'absolute', right: 48, top: 92 }}>
        <div style={{ padding: '14px 30px', borderRadius: 22, background: COLOR[b.tone], color: '#111', fontSize: 54, transform: 'rotate(-2deg)' }}>{b.tag}</div>
      </FadeUp>
    ) : null}
  </Panel>
);

const Tug: React.FC<{ b: T<'tug'>; dur: number }> = ({ b, dur }) => {
  const tL = cueSec(b, b.left.value, 0.1);
  const tR = Math.max(tL + 0.2, cueSec(b, b.right.value, 0.6));
  const gL = useIn(tL, 0.6);
  const gR = useIn(tR, 0.6);
  const W = PANEL.w - 88;
  const l = numberOf(b.left.value) ?? 1;
  const r = numberOf(b.right.value) ?? 1;
  const share = Math.min(0.9, Math.max(0.1, l / Math.max(1e-9, l + r)));
  return (
    <Panel h={290} dur={dur}>
      <div style={{ position: 'absolute', left: 44, top: 28, fontSize: 40 }}>{b.left.label}</div>
      <FadeUp at={tL} style={{ position: 'absolute', left: 44, top: 74, fontSize: 96, lineHeight: 1, color: COLOR[b.left.tone] }}>{b.left.value}</FadeUp>
      <div style={{ position: 'absolute', right: 44, top: 28, fontSize: 40 }}>{b.right.label}</div>
      <FadeUp at={tR} style={{ position: 'absolute', right: 44, top: 74, fontSize: 96, lineHeight: 1, color: COLOR[b.right.tone] }}>{b.right.value}</FadeUp>
      <div style={{ position: 'absolute', left: 44, top: 200, width: W, height: 54, borderRadius: 27, overflow: 'hidden', background: 'rgba(255,255,255,.12)' }}>
        <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: W * share * gL, background: FILL[b.left.tone] }} />
        <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: W * (1 - share) * gR, background: FILL[b.right.tone] }} />
      </div>
      <div style={{ position: 'absolute', left: 44 + W * share - 5, top: 188, width: 10, height: 78, borderRadius: 5, background: '#fff', opacity: gR }} />
    </Panel>
  );
};

const Compare: React.FC<{ b: T<'compare'>; dur: number }> = ({ b, dur }) => {
  // 第一列一開始就出現（它常常是前面講過的數字）；第二列等唸到才出現
  const t2 = Math.max(0.5, cueSec(b, b.rows[1]?.value ?? '', 0.9));
  const at = [0.15, t2];
  const nums = b.rows.map((r) => Math.abs(numberOf(r.value) ?? 0));
  const max = Math.max(...nums, 1e-9);
  const BAR_MAX = 430;
  return (
    <Panel h={290} dur={dur}>
      {b.rows.slice(0, 2).map((r, i) => (
        <div key={i} style={{ position: 'absolute', left: 44, top: 44 + i * 122, display: 'flex', alignItems: 'center', gap: 22 }}>
          <div style={{ width: 290, fontSize: 46, color: i === 1 ? YEL : '#fff', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.label}</div>
          <Bar w={Math.max(24, BAR_MAX * (nums[i] / max))} h={66} tone={r.tone} at={at[i]} />
          <FadeUp at={at[i] + 0.3} style={{ fontSize: i === 1 ? 76 : 56, color: i === 1 ? YEL : COLOR[r.tone] }}>{r.value}</FadeUp>
        </div>
      ))}
    </Panel>
  );
};

const Streak: React.FC<{ b: T<'streak'>; dur: number }> = ({ b, dur }) => {
  const cells = b.runs.flatMap((r, ri) => Array.from({ length: r.count }, () => ({ ...r, ri }))).slice(0, 8);
  const size = cells.length > 5 ? 84 : 104;
  // 第一段方塊一開始依序亮；反轉那一段等旁白唸到結果（「轉為賣超」）才亮，數字再等唸到數字
  const firstN = b.runs[0]?.count ?? 0;
  const tTurn = b.result ? cueSec(b, b.result.label, 0.3 + firstN * 0.2) : 0.3 + firstN * 0.2;
  const tValue = b.result ? Math.max(tTurn + 0.15, cueSec(b, b.result.value, tTurn + 0.4)) : 0;
  const cellAt = (c: { ri: number }, i: number) => (c.ri === 0 ? Math.min(0.15 + i * 0.2, Math.max(0.15, tTurn - 0.2)) : tTurn + (i - firstN) * 0.15);
  return (
    <Panel h={290} dur={dur}>
      <div style={{ position: 'absolute', left: 44, top: 26, fontSize: 42 }}>{b.label}</div>
      <div style={{ position: 'absolute', left: 44, top: 110, display: 'flex', gap: 14 }}>
        {cells.map((c, i) => (
          <FadeUp key={i} at={cellAt(c, i)}>
            <div
              style={{
                width: size, height: size * 1.25, borderRadius: 20, fontSize: size * 0.67,
                background: c.tone === 'down' ? `linear-gradient(180deg,${GREEN},#0b7a45)` : c.tone === 'up' ? `linear-gradient(180deg,${RED},#a51212)` : `linear-gradient(180deg,${YEL},#c99a00)`,
                color: c.tone === 'gold' ? '#111' : '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
            >
              {c.text}
            </div>
          </FadeUp>
        ))}
      </div>
      {b.result ? (
        <div style={{ position: 'absolute', right: 44, top: 30, textAlign: 'right' }}>
          <FadeUp at={tTurn} style={{ fontSize: 44 }}>{b.result.label}</FadeUp>
          <FadeUp at={tValue} style={{ fontSize: 112, lineHeight: 1.15, color: COLOR[b.result.tone] }}>{b.result.value}</FadeUp>
        </div>
      ) : null}
    </Panel>
  );
};

const Stamps: React.FC<{ b: T<'stamps'>; dur: number }> = ({ b, dur }) => {
  const names = b.names.slice(0, 3);
  // 每個名稱唸到才出現（順序不倒退）；章等最後唸到「漲停」之類才一起蓋上
  const nameAt: number[] = [];
  names.forEach((n, i) => nameAt.push(Math.max(i ? nameAt[i - 1] + 0.12 : 0, cueSec(b, n, 0.15 + i * 0.3))));
  const stampAt = Math.max(nameAt[nameAt.length - 1] + 0.15, cueSec(b, b.stamp, 0));
  const cardW = Math.floor((PANEL.w - 88 - (names.length - 1) * 22) / names.length);
  return (
    <Panel h={b.title ? 300 : 240} dur={dur}>
      {b.title ? <div style={{ position: 'absolute', left: 44, top: 26, fontSize: 42 }}>{b.title}</div> : null}
      <div style={{ position: 'absolute', left: 44, bottom: 36, display: 'flex', gap: 22 }}>
        {names.map((n, i) => (
          <FadeUp key={i} at={nameAt[i]}>
            <div style={{ width: cardW, height: 164, borderRadius: 24, background: 'rgba(255,255,255,.1)', border: '2px solid rgba(255,255,255,.22)', position: 'relative' }}>
              <div style={{ position: 'absolute', left: 0, right: 0, top: 22, textAlign: 'center', fontSize: Math.min(60, Math.floor((cardW - 30) / Math.max(2, [...n].length))) }}>{n}</div>
              <div style={{ position: 'absolute', left: 0, right: 0, bottom: 20, display: 'flex', justifyContent: 'center' }}>
                <StampIn at={Math.max(0, stampAt - nameAt[i]) + i * 0.08} style={{ padding: '4px 22px', borderRadius: 12, background: COLOR[b.tone], color: b.tone === 'gold' ? '#111' : '#fff', fontSize: 38 }}>{b.stamp}</StampIn>
              </div>
            </div>
          </FadeUp>
        ))}
      </div>
    </Panel>
  );
};

/** 段落橫幅：黃色斜帶由左滑入、停住、往右滑出 */
/** 蓋章：從 1.25 倍縮到定位並淡入（不回彈），微斜 */
const StampIn: React.FC<{ at: number; style?: React.CSSProperties; children: React.ReactNode }> = ({ at, style, children }) => {
  const p = useIn(at, 0.2);
  return <div style={{ opacity: p, transform: `scale(${1.25 - 0.25 * p}) rotate(-2deg)`, ...style }}>{children}</div>;
};

/** 小標籤：貼在講者畫面左下（字幕上方），深色圓角＋彩色重點字。例「昨晚美股｜收黑」 */
const Chip: React.FC<{ b: T<'chip'>; dur: number }> = ({ b, dur }) => {
  const f = useCurrentFrame();
  const enter = interpolate(f, [0, 0.25 * VIDEO_FPS], [0, 1], { ...CL, easing: outCubic });
  const out = interpolate(f, [dur - 0.2 * VIDEO_FPS, dur], [1, 0], CL);
  const tV = b.value ? cueSec(b, b.value, 0.25) : 0;
  const pV = interpolate(f, [tV * VIDEO_FPS, (tV + 0.2) * VIDEO_FPS], [0, 1], { ...CL, easing: outCubic });
  return (
    <div
      style={{
        position: 'absolute', left: 56, bottom: 1080 - PANEL.bottom, opacity: enter * out, transform: `translateX(${(1 - enter) * -60}px)`,
        display: 'flex', alignItems: 'baseline', gap: 18, padding: '16px 34px 18px', borderRadius: 26,
        background: 'rgba(6,10,30,.92)', border: '3px solid rgba(255,255,255,.18)', boxShadow: '0 18px 44px rgba(0,0,0,.45)',
        fontFamily: FONT, fontWeight: 900, color: '#fff', whiteSpace: 'nowrap', fontSize: 58,
      }}
    >
      <span>{b.text}</span>
      {/* 重點詞還沒唸到時不佔位置（不然標籤右邊會空一塊），唸到才把標籤撐開 */}
      {b.value ? (
        <span style={{ color: COLOR[b.tone], fontSize: 70, opacity: pV, display: 'inline-block', overflow: 'hidden', maxWidth: pV * 640, marginLeft: (pV - 1) * 18, verticalAlign: 'bottom' }}>
          {b.value}
        </span>
      ) : null}
    </div>
  );
};

/** 章：一句結論蓋在講者畫面上（字幕上方置中、微斜）。例「站回 39,000」「多數股票沒跟上」 */
const Stamp: React.FC<{ b: T<'stamp'>; dur: number }> = ({ b, dur }) => {
  const f = useCurrentFrame();
  const out = interpolate(f, [dur - 0.2 * VIDEO_FPS, dur], [1, 0], CL);
  const n = [...b.text].length;
  return (
    <div style={{ position: 'absolute', left: 0, width: ZONE_W, bottom: 1080 - PANEL.bottom + 10, display: 'flex', justifyContent: 'center', opacity: out }}>
      <StampIn
        at={0}
        style={{
          padding: '14px 40px 18px', borderRadius: 24, background: COLOR[b.tone], color: b.tone === 'gold' ? '#111' : '#fff',
          border: `6px solid ${b.tone === 'gold' ? '#111' : 'rgba(255,255,255,.9)'}`, boxShadow: '0 18px 44px rgba(0,0,0,.45)',
          fontFamily: FONT, fontWeight: 900, whiteSpace: 'nowrap', fontSize: Math.min(84, Math.floor(900 / Math.max(4, n))),
        }}
      >
        {b.text}
      </StampIn>
    </div>
  );
};

const Banner: React.FC<{ b: T<'banner'>; dur: number }> = ({ b, dur }) => {
  const f = useCurrentFrame();
  const inP = interpolate(f, [0, 0.25 * VIDEO_FPS], [0, 1], { ...CL, easing: outCubic });
  const outP = interpolate(f, [dur - 0.2 * VIDEO_FPS, dur], [0, 1], CL);
  const n = [...b.text].length;
  return (
    <div
      style={{
        position: 'absolute', left: -60, top: 610, width: ZONE_W + 120, height: 180,
        transform: `translateX(${(1 - inP) * -300 + outP * 300}px) rotate(-2deg)`, opacity: inP * (1 - outP),
        background: `linear-gradient(90deg, ${YEL}, #ffb300)`, borderTop: '8px solid #111', borderBottom: '8px solid #111',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: FONT, fontWeight: 900, color: '#111', letterSpacing: 8, whiteSpace: 'nowrap',
        fontSize: Math.min(110, Math.floor(1000 / Math.max(4, n))),
      }}
    >
      {b.text}
    </div>
  );
};

const View: React.FC<{ b: Timed; dur: number }> = ({ b, dur }) => {
  switch (b.kind) {
    case 'stat': return <Stat b={b} dur={dur} />;
    case 'tug': return <Tug b={b} dur={dur} />;
    case 'compare': return <Compare b={b} dur={dur} />;
    case 'streak': return <Streak b={b} dur={dur} />;
    case 'stamps': return <Stamps b={b} dur={dur} />;
    case 'banner': return <Banner b={b} dur={dur} />;
    case 'chip': return <Chip b={b} dur={dur} />;
    case 'stamp': return <Stamp b={b} dur={dur} />;
    default: return null;
  }
};

export const LivelyBlocks: React.FC<{ blocks: LivelyBlock[]; blockers: { startSec: number; endSec?: number }[] }> = ({ blocks, blockers }) => (
  <>
    {timeBlocks(blocks, blockers).map((b, i) => {
      const from = Math.round(b.startSec * VIDEO_FPS);
      const dur = Math.max(1, Math.round((b.endSec - b.startSec) * VIDEO_FPS));
      return (
        <Sequence key={`block-${i}`} from={from} durationInFrames={dur}>
          <AbsoluteFill style={{ width: ZONE_W, overflow: 'hidden', pointerEvents: 'none' }}>
            <View b={b} dur={dur} />
          </AbsoluteFill>
        </Sequence>
      );
    })}
  </>
);
