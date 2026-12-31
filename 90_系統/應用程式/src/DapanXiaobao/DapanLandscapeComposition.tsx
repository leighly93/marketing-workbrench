import React from 'react';
import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
} from 'remotion';
import {
  DAPAN_BGM,
  DAPAN_LANDSCAPE_DURATION_SEC,
  DAPAN_SHOTS,
  DAPAN_SHOT_RUNS,
  joinPunctuationAdjacent,
  VIDEO_FPS,
  secToFrame,
} from './dapan-timeline';
import { frameSpan } from '../timeline';
import { Subtitles, emphasisPunchSpans } from '../Subtitles';
import { PunchIn } from '../PunchIn';
import { ShotFocusImage } from '../ShotFocus';
import { MotionOverlay } from '../MotionClip/MotionOverlay';
import { MOTION_RUNS } from '../MotionClip/motion-timeline';
import videoMeta from '../video-meta.json';
import { SerifSubtitles } from './SerifSubtitles';
import { AppCardShots } from './AppCardShots';
import { LivelyBlocks, timeBlocks, type LivelyBlock } from './LivelyBlocks';
import { FactCards, type FactCard } from './FactCards';
import { layoutTitle, TITLE_LINE_HEIGHT } from './title-layout';

/**
 * 大盤小報「橫式版型」composition（16:9，1920×1080）。
 *
 * 與直式 DapanComposition.tsx 的關係（2026-08-10）：
 *   - **共用**：同一份 public/heygen.mp4、字幕（Subtitles.tsx，reuse）、DAPAN_SHOTS 時間軸、BGM。
 *   - **不共用渲染邏輯**：比照專案既有「dapan 與 MarketingVideo 各自獨立、不共用容易互相拖累的
 *     渲染邏輯檔」原則，本檔自包含（自己的 DateBadge / TitleCard / ShotImage / fadeProgress），
 *     不 import 直式那支——這樣調橫式版面不會誤動到已完成的直式版。
 *
 * 橫式版面差異（使用者 2026-08-10 拍板）：
 *   ① 無開場卡——影片直接開始（直式有 1 秒 intro-frame，橫式沒有）。
 *   ② 日期與標題常駐右側品牌面板內（不是只在開場卡）。
 *   ③ 講者影片往左推、集中在左側可見區（來源 16:9 人物置中；右側是不透明品牌面板）。
 *   ④ 字幕置中在左側講者區底部（避開右側面板）。
 *
 * 素材：public/dapan-intro-frame-horizontal.png（1920×1080 RGBA，右側 x1178–1920 不透明
 *       品牌面板：CMoney logo＋大盤小報 header＋藍色梯形日期牌槽；左側透明給講者）。
 *
 * ⚠️ 以下位置/字級都是第一版預設值，等使用者用 `npm start` 預覽 DapanXiaobaoLandscape 後再微調。
 */

// 右側品牌面板左緣（量自 intro-frame_Horizontal.png 的 alpha 通道：opaque 從 x=1178 起）。
// 講者可見區 = 左側 0 ~ PANEL_LEFT_X。
const PANEL_LEFT_X = 1178;
// 橫式畫布尺寸（Root.tsx 註冊為 1920×1080，與直式的 VIDEO_WIDTH/HEIGHT 不同）
const LANDSCAPE_WIDTH = 1920;
const LANDSCAPE_HEIGHT = 1080;

/**
 * 重點句推鏡的縮放錨點（2026-09-17 補做 —— 直式先做了，橫式漏掉）。
 *
 * ⚠️ **不能**沿用 PunchIn 的預設 '50% 25%'：那個 50% 的前提是「人物在畫布正中央」，
 *    橫式的人物只在左側可見區（0 ~ PANEL_LEFT_X），中心是 589 不是 960。
 *    以 960 為錨點放大 1.25，人物會被往左推約 93px、偏出可見區中心 ——
 *    等於把 objectPosition 那條水平校正（見下方長註解）整個抵消掉。
 *    所以水平錨點＝可見區中心 ÷ 畫布寬 ＝ 589/1920 ≈ 30.7%。
 * 垂直沿用 25%（1080×0.25＝270，落在眼睛高度附近）：臉留在原位、裁掉的是下襬，
 * 跟直式同一個取景邏輯。
 *
 * 放大後的覆蓋範圍（確認不會露黑邊）：左緣 0→−147、右緣 1198→1350（塞在 1178 的面板底下）、
 * 上下 0→−67.5 / 1080→1282.5，四邊都超出畫布。
 * ⚠️ 改 PANEL_LEFT_X 或換 avatar look，這個值要跟 objectPosition 一起重算。
 */
