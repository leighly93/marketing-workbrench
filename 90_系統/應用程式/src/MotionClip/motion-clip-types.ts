/**
 * 動態小影片（MG）的參數型別 —— 這份是 motion-engine adapter 的「輸出契約」。
 *
 * 2026-09-16 使用者定案的三種型別（原本規劃四種，「數據型」拿掉：
 * 有數字的段落本來就用真實 APP 截圖呈現，不需要 MG 補）：
 *   contrast  不是 X，而是 Y —— 轉折、破除迷思、新舊替換
 *   list      2~5 個並列的點 —— 逐項對齊旁白唸到它的時間進場
 *   quote     一句有力的話 —— 關鍵詞逐段著色
 * 2026-10-08 加第一批新型別：event（事件預告）、level（關卡線），見下面各自的說明。
 * 2026-10-15 加數字型三種：number（大數字）、rank（排行長條）、sector（族群漲幅）。
 *   9/16 拿掉「數據型」的理由（有數字就用 APP 截圖）仍然成立 —— 前台不給選有配圖的字，
 *   這三種只會用在**沒有截圖可配**的段落。使用者：「不一定用得到但至少有」。
 *
 * ⚠️ 卡片上放的是**濃縮後的關鍵詞**，不是旁白原句。原句由字幕負責，
 *    兩邊放一樣的字會重複又擠（使用者定案）。每項建議 10 字以內。
 */

/** 關鍵詞著色。台股慣例：漲紅跌綠；hl 是品牌黃，用在「非漲跌」的重點。 */
export type Emphasis = 'up' | 'down' | 'hl';

export type QuoteToken = { t: string; c?: Emphasis };

export type ListItem = {
  /** 卡片上顯示的濃縮字（建議 ≤10 字，橫式會縮到 78%） */
  text: string;
  /**
   * 這一項對應的**旁白原文片段**。產線用它比對 charIdx → 算出該在第幾秒進場，
   * 讓「唸到第二點」與「第二點滑入」同一時間（機制與配圖的 startCharIdx 相同）。
   * 省略時退回等距分配。
   */
  at?: string;
  /** 由產線填入：解析 at 之後得到的進場秒數（相對於本段開頭）。元件只讀這個。 */
  atSec?: number;
};

type Base = {
  /** 左上小標，例如「法說會」「今日盤勢」。可省略。 */
  kicker?: string;
  /** 主標。用 | 分隔的後半段會套品牌黃，例如「四大|關鍵問題」。 */
  title?: string;
  /**
   * 右上角徽章，例如「9/16 盤後」「法說會現場」。補充資訊放這裡。
   * 2026-09-16 使用者定案：取代原本的底部註腳 —— 底部就是字幕的位置，
   * 在那裡再放一層小字會跟字幕搶注意力，而且橫式縮到 78% 後只剩 26px 等效、根本看不清。
   */
  badge?: string;
  /**
   * 底部註腳小字。**預設不給** —— 見 badge 的說明。
   * 只在真的需要標註資料來源／期間、且該段沒有字幕時才用。時長不足 5 秒會自動略過。
   */
  foot?: string;
};

export type ContrastSpec = Base & {
  template: 'contrast';
  /** 被否定的那個（紅叉＋刪除線） */
  negative: string;
  /** 肯定的答案，1~2 個（黃框彈入） */
  positives: string[];
};

export type ListSpec = Base & {
  template: 'list';
  items: ListItem[];
};

export type QuoteSpec = Base & {
  template: 'quote';
  /** 每行是一串 token，token 可帶顏色 */
  lines: QuoteToken[][];
};

/**
 * 事件預告（2026-10-08 使用者定案加的第一批）：段落在講「接下來的某個事件」——
 * 法說、財報、央行、連假後開盤。大盤小報幾乎每支都用它收尾。
 * 時間與背景（休市、連假）不是重點，放在 when 這個日期牌上，不另外列一項。
 */
export type EventSpec = Base & {
  template: 'event';
  /** 日期牌上的字，例如「10/15」「明天」「下週」。最多 5 個字。 */
  when: string;
  /** 事件本身，例如「台積電法說」。最多 9 個字。 */
  event: string;
  /** 看點，0~2 項（例如「展望定光學族群方向」）。跟條列一樣用 at 對齊旁白。 */
  items?: ListItem[];
};

/**
 * 關卡線（2026-10-08 使用者定案加的第一批）：某個關鍵價位被測試 ——
 * 整數關口、前高、壓力、支撐。**走勢是示意圖**，不是真實行情；數字全部來自稿件。
 */
