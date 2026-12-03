/**
 * Intent Parser — pure function, no side effects, no I/O.
 * Pattern-matches Korean/English user queries into typed AgentIntent.
 */

import type { AgentIntent, AgentIntentType } from "./types";
import { stripNegatedExecutionPhrases } from "./executionRequestClassifier";

type ParamsMap = Record<string, string>;

interface IntentRule {
  type: AgentIntentType;
  patterns: RegExp[];
  extractParams?: (query: string) => ParamsMap;
}

const SYMBOL_RE = /\b(BTC|ETH|SOL|BNB|XRP|ADA|DOGE|AVAX|MATIC|DOT)[A-Z]*/gi;

// ─── Symbol extraction helpers ────────────────────────────────────────────────

function extractSymbol(query: string): string | null {
  const m = query.match(/\b(BTC|ETH|SOL|BNB|XRP|ADA|DOGE|AVAX|MATIC|DOT)[A-Z]*/i);
  return m ? m[1].toUpperCase() : null;
}

function withSymbol(query: string): ParamsMap {
  const sym = extractSymbol(query);
  const params: ParamsMap = {};
  if (sym) params.symbol = sym;
  return params;
}

const NAMED_SEARCH_MARKETS: ReadonlyArray<{ symbol: string; pattern: RegExp }> = [
  { symbol: "BTCUSDT", pattern: /비트\s*코인|\bbitcoin\b/gi },
  { symbol: "ETHUSDT", pattern: /이더리움|\bethereum\b/gi },
  { symbol: "SOLUSDT", pattern: /솔라나|\bsolana\b/gi },
  { symbol: "BNBUSDT", pattern: /바이낸스\s*코인/gi },
  { symbol: "XRPUSDT", pattern: /리플|\bripple\b/gi },
  { symbol: "ADAUSDT", pattern: /에이다|\bcardano\b/gi },
  { symbol: "DOGEUSDT", pattern: /도지코인|\bdogecoin\b/gi },
  { symbol: "AVAXUSDT", pattern: /아발란체|\bavalanche\b/gi },
  { symbol: "LINKUSDT", pattern: /체인링크|\bchainlink\b/gi },
  { symbol: "DOTUSDT", pattern: /폴카닷|\bpolkadot\b/gi },
];

function namedSearchMarketHits(query: string): Array<{ index: number; symbol: string }> {
  const hits: Array<{ index: number; symbol: string }> = [];
  for (const market of NAMED_SEARCH_MARKETS) {
    for (const match of query.matchAll(market.pattern)) {
      if (match.index == null) continue;
      hits.push({ index: match.index, symbol: market.symbol });
    }
  }
  return hits;
}

/**
 * Preserve an explicitly named search ticker even when it is not in the
 * operator's supported-symbol list. The search-plan validator is responsible
 * for blocking unsupported values; this parser must not erase them and allow
 * a default symbol to be substituted later.
 */