const PUNCH_ORIGIN = `${((PANEL_LEFT_X / 2 / LANDSCAPE_WIDTH) * 100).toFixed(1)}% 25%`;

function fadeProgress(
  frame: number,
  start: number,
  end: number,
  fadeSec: number,
): number {
  const dur = end - start;
  if (dur <= 0) return frame >= start && frame <= end ? 1 : 0;
  const fade = Math.min(
    Math.round(fadeSec * VIDEO_FPS),
    Math.floor((dur - 1) / 2),
  );
  if (fade <= 0) return frame >= start && frame <= end ? 1 : 0;
  return interpolate(
    frame,
    [start, start + fade, end - fade, end],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );
}

/**
 * subtitleStyle（2026-11-11 使用者定案）：橫式預設 'serif' ＝ 明體字幕（見 SerifSubtitles.tsx）；
 * 'classic' ＝ 原本的黑體黑底字幕，保留給比對用（`--props '{"subtitleStyle":"classic"}'`）。
 * previewKeywords 只給沒有重點詞標記的預覽用。
 */
export type DapanLandscapeProps = {
  subtitleStyle?: 'classic' | 'serif';
  previewKeywords?: string[];
  /**
   * 截圖段呈現（2026-11-12 使用者定案）：'card' ＝ 浮動 UI 卡片（AppCardShots.tsx，預設）；
   * 'focus' ＝ 舊的整張截圖捲動加黃框（ShotFocusImage），保留給比對用。
   */
  shotStyle?: 'card' | 'focus';
  /**
   * 剪輯風格（2026-12-31 使用者定案，規則見 02_影片模板/大盤小報/活潑版基準.md）：
   * 'lively' ＝ 活潑版（新工作預設，由 parse-dapan-script.js 寫進 video-meta.json.style）；
   * 'classic' ＝ 原本的樣子。沒給就讀 video-meta.json；那裡也沒有（舊快照）＝ classic，舊工作不會自己變樣。
   */
  editStyle?: 'lively' | 'classic';
};