export type LevelSpec = Base & {
  template: 'level';
  /** 壓力（上方過不去）或支撐（下方守住／跌破）。決定線畫在上面還是下面。 */
  kind: 'resistance' | 'support';
  /** 線上的標籤，例如「50,000」「5萬點」。 */
  level: string;
  /**
   * 每一次碰到這條線，1~3 次，例如「昨 49,969」「今 49,967」。
   * 用 at 對齊旁白：唸到哪一次，那一段走勢才畫出來。
   */
  items: ListItem[];
  /** 差距的大字，例如「差 33 點」。可省略。 */
  gap?: string;
  /** 結論，例如「連兩天過不去」。可省略。 */
  verdict?: string;
  /** 結論的顏色，跟 quote 同一套：up 紅／down 綠／hl 黃。 */
  verdictC?: Emphasis;
};

/**
 * 大數字（2026-10-15）：整段只為一個讓人記住的數字服務，例如「合計賣超 404.6 億」。
 * 數字唸到時從 0 跳到 value；補充說明放 items。數字全部照稿件（checkAgainstSource 擋）。
 */
export type NumberSpec = Base & {
  template: 'number';
  /** 數字上方的小字：這個數字是什麼，例如「合計賣超」。 */
  label?: string;
  /** 數字本身，照原文寫，例如「404.6」「49,806」「7」。小數位數與千分位照這裡顯示。 */
  value: string;
  /** 只放正負號，例如「+」「−」。 */
  prefix?: string;
  /** 單位，例如「億」「%」「天」。 */
  unit?: string;
  /** 數字的顏色：up 紅（漲、買超）／down 綠（跌、賣超）／hl 黃。省略是白字。 */
  valueC?: Emphasis;
  /** 唸到這個數字的旁白原文片段；產線解成 atSec。省略就照節奏拍。 */
  at?: string;
  atSec?: number;
  /** 補充說明，0~2 項，例如「指數守在高檔」。 */
  items?: ListItem[];
};

/** 長條的一項：名稱放 text，數值放 value（例「+67.4%」「漲停」）。長度依 value 的數字比例。 */
export type BarItem = ListItem & {
  value: string;
  /** 顏色；省略時看 value：有負號或「跌」是綠，其餘紅（台股慣例）。 */
  c?: Emphasis;
};

/** 排行長條（2026-10-15）：2~5 個同一種數字放在一起比長短，例如三檔 9 月營收年增率。 */
export type RankSpec = Base & {
  template: 'rank';
  items: BarItem[];
  /** 最後蓋上去的總結章，例如「全部雙位數」。可省略。 */
  stamp?: string;
  stampC?: Emphasis;
};

/**
 * 族群漲幅（2026-10-15）：同一個族群好幾檔一起動，例如塑化股齊漲。
 * 長條跟 rank 同一套；value 寫「漲停」「跌停」的那一檔，數值的位置改成一枚章、長條滿格。
 */
export type SectorSpec = Base & {
  template: 'sector';
  items: BarItem[];
  /** 結尾的觀察或疑問，0~2 個，例如「資金輪動？」。 */
  tags?: string[];
};

/** 明日觀察的一項：重點（text）＋一行說明（note）。 */
export type OutlookItem = ListItem & {
  /** 一行說明，8～18 字（例「高於預期壓抑降息期待」）。只有「一點一個畫面」時顯示。 */
  note?: string;
};

/**
 * 明日觀察（2026-11-16 使用者定案）：結尾「明天要看幾件事」，位置由程式找（outlook.js）。
 * 件數以旁白實際講到的為準；kicker／title 由程式依件數補（「明天要看|三件事」）。
 * layout 由產線決定（render-motion 的 finishOutlook），不交給 Claude：
 *   all    每項旁白都短 → 一二三同一個畫面，唸到哪一項它才進場（跟條列同一個樣子）
 *   paged  有一項講得長 → 一點一個畫面（重點＋一行說明），唸到下一點才換頁，上方有進度
 *   rows   活潑版（2026-12-31）：全部同一個畫面分列，唸到哪列哪列亮並帶出說明，講完的打勾
 */
export type OutlookSpec = Base & {
  template: 'outlook';
  /** 旁白講的時間：明天、下週…（最多 4 字） */
  when?: string;
  items: OutlookItem[];
  layout?: 'all' | 'paged' | 'rows';
};

export type MotionClipSpec =
  | ContrastSpec | ListSpec | QuoteSpec | EventSpec | LevelSpec
  | NumberSpec | RankSpec | SectorSpec | OutlookSpec;