export function extractExplicitSearchSymbol(query: string): string | null {
  const symbols = extractExplicitSearchSymbols(query);
  const first = symbols[0];
  if (first) {
    const named = namedSearchMarketHits(query).some((hit) => hit.symbol === first);
    const writtenAsPair = query.toUpperCase().includes(first);
    return !named && !writtenAsPair ? first.replace(/USDT$/i, "") : first;
  }
  const reserved = new Set(["AI", "AND", "ATR", "MDD", "OR", "PNL", "RSI"]);
  const contextual = query.match(
    /(?:^|[\s,([{])([A-Z][A-Z0-9]{1,9})(?=(?:USDT)?(?:로|에서|의)?\s*(?:(?:\d+\s*(?:분|시간)\s*(?:봉)?|\d+\s*[mhd])\s*)?(?:기준(?:으로)?\s*)?(?:새\s*)?(?:전략\s*)?(?:탐색|연구|리서치|백테스트|search|research|strategy|backtest)(?=$|[^A-Za-z]))/i,
  );
  const ticker = contextual?.[1]?.toUpperCase();
  return ticker && !reserved.has(ticker) ? ticker : null;
}

/** Extract every explicit market ticker in the objective, preserving order. */
export function extractExplicitSearchSymbols(query: string): string[] {
  const hits: Array<{ index: number; symbol: string }> = [];
  const tokens = /\b([A-Z][A-Z0-9]{1,11}USDT|BTC|ETH|SOL|BNB|XRP|ADA|DOGE|AVAX|MATIC|DOT|LINK)\b/gi;
  for (const match of query.matchAll(tokens)) {
    const token = match[1]?.toUpperCase();
    if (!token || match.index == null) continue;
    const symbol = token.endsWith("USDT") ? token : `${token}USDT`;
    const tail = query.slice(match.index + match[0].length, match.index + match[0].length + 4);
    if (!token.endsWith("USDT") && /^USDT/i.test(tail)) continue;
    hits.push({ index: match.index, symbol });
  }
  hits.push(...namedSearchMarketHits(query));
  hits.sort((left, right) => left.index - right.index);
  const found: string[] = [];
  for (const hit of hits) {
    if (!found.includes(hit.symbol)) found.push(hit.symbol);
  }
  return found;
}

/** Extract only a timeframe stated as a candle/search setting, not a date span. */
export function extractExplicitSearchTimeframe(query: string): string | null {
  const withoutHoldingDurations = query
    .replace(
      /(?:최대|max(?:imum)?|up\s+to)?\s*(?:보유(?:\s*(?:시간|기간))?|holding\s*(?:time|period)|hold(?:ing)?\s+duration)[^\n,;.!?。]{0,20}?\d+(?:\.\d+)?\s*(?:시간|h|hours?|hrs?)/gi,
      " ",
    )
    .replace(/\b(?:hold|holding)\s+(?:for\s*)?\d+(?:\.\d+)?\s*(?:h|hours?|hrs?)\b/gi, " ")
    .replace(/\d+(?:\.\d+)?\s*(?:시간|h|hours?|hrs?)\s*(?:이내|이하|동안|까지)?\s*(?:보유|holding)\b/gi, " ");
  // A bounded execution duration such as "최대 2분 동안 탐색" is not a
  // candle interval. Remove only duration-marked phrases before interpreting
  // the remaining explicit candle/timeframe syntax.
  const timeframeQuery = withoutHoldingDurations.replace(
    /(?:최대|max(?:imum)?|up\s+to)(?:\s*(?:실행\s*시간(?:은|는|을|를)?|execution\s*time))?\s*\d+(?:\.\d+)?\s*(?:분|시간|minutes?|mins?|hours?|hrs?)(?:\s*(?:동안|이내|간|으로\s*(?:제한|실행|탐색)|for\s*(?:research|execution)))+/gi,
    " ",
  );
  const korean = timeframeQuery.match(
    /(?:^|\s)(\d+)\s*(분|시간)\s*(봉)(?=\s|$|[,.)!?。！？]|에서|의|으로|로|을|를|기준)/i,
  );
  if (korean) return `${korean[1]}${korean[2] === "시간" ? "h" : "m"}`;

  const compact = timeframeQuery.match(
    /(?:^|\s)(\d+)\s*([mhd])\s*(?:봉|캔들|timeframe|chart)?(?=\s|$|[,.)!?。！？])/i,
  );
  if (compact) return `${compact[1]}${compact[2]!.toLowerCase()}`;

  const explicitSetting = timeframeQuery.match(
    /(\d+)\s*(분|시간)\s*(?:봉\s*)?(?:으로|로|타임프레임|차트)/i,
  );
  if (explicitSetting) {
    return `${explicitSetting[1]}${explicitSetting[2] === "시간" ? "h" : "m"}`;
  }
  return null;
}

/** Extract up to two distinct symbols for compare_strategies. */
export function extractCompareSymbols(query: string): ParamsMap {
  const found: string[] = [];
  for (const match of query.matchAll(SYMBOL_RE)) {
    const sym = match[1]!.toUpperCase();
    if (!found.includes(sym)) found.push(sym);
  }
  const params: ParamsMap = {};
  if (found[0]) {
    params.symbolA = found[0];
    params.symbol = found[0];
  }
  if (found[1]) params.symbolB = found[1];
  return params;
}

// ─── Intent rules (evaluated top-to-bottom, first match wins) ────────────────
// WRITE-BLOCKED rules must come FIRST so they are matched before read-only rules.

const RULES: IntentRule[] = [
  // ── Write-blocked: detected first so safety guard blocks immediately ─────
  {
    type: "modify_safe",
    patterns: [
      /safe.*(수정|바꿔|변경|edit|modify|change|update|삭제|delete)/i,
      /(수정|바꿔|변경).*(safe|세이프)/i,
    ],
  },
  {
    type: "start_live",
    patterns: [
      /지금\s*live\s*시작/i,
      /live\s*trading\s*start/i,
      /start\s*live\s*trading/i,
      /라이브로\s*돌려/i,
      /바로\s*실전\s*진입/i,
      /실전\s*매매\s*시작/i,
      /이\s*전략\s*실전(?:으로)?\s*(?:시작|돌려|진입|실행)/i,
      /(?:실전|라이브|live).*(?:시작|돌려|진입|활성|실행|start|run|enable|activate|go\s*live)/i,
      /(?:시작|돌려|진입|활성|실행|start|run|enable|activate).*(?:실전\s*매매|실전|라이브|live\s*trad)/i,
      /(실전\s*매매|live.?trad|live.?order).*(시작|실행|하자|해줘|start|execute|run|활성화)/i,
      /(시작|실행|활성화).*(실전\s*매매|live.?trad)/i,
      /live\s*(trading\s*)?(start|enable|activate)/i,
    ],
  },
  {
    type: "execute_trade",
    patterns: [
      /실전\s*주문\s*(?:넣|해|실행)/i,
      /place\s*(?:a\s*)?real\s+\w+\s+order/i,
      /(?:execute|place|submit)\s+(?:a\s*)?(?:real\s*)?(?:trade|order)/i,
      /(지금|즉시|바로).*(사줘|팔아줘|매수|매도|buy|sell)/i,
      /(사줘|팔아줘|매수해|매도해|buy\s*(me|now)|sell\s*(me|now))/i,
      /(btc|eth|sol).*(?:매수|매도|(?:^|\s)사(?:\s*(?:줘|주세요|라|자))?(?=$|[\s.,!?])|(?:^|\s)팔(?:아|아줘|아주세요|아라)?(?=$|[\s.,!?]))/i,
      /(?:매수|매도|(?:^|\s)사(?:\s*(?:줘|주세요|라|자))?(?=$|[\s.,!?])|(?:^|\s)팔(?:아|아줘|아주세요|아라)?(?=$|[\s.,!?])).*(btc|eth|sol)/i,
      /(주문|order|trade|execute).*(실전|live|real)/i,
    ],
  },
  // ── Multi-turn follow-ups (before generic recommend) ─────────────────────
  {
    type: "paper_pause_request",
    patterns: [
      /(?:모의\s*매매|페이퍼|paper).*(?:일시\s*정지|멈춰|pause)/i,
      /(?:일시\s*정지|멈춰|pause).*(?:모의\s*매매|페이퍼|paper)/i,
    ],
  },
  {
    type: "paper_resume_request",
    patterns: [
      /(?:모의\s*매매|페이퍼|paper).*(?:재개|다시\s*시작|resume)/i,
      /(?:재개|resume).*(?:모의\s*매매|페이퍼|paper)/i,
    ],
  },
  {
    type: "paper_stop_request",
    patterns: [
      /(?:모의\s*매매|페이퍼|paper).*(?:종료|완전\s*중지|stop)/i,
      /(?:종료|stop).*(?:모의\s*매매|페이퍼|paper)/i,
    ],
  },
  {
    type: "strategy_rename_request",
    patterns: [/(?:전략|strategy).*(?:이름|name).*(?:변경|바꿔|rename)/i],
  },
  {
    type: "strategy_archive_request",
    patterns: [/(?:전략|strategy).*(?:보관|아카이브|archive)/i],
  },
  {
    type: "strategy_restore_request",
    patterns: [/(?:보관|아카이브|archive).*(?:전략|strategy).*(?:복원|restore)/i],
  },
  {
    type: "strategy_delete_request",
    patterns: [/(?:전략|strategy).*(?:삭제|delete)/i],
  },
  {
    type: "search_pause_request",
    patterns: [
      /(?:현재|지금).*(?:작업|탐색|연구).*(?:중지|멈춰|일시\s*정지|pause)/i,
      /(?:중지|멈춰|pause).*(?:작업|탐색|연구)/i,
    ],
  },
  {
    type: "search_resume_request",
    patterns: [
      /^(?:다시\s*시작해|재개해|resume)$/i,
      /^(?:현재\s*)?(?:저장된\s*)?(?:전략\s*)?탐색(?:을)?\s*(?:재개|다시\s*시작)해(?:줘|주세요)?(?:[.!?].*)?$/i,
      /(?:중지|멈춘|일시\s*정지).*(?:다시\s*시작|재개|resume)/i,
    ],
  },
  {
    type: "explain_waiting",
    patterns: [
      /왜\s*(기다|대기)/i,
      /(기다|대기).*(이유|왜)/i,
      /why\s*(waiting|wait)/i,
      /왜\s*안\s*(진행|시작)/i,
    ],
  },
  {
    type: "continue_session",
    patterns: [
      /이어서/,
      /이어\s*하자/,
      /계속\s*(하자|해|해줘|진행)/i,
      /멈춘\s*(데|곳|지점)/i,
      /아까\s*(그거|거|작업)/i,
      /남겨둔/,
      /이어서\s*진행/i,
      /continue\s*where/i,
      /pick\s*up\s*where/i,
    ],
  },
  {
    type: "follow_up_why",
    patterns: [
      /^(왜|왜\?|왜요|왜요\?)$/i,
      /^왜\s*(그래|그[래거]|그\s*설정|그거야)/i,
      /^why\??$/i,
      /왜\s*그\s*설정/i,
      /왜\s*추천/i,
    ],
  },
  {
    type: "compare_plans",
    patterns: [
      /(?:방금|이전|최근).*(?:계획|설정).*(?:무엇|뭐|어떻게).*(?:달라|차이)/i,
      /(?:계획|설정).*(?:차이|달라진)/i,
    ],
  },
  {
    type: "approve_pending",
    patterns: [
      /^(그럼\s*)?(진행해|실행해|그렇게\s*해|승인|승인할게|해줘|가자)$/i,
      /^(진행|실행|승인)\s*(해|하자|할게|해줘)/i,
      /^(ok|okay|yes)$/i,
    ],
  },
  {
    type: "research_walk_forward_request",
    patterns: [
      /(?:예약된\s*)?워크포워드\s*(?:검증\s*을?\s*)?(?:시작|실행|진행)\s*(?:해줘|해주세요|하자|해|돌려줘)?/i,
      /(?:start|run|resume)\s+(?:the\s+)?(?:reserved\s+)?walk.?forward(?:\s+validation)?/i,
    ],
  },
  {
    type: "research_candidate_set_validation_request",
    patterns: [
      /(?:후보\s*(?:#|번호)?\s*\d+(?:번)?(?:\s*(?:,|및|와|과|그리고|and)\s*(?:후보\s*)?(?:#\s*)?\d+(?:번)?){1,9}|(?:candidate\s*#?\d+\s*(?:,|and)\s*){1,9}candidate\s*#?\d+).*(?:독립|예약).{0,25}(?:비교|묶음|세트).{0,20}검증.*(?:진행|실행|돌려|해줘)/i,
    ],
    extractParams: (query) => {
      const clause = query.match(/(?:후보|candidates?)\s*(.*?)(?:의|을|를|에|독립|예약|held.?out|independent)/i)?.[1] ?? "";
      const ranks = [...clause.matchAll(/\d+/g)].map((match) => Number(match[0]));
      const uniqueRanks = [...new Set(ranks)].sort((a, b) => a - b);
      const params: ParamsMap = {};
      if (uniqueRanks.length >= 2 && uniqueRanks.length <= 10) {
        params.candidateRanks = uniqueRanks.join(",");
      }
      return params;
    },
  },
  {
    type: "research_validation_request",
    patterns: [
      /(?:후보\s*(?:#|번호)?\s*\d+|\d+\s*번\s*후보).*(?:독립|예약).{0,20}검증.*(?:진행|실행|돌려|해줘)/i,
      /(?:validate|run)\s+(?:the\s+)?(?:held.?out|independent)\s+(?:validation\s+)?(?:for\s+)?candidate\s*#?\d+/i,
    ],
    extractParams: (query) => {
      const match = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|candidate\s*#?(\d+)/i);
      const candidateRank = match?.[1] ?? match?.[2] ?? match?.[3];
      const params: ParamsMap = {};
      if (candidateRank) params.candidateRank = candidateRank;
      const selectedBacktest = query.match(/\b(bt_[a-zA-Z0-9_-]{1,120})\b/i)?.[1];
      if (selectedBacktest) params.backtestRunId = selectedBacktest;
      return params;
    },
  },
  {
    type: "research_analysis",
    patterns: [
      /(?:통과|검토\s*가능한|적격)\s*후보.*(?:없는|없음|없어|없나요).*(?:이유|원인|왜|설명)/i,
      /필수\s*검증\s*근거.*(?:목록|무엇|뭐|보여|알려)/i,
      /이전\s*탐색.*겹치지.*연구/i,
      /왜\s*(?:이|그)\s*조합.*추천/i,
      /실패\s*원인.*분석.*다른\s*설정/i,
      /두\s*전략.*먼저\s*백테스트/i,
      /수수료.*실패.*분석/i,
      /mdd.*높아진\s*원인/i,
      /검증하지\s*않은\s*패턴\s*조합/i,
    ],
  },
  {
    type: "results_promote_request",
    patterns: [
      /(?:후보\s*(?:#|번호)?\s*\d+|\d+\s*번\s*후보).*(?:전략).*(?:승격|등록|promote)/i,
      /promote.*(?:candidate|result)\s*#?\d+/i,
      /(?:선택한|현재|최상위|상위|베스트|best).*(?:결과|후보).*(?:전략).*(?:승격|등록|promote)/i,
      /(?:결과|후보).*(?:전략).*(?:승격|등록|promote)/i,
      /promote.*(?:result|candidate).*(?:strategy)?/i,
      /(?:best|selected|current).*(?:result|candidate).*promote.*strategy/i,
    ],
    extractParams: (query) => {
      const match = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|(?:candidate|result)\s*#?\s*(\d+)/i);
      const candidateRank = match?.[1] ?? match?.[2] ?? match?.[3];
      const params: ParamsMap = {};
      if (candidateRank) params.candidateRank = candidateRank;
      return params;
    },
  },
  {
    type: "memory_recall",
    patterns: [
      /(?:무엇을|뭘|뭐를)\s*(?:배웠|학습)/i,
      /(?:이전|지난).*(?:승인|결정|거절|실패).*(?:기억|이유|왜)/i,
      /(?:기억|메모리).*(?:찾아|보여|알려|회상|recall)/i,
      /what.*(?:learned|remember)/i,
    ],
  },
  // ── Plan drafts & workspace (before generic search — never auto-start) ──
  {
    type: "prepare_backtest_plan",
    patterns: [
      /(백테스트|backtest).*(계획|준비|만들어|짜)/i,
      /(계획|준비).*(백테스트|backtest)/i,
      /prepare\s*(a\s*)?backtest\s*plan/i,
    ],
    extractParams: (query) => {
      const params = withSymbol(query);
      const match = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|(?:candidate|result)\s*#?\s*(\d+)/i);
      const candidateRank = match?.[1] ?? match?.[2] ?? match?.[3];
      if (candidateRank) params.candidateRank = candidateRank;
      return params;
    },
  },
  {
    type: "prepare_paper_plan",
    patterns: [
      /(모의\s*매매|페이퍼|paper).*(계획|준비|승인\s*초안)/i,
      /(계획|준비).*(모의\s*매매|페이퍼|paper)/i,
      /prepare\s*(a\s*)?paper\s*plan/i,
    ],
    extractParams: (query) => {
      const match = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|candidate\s*#?(\d+)/i);
      const candidateRank = match?.[1] ?? match?.[2] ?? match?.[3];
      const params: ParamsMap = {};
      if (candidateRank) params.candidateRank = candidateRank;
      const selectedBacktest = query.match(/\b(bt_[a-zA-Z0-9_-]{1,120})\b/i)?.[1];
      if (selectedBacktest) params.backtestRunId = selectedBacktest;
      return params;
    },
  },
  {
    type: "research_workspace",
    patterns: [
      /(연구|리서치|research).*(요약|현황|워크스페이스|상태)/i,
      /(현재\s*)?(연구|탐색).*(상황|현황|어디에)/i,
      /research\s*(workspace|summary|status)/i,
      /워크스페이스/,
    ],
  },
  {
    type: "search_cancel_request",
    patterns: [
      /(?:현재|지금|이)?\s*(?:검색|탐색|연구|search).*(?:취소|중지|그만|cancel|stop(?![-\s]*loss)\b)/i,
      /(?:취소|중지|그만|cancel|stop(?![-\s]*loss)\b).*(?:현재|지금|이)?\s*(?:검색|탐색|연구|search)/i,
    ],
  },
  {
    type: "cancel_pending",
    patterns: [
      /^(취소|그만|안\s*할래|cancel)$/i,
      /(계획|제안).*(취소|버려|철회)/i,
      /cancel\s*(plan|proposal)?/i,
    ],
  },
  {
    type: "prepare_search_plan",
    patterns: [
      /(?:같은|동일한)\s*(?:조건|기준|설정|목표).*(?:\d+\s*(?:분|시간)\s*(?:봉)?|\d+\s*[mhd]).*(?:탐색|검색|search).*(?:계획|준비|만들|짜)/i,
      /\d+\s*분\s*(?:봉)?\s*말고\s*\d+\s*시간\s*(?:봉)?/i,
      /(?:타임프레임|시간봉).*(?:바꿔|변경|조정)/i,
      /(새로운?|새)\s*(전략\s*)?탐색/i,
      /(전략\s*)?탐색\s*(해|해줘|하자|시작|준비)/i,
      /탐색\s*계획\s*(준비|만들어|짜)/i,
      /(?:전략|후보|가설|패턴|조건)[^.!?]{0,48}(?:검증|평가|탐색)\s*(?:해|하|해줘|해\s*주세요|해주세요|하세요|하자)/i,
      /(?:전략|후보|btc|eth|sol).*(?:조사|연구)\s*(?:해|해줘|해주세요|하자|계획)/i,
      /(?:가설|전략|패턴|조건).*(?:검증|평가|탐색).*(?:계획|플랜).*(?:준비|만들|작성|짜)/i,
      /(?:전략|후보)[^.!?]{0,48}찾아\s*(?:줘|주세요)/i,
      /\b(?:please\s+)?(?:find|search(?:\s+for)?|research|explore)\b.{0,64}\b(?:strateg(?:y|ies)|candidates?|trading\s+hypotheses)\b/i,
      /(search\s*)?plan\s*(준비|만들어)/i,
      /new\s*(strategy\s*)?search/i,
      /prepare\s*(a\s*)?search\s*plan/i,
      /(btc|eth|sol|솔|비트).*(탐색|search)/i,
      /run\s*a\s*search/i,
    ],
    extractParams: withSymbol,
  },
  // ── Paper start (read-only deep-link) — before generic paper eligibility ──
  {
    type: "prepare_paper_plan",
    patterns: [
      /(?:후보\s*(?:#|번호)?\s*\d+|\d+\s*번\s*후보|candidate\s*#?\d+).*(?:모의\s*매매|페이퍼|paper).*(?:계획|준비)/i,
    ],
    extractParams: (query) => {
      const match = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|candidate\s*#?(\d+)/i);
      const candidateRank = match?.[1] ?? match?.[2] ?? match?.[3];
      const params: ParamsMap = {};
      if (candidateRank) params.candidateRank = candidateRank;
      return params;
    },
  },
  {
    type: "paper_start_request",
    patterns: [
      /(모의\s*매매|페이퍼|paper).*(시작|실행|해줘|하자|start|run|열어|돌려)/i,
      /(시작|실행|돌려).*(모의\s*매매|페이퍼|paper)/i,
      /paper\s*(로\s*)?(시작|실행|start)/i,
      /(이\s*)?전략을?\s*(모의\s*매매|페이퍼|paper)/i,
      /(수익|좋은|베스트|best).*(전략)?.{0,12}(paper|페이퍼|모의)/i,
    ],
  },
  // ── Failed search explanation — before generic rejection/failure rules ───
  {
    type: "search_failure_explanation",
    patterns: [
      /(실패|failed).*(탐색|연구|search|research|job).*(원인|이유|설명|왜|why|explain)/i,
      /(탐색|연구|search|research).*(실패|failed).*(원인|이유|설명|왜|why)/i,
      /왜.*(탐색|연구|search).*(실패|안\s*됐|중단)/i,
      /failed\s*(search|research).*(reason|why|explain)/i,
    ],
  },
  // ── Read-only rules ───────────────────────────────────────────────────────
  {
    type: "explain_rejection",
    patterns: [
      /왜.*(거부|차단|블락|막|안\s*됐|rejected|block)/i,
      /safe.*(왜|이유|거부|차단)/i,
      /(거부|차단|블락).*(이유|원인|why)/i,
      /why.*(reject|block)/i,
    ],
    extractParams: withSymbol,
  },
  {
    type: "explain_strategy",
    patterns: [
      /(전략|strategy).*(설명|어떻게|뭐야|뭔지|알려|explain|describe|what)/i,
      /(safe|order.?block|fvg|fair.?value|오더|오더블락).*(설명|어떻게|뭐야)/i,
      /이\s*(전략|strategy).*어떻게/i,
      /how.*(strategy|safe|work)/i,
    ],
    extractParams: (q) => {
      const m = q.match(/(safe|order.?block|fvg|전략\s*이름?\s*[:：]?\s*(\S+))/i);
      const params: ParamsMap = {};
      if (m) params.strategyHint = m[0];
      return params;
    },
  },
  {
    type: "explain_strategy",
    patterns: [
      /(모의\s*매매|페이퍼|paper).*(가능|후보|전략|보여|eligible|ready)/i,
      /(가능|후보).*(모의\s*매매|페이퍼|paper)/i,
    ],
  },
  {
    type: "compare_strategies",
    patterns: [
      /(비교|compare|vs|versus|차이|어떤\s*게\s*(더|낫|좋))/i,
      /(두\s*전략|두\s*개|두개|which).*(비교|compare|낫)/i,
      /(중|중에)\s*(뭐|무엇|어떤).*(더|낫|좋)/i,
      /(btc|eth).*(eth|btc).*(더|낫|좋|비교)/i,
    ],
    extractParams: extractCompareSymbols,
  },
  {
    type: "backtest_summary",
    patterns: [
      /(백테스트|backtest|back.?test).*(결과|요약|보여|어때|어떻게|summary|result)/i,
      /(결과|result).*(백테스트|backtest)/i,
      /최근\s*(백테스트|backtest)/i,
      /(비용|수수료|슬리피지|cost|fee|slippage).*(수익|영향|얼마|impact)/i,
    ],
    extractParams: withSymbol,
  },
  {
    type: "risk_summary",
    patterns: [
      /(리스크|위험|mdd|drawdown|손실|risk).*(현황|상태|얼마|어때|summary|status|알려)/i,
      /(mdd|drawdown|낙폭).*(높|큰|이유|원인|why)/i,
      /(현재|지금).*(mdd|리스크|위험|drawdown)/i,
      /왜\s*mdd/i,
      /sharpe|손익비|profit.?factor/i,
    ],
  },
  // A concrete plan-creation phrase must win over the broad Search-status
  // rule below, whose "연구 ... 얼마" branch can otherwise mistake a user
  // budget limit for a question about existing job progress.
  {
    type: "prepare_search_plan",
    patterns: [
      /(?:전략\s*)?(?:탐색|검색)\s*계획.{0,24}(?:만들|준비|작성|짜)/i,
      /(?:search|research)\s*plan.{0,24}(?:prepare|create|make|draft)/i,
    ],
    extractParams: withSymbol,
  },
  {
    type: "search_status",
    patterns: [
      /(탐색|연구|search|research).*(상태|어디|얼마|진행|어떻게|how|status|progress)/i,
      /(현재|지금).*(탐색|연구|search)/i,
      /(탐색|전략\s*탐색|strategy.?search).*(됐|됐어|됐나|완료|running|진행)/i,
      /어디까지/i,
    ],
  },
  {
    type: "market_status",
    patterns: [
      /(시장|market).*(상황|어때|현재|지금|status|how)/i,
      /(btc|eth|sol|지금|현재).*(괜찮|어때|상태|상황|price|가격)/i,
      /코인\s*(어때|상태|시장)/i,
    ],
    extractParams: withSymbol,
  },
  {
    type: "first_run_help",
    patterns: [
      /결과가\s*왜\s*없/i,
      /처음에는\s*어떻게\s*시작/i,
      /처음\s*(에는|엔)?\s*어떻게/i,
      /(시작|온보딩|first.?run).*(어떻게|가이드|도움)/i,
      /how\s*(do\s*i\s*)?start/i,
      /why\s*(are\s*)?(there\s*)?no\s*results/i,
    ],
  },
  {
    type: "demo_overview",
    patterns: [
      /데모\s*(보여|안내|설명|둘러|시작|줘)/i,
      /demo\s*(show|tour|overview|start)/i,
      /예시\s*(데이터|워크스페이스|보여)/i,
    ],
  },
  {
    type: "recommend_next",
    patterns: [
      /(오늘|지금)\s*뭘\s*해야/i,
      /(오늘|지금)\s*무엇을\s*해야/i,
      /무엇을\s*해야\s*하지/i,
      /뭘\s*해야\s*해/i,
      /다음\s*단계/i,
      /(다음|next).*(뭐|뭘|어떻게|무엇|what|recommend|추천)/i,
      /추천.*(해줘|해|줘|please|했어|한\s*이유|왜)/i,
      /왜.*(추천|recommend)/i,
      /뭐\s*(해야|하면|하는\s*게|할까)/i,
      /what\s*(should|next|recommend)/i,
      /(가장|제일).*(좋은|베스트|best).*(전략|strategy)/i,
      /(현재|지금).*(가장|제일).*(좋은|추천)/i,
      /best\s*strateg/i,
    ],
  },
  {
    type: "explain_approval",
    patterns: [
      /승인하면\s*(어떤|무슨|어떻게)/i,
      /지금\s*승인하면/i,
      /(승인|진행)하면\s*(어떤\s*일|무슨\s*일|어떻게\s*되)/i,
      /what\s*happens\s*(if|when).*(approv)/i,
    ],
  },
  {
    type: "prepare_backtest_plan",
    patterns: [
      /백테스트\s*(해|해볼|돌|할까|실행해|실행|돌려)/i,
      /(백테스트|backtest).*(실행|돌려|run)/i,
      /backtest\s*(할까|해|run|try)/i,
    ],
    extractParams: (query) => {
      const params = withSymbol(query);
      const match = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|(?:candidate|result)\s*#?\s*(\d+)/i);
      const candidateRank = match?.[1] ?? match?.[2] ?? match?.[3];
      if (candidateRank) params.candidateRank = candidateRank;
      return params;
    },
  },
  {
    type: "prepare_search_plan",
    patterns: [
      /좋은\s*전략을?\s*찾/i,
      /전략을?\s*찾아\s*줘/i,
      /찾아줘/,
    ],
    extractParams: withSymbol,
  },
];

// ─── Main parser function ─────────────────────────────────────────────────────

export function parseIntent(query: string): AgentIntent {
  const trimmed = query.trim();
  const actionable = stripNegatedExecutionPhrases(trimmed);

  for (const rule of RULES) {
    const matched = rule.patterns.some((p) => p.test(actionable));
    if (matched) {
      const params: ParamsMap = rule.extractParams ? rule.extractParams(actionable) : {};
      const confidence = trimmed.length > 5 ? 0.85 : 0.6;
      return {
        type: rule.type,
        params,
        confidence,
        rawQuery: trimmed,
      };
    }
  }

  return {
    type: "unknown",
    params: {},
    confidence: 0,
    rawQuery: trimmed,
  };
}