export const DapanLandscapeComposition: React.FC<DapanLandscapeProps> = ({
  subtitleStyle = 'serif',
  previewKeywords,
  shotStyle = 'card',
  editStyle,
}) => {
  const lively = (editStyle ?? (videoMeta as any).style) === 'lively';
  // 活潑版的動態積木（見 LivelyBlocks.tsx）：只放在沒有截圖、沒有動態小影片的句子
  const blockers = [...DAPAN_SHOTS, ...MOTION_RUNS];
  const blocks = lively ? timeBlocks(((videoMeta as any).blocks ?? []) as LivelyBlock[], blockers) : [];
  const totalFrames = secToFrame(DAPAN_LANDSCAPE_DURATION_SEC);

  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      {/* 講者影片：往左集中在左側可見區（x0 ~ PANEL_LEFT_X）。
          寬度多墊 20px 塞到面板底下，避免左右接縫露黑邊（面板不透明會蓋住）。 */}
      {/* 標了字幕重點詞的那幾句，講者推近一級（2026-09-17 使用者定案，見 PunchIn.tsx）。
          跟直式同一份 spans、同一個倍率，只有錨點換成橫式的可見區中心（見 PUNCH_ORIGIN）。
          沒標任何重點詞時 spans 是空陣列 → 完全不套 transform，畫面一格都不變。 */}
      <PunchIn spans={emphasisPunchSpans()} origin={PUNCH_ORIGIN}>
        <AbsoluteFill>
          <OffthreadVideo
            src={staticFile('heygen.mp4')}
            volume={1.5}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: PANEL_LEFT_X + 20,
              height: '100%',
              objectFit: 'cover',
              // 2026-09-11 跟直式一起修（使用者是對直式反映「人不夠置中」，但橫式偏得更多，
              // 原因一樣）。舊值 'center center' 配上面那句「人物仍落在可見區正中央」的註解 ——
              // 實測 09-11 出的橫式.mp4，頭肩中點在 643.5、可見區中心是 589，**偏右 54.5px**。
              // 偏移由兩件事疊出來，跟直式那邊只有第一項不同：
              //   ① avatar 本身偏右 35px（見 DapanComposition.tsx 的長註解）→ ×1.2 ＝ 42px
              //   ② 框比可見區寬 20px（墊在面板底下防黑邊），置中等於整個人往右挪 10px → ×1.2 ＝ 12px
              // 換算：可裁寬度 1920−1198＝722px，要往左推 54.5/1.2＝45.4px → 6.3% → 50%+6.3%。
              // 2026-12-29 換主播 39fe4f31…：這支在來源裡就在正中間（四個時間點頭肩中點都在 x≈960），
              // 沒有上面 ① 的偏右，沿用 56.3% 會偏左約 45px（使用者反映站得偏左）。只剩 ② 要抵消：
              // 599＋1.2×(960−722×p−599)＝589 → p＝51.2%。
              // ⚠️ 換 DAPAN_AVATAR 或改 PANEL_LEFT_X／那 20px 墊寬，這個值都要重算。
              objectPosition: '51.2% center',
              transform: 'scale(1.2)', // 2026-08-10 使用者定案人物放大 1.2（往中心放大；右側溢出被面板蓋掉、上下由畫布裁掉，頭仍在框內）
              transformOrigin: 'center center',
            }}
          />
        </AbsoluteFill>
      </PunchIn>

      {/* 截圖段：全螢幕切換（v1，DAPAN_SHOTS 目前為空）。橫式擺在左側講者可見區。 */}
      {/* 截圖段：只在左側講者可見區（0 ~ PANEL_LEFT_X）作用，右側品牌面板不覆蓋。
          左右各留 20px、捲到重點、上下壓黑（2026-08-12 使用者選定 V3 捲動式）。
          橫式畫布只有 1080 高，聚焦線改用 0.45 高度（直式的 760 在這裡會太低）。 */}
      {shotStyle === 'card' ? (
        <AppCardShots shots={joinPunctuationAdjacent(DAPAN_SHOTS)} />
      ) : (
        <>
      {DAPAN_SHOT_RUNS.map((run, idx) => {
        const { from, durationInFrames } = frameSpan(run.startSec, run.endSec);
        return (
          <Sequence
            key={`run-${idx}`}
            from={from}
            durationInFrames={durationInFrames}
          >
            <ShotFocusImage
              run={run}
              width={LANDSCAPE_WIDTH}
              height={LANDSCAPE_HEIGHT}
              fps={VIDEO_FPS}
              region={{ x: 0, width: PANEL_LEFT_X }}
              focusY={Math.round(LANDSCAPE_HEIGHT * 0.45)}
              margin={20}
              // 橫式畫布只有 1080 高，以 region 定位時黃框會被推到畫面外又壓到字幕
              // （0825 實測 y972~1091）。字幕條從 y918 起（paddingBottom 70 ＋ 52px 字），
              // 所以下緣留 880、上緣 20（＝margin）。只在真的超出時最小上移。
              safeTop={20}
              safeBottom={880}
            />
          </Sequence>
        );
      })}
        </>
      )}

      {/* 補充數字字卡（2026-11-13）：講者畫面、字幕正上方；不壓進截圖段與動態（見 FactCards.tsx） */}
      <FactCards
        cards={((videoMeta as any).factCards ?? []) as FactCard[]}
        blockers={[...DAPAN_SHOTS, ...MOTION_RUNS]}
        centerX={PANEL_LEFT_X / 2}
      />

      {lively ? <LivelyBlocks blocks={((videoMeta as any).blocks ?? []) as LivelyBlock[]} blockers={blockers} /> : null}

      {/* 字幕改放到最上層（面板/日期/標題之後）並靠左 —— 見下方 LandscapeTitleCard 之後 */}

      {/* 常駐右側品牌面板（整片，左側透明、右側不透明）。橫式全程都在，不是只有開場。 */}
      <AbsoluteFill style={{ pointerEvents: 'none' }}>
        <Img
          src={staticFile('dapan-intro-frame-horizontal.png')}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      </AbsoluteFill>

      {/* 日期牌：常駐在右側面板的藍色梯形槽內 */}
      <LandscapeDateBadge />

      {/* 標題：常駐在右側面板 header 下方 */}
      <LandscapeTitleCard />

      {/* 動態小影片：只覆蓋左側講者可見區（0～PANEL_LEFT_X），右側品牌面板不動。
          橫式那支 mp4 是 1178×1080（背景鋪滿、內容畫在 y0–918 避開字幕），滿版貼進 region 即可。
          ⚠️ 橫式沒有開場卡，這裡不包 Sequence 偏移 —— 與截圖段同一個時間基準（見 DAPAN_SHOT_RUNS 那段）。 */}
      <MotionOverlay
        runs={MOTION_RUNS}
        landscape
        region={{ x: 0, y: 0, w: PANEL_LEFT_X, h: LANDSCAPE_HEIGHT }}
      />

      {/* 字幕：最上層（面板/日期/標題之後）→ 永遠不被蓋到，只落在左側講者區（0 ~ PANEL_LEFT_X）。
          預設明體字幕：置中、每句墊半透明黑底，字底離畫面底部 72px（框頂約 y900，
          上面截圖段的 safeBottom 880 仍然不會壓到）。
          classic 是舊的黑體字幕：靠左、maxWidth 收窄讓長句在碰到面板前換行。 */}
      {subtitleStyle === 'serif' ? (
        <SerifSubtitles
          regionLeft={0}
          regionRight={PANEL_LEFT_X}
          bottom={72}
          alwaysPill
          hideRanges={blocks.filter((b) => b.kind === 'banner')}
          previewKeywords={previewKeywords}
        />
      ) : (
        <Subtitles
          containerStyle={{
            justifyContent: 'flex-end',
            alignItems: 'flex-start',
            paddingTop: 0,
            paddingBottom: 70,
            paddingLeft: 60,
            right: 1920 - PANEL_LEFT_X,
          }}
          textStyle={{ fontSize: 52, maxWidth: PANEL_LEFT_X - 180, textAlign: 'left' }}
        />
      )}

      {/* 活潑版音效：動態積木進場時一聲很輕的刷聲。整支最多 SFX_MAX 個、彼此至少隔 SFX_GAP_SEC，
          音量小（使用者：「整體音效有一點吵」）。檔案沒登記（video-meta.json.sfx.cardIn）就不播。 */}
      {lively && (videoMeta as any).sfx?.cardIn
        ? sfxTimes(blocks.map((b) => b.startSec)).map((sec) => (
          <Sequence key={`sfx-${sec}`} from={Math.max(0, secToFrame(sec) - 2)} durationInFrames={VIDEO_FPS * 2}>
            <Audio src={staticFile('dapan-sfx-card-in.wav')} volume={0.3} />
          </Sequence>
        ))
        : null}

      {/* BGM：跨整支影片墊底，頭尾淡入淡出（與直式同一支 dapan-bgm.wav） */}
      {/* loop：BGM 比影片短時自動從頭接著播，鋪滿整支（2026-08-21 焦點股踩到：
          bgm 52 秒、影片 92 秒，後面 40 秒是無聲）。
          loopVolumeCurveBehavior="extend"＝volume 收到的 f 是整支影片的 frame，
          不是每圈重新從 0 算 —— 否則下面的淡入會在每一圈開頭重新觸發一次。 */}
      <Audio
        loop
        loopVolumeCurveBehavior="extend"
        src={staticFile(DAPAN_BGM.src)}
        volume={(f) => {
          const fadeIn = secToFrame(DAPAN_BGM.fadeInSec);
          const fadeOut = secToFrame(DAPAN_BGM.fadeOutSec);
          if (f < fadeIn) return DAPAN_BGM.volume * (f / fadeIn);
          if (f > totalFrames - fadeOut)
            return DAPAN_BGM.volume * Math.max(0, (totalFrames - f) / fadeOut);
          return DAPAN_BGM.volume;
        }}
      />
    </AbsoluteFill>
  );
};

const SFX_MAX = 7;
const SFX_GAP_SEC = 6;
/** 音效落點：照時間排，離上一個不到 SFX_GAP_SEC 的跳過，最多 SFX_MAX 個 */
export function sfxTimes(starts: number[]): number[] {
  const out: number[] = [];
  for (const s of [...starts].sort((a, b) => a - b)) {
    if (out.length >= SFX_MAX) break;
    if (!out.length || s - out[out.length - 1] >= SFX_GAP_SEC) out.push(s);
  }
  return out;
}



// 日期牌：讀 video-meta.json.headerDate（MMDD），擺在右側面板的藍色槽內。
// 2026-09-16 使用者換素材後重量（量自 intro-frame_Horizontal.png，量法同直式：掃銀白外框取內緣）：
//   外框 y253–383 → 內緣藍色槽 y256–379（高 124）、中心 y317.5
//   左緣外框 x1225–1227 → 內緣 x1228；右緣是斜切分隔線、槽垂直中央約 x1430
//   → 可用槽 x1228–1430（寬 202）、中心 x1329
// ⚠️ 這張圖再換一次就要重量一遍（舊素材量到的 x1240–1425 / y255–390 已失效）。
const LandscapeDateBadge: React.FC = () => {
  const headerDate = (videoMeta as any).headerDate ?? '';
  if (!headerDate) return null;
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <div
        style={{
          position: 'absolute',
          left: 1228, // 槽左內緣（框＝槽本身，視覺置中靠下面那層的 transform 修）
          top: 256, // 槽上內緣
          width: 202,
          height: 124,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            fontFamily:
              '"Noto Sans TC", system-ui, -apple-system, "PingFang TC", "Microsoft JhengHei", sans-serif',
            fontSize: 68, // 2026-08-10 使用者要求：先縮到 60、後又要大一點 → 68
            fontWeight: 800,
            fontStyle: 'italic', // 傾斜（配合藍色梯形槽的斜向）
            color: '#ffffff',
            letterSpacing: -2,
            lineHeight: 1,
            textShadow: '3px 3px 6px rgba(0,0,0,0.45)',
            // 光學置中修正，跟直式同一組 em 值（見 DapanComposition.tsx 的說明）
            transform: 'translate(-0.113em, -0.066em)',
          }}
        >
          {headerDate}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// 標題卡：讀 video-meta.json.titleText，常駐在右側面板 header 下方的空白區。
// 第一句白色、其餘黃色（沿用直式的配色與黑描邊海報字風格）。
// 排行與字級見 title-layout.ts：2026-12-15 起每一行由 Claude 排（video-meta.json.titleLines，使用者選「A＋B1」），
// 整組同一個字級、填滿面板（寧可多一行也不縮小，短標題放大到 TITLE_MAX_SIZE）；沒有 titleLines 走後備排法。
// 以前（2026-11-12）的基準是 74px（使用者「標題字太小了！放大再放大但不要太超過」），一行放得下約 8.8 個字，
// title-layout.ts 的 TITLE_LINE_EM 就是照 74px 算的。
const TITLE_COLORS = ['#ffffff', '#FFE600'];
/** 短標題最大放到這裡（2026-12-15 比較圖 B1：74 → 90；同日重出 ql53 後使用者「可以再放大一點跟往上一點」→ 100） */
const TITLE_MAX_SIZE = 100;
/**
 * 標題框頂端。表頭「大盤小報」藍條底部約 y=385（量自 dapan-intro-frame-horizontal.png），
 * 2026-12-15 使用者「往上一點」：470 → 410（行高 1.3 的上半留白再墊十幾 px，不會貼到藍條）。
 */
const TITLE_TOP = 410;
/** 標題往下最多佔到 410 + 430 = 840，底部波浪亮線約 y 800～850 起、台灣圖約 880；四行時約 82px */
const TITLE_MAX_HEIGHT = 430;
const TITLE_LEFT = PANEL_LEFT_X + 12;
const TITLE_RIGHT = 24;

const LandscapeTitleCard: React.FC = () => {
  const title = (videoMeta as any).titleText ?? '';
  if (!title) return null;
  const maxW = LANDSCAPE_WIDTH - TITLE_LEFT - TITLE_RIGHT;
  const { rows, fontSize } = layoutTitle(title, (videoMeta as any).titleLines, {
    maxWidthPx: maxW, maxHeightPx: TITLE_MAX_HEIGHT, maxSize: TITLE_MAX_SIZE,
  });
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <div
        style={{
          position: 'absolute',
          left: TITLE_LEFT,
          right: TITLE_RIGHT,
          top: TITLE_TOP,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
        }}
      >
        {rows.map((row, i: number) => (
          <div
            key={i}
            style={{
              fontFamily:
                '"Noto Sans TC", system-ui, -apple-system, "PingFang TC", "Microsoft JhengHei", sans-serif',
              fontSize,
              fontWeight: 800,
              fontStyle: 'italic',
              whiteSpace: 'nowrap',
              color: row.group === 0 ? TITLE_COLORS[0] : TITLE_COLORS[1],
              lineHeight: TITLE_LINE_HEIGHT,
              textAlign: 'center',
              WebkitTextStroke: '3px #000000',
              paintOrder: 'stroke fill',
              textShadow: '0 4px 12px rgba(0,0,0,0.5)',
            }}
          >
            {row.text}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
