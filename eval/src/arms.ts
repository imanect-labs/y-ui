/** 1 課題 × 1 方式を実行し、抽出結果を返す。 */

import { isEmpty, KINDS, parseMarkdown, type Kind } from "@imanect/yui";
import { kindGuide } from "@imanect/yui/guide";
import { chat, type ChatMessage, type ChatRequest, type ChatResult, type Endpoint, type ToolDef } from "./client.js";
import { chatAnthropic } from "./anthropic.js";
import { chatGemini } from "./gemini.js";
import { chatResponses } from "./responses.js";
import { extractJsonui } from "./extract/jsonui.js";
import { extractMermaid } from "./extract/mermaid.js";
import { extractYui } from "./extract/yui.js";
import { extractShiki } from "./extract/shiki.js";
import { historyMessages, historySize, joinParts, type DoneCall, type HistorySize } from "./history.js";
import { buildMessages, type ArmId, type Padding, type ShikiTool } from "./prompts.js";
import type { Extraction } from "./score.js";
import type { EvalTask, ToolStep } from "./tasks/types.js";

/** Shiki と同じく、検証に失敗したら最大 2 回まで直させる。 */
const SHIKI_MAX_REPAIRS = 2;

export type ChatFn = (req: ChatRequest, figureReady?: (text: string) => boolean) => Promise<ChatResult>;

export function endpointChat(ep: Endpoint): ChatFn {
  if (ep.api === "anthropic") return (req, figureReady) => chatAnthropic(ep, req, figureReady);
  if (ep.api === "gemini") return (req, figureReady) => chatGemini(ep, req, figureReady);
  if (ep.api === "responses") return (req, figureReady) => chatResponses(ep, req, figureReady);
  return (req, figureReady) => chat(ep, req, figureReady);
}

export interface GuideUse {
  read: string[];
  written: string[];
  unread: string[];
}

export interface ArmOutcome {
  extraction: Extraction;
  /** 1 回目の出力で構文が通ったか（A の修正ループの効果を分けて見る）。 */
  firstTrySyntaxOk: boolean;
  text: string;
  toolCalls: { name: string; arguments: string }[];
  turns: number;
  usage: { promptTokens: number; completionTokens: number; reasoningTokens: number; cachedTokens?: number };
  /** 往復ごとの文章（2 つ以上に分かれたときだけ）。text は、これを改行でつないだもの。 */
  textParts?: string[];
  /** 方式 I: 書き方を読んだ種類、図に書いた種類、読まずに書いた種類。 */
  guide?: GuideUse;
  /** 方式 I: この回答が次の発話以降の履歴に入れる量（文字数）。 */
  history?: HistorySize;
  /** 実際に応答した提供元（中継のサービスが返したとき）。 */
  providers?: string[];
  ttftMs?: number;
  firstFigureMs?: number;
  totalMs: number;
  promptChars: number;
  /** 各ターンの生成の終わり方（stop / tool_calls / MAX_TOKENS / MALFORMED_FUNCTION_CALL など）。 */
  finishReasons: string[];
}

/** ストリーミング中に、Yui の図が 1 行以上描ける状態になったか。 */
function yuiReady(text: string): boolean {
  return parseMarkdown(text).some((s) => s.type === "ui" && s.result.figure !== null && !isEmpty(s.result.figure));
}

function fenceClosed(lang: string): (text: string) => boolean {
  const re = new RegExp(`^ {0,3}(\`{3,}|~{3,})\\s*${lang}\\s*\\n[\\s\\S]*?\\n {0,3}\\1\\s*$`, "m");
  return (text) => re.test(text);
}

function addUsage(acc: ArmOutcome["usage"], r: ChatResult): void {
  acc.promptTokens += r.usage?.promptTokens ?? 0;
  acc.completionTokens += r.usage?.completionTokens ?? 0;
  acc.reasoningTokens += r.usage?.reasoningTokens ?? 0;
  if (r.usage?.cachedTokens !== undefined) acc.cachedTokens = (acc.cachedTokens ?? 0) + r.usage.cachedTokens;
}

export async function runArm(arm: ArmId, task: EvalTask, call: ChatFn, shiki: ShikiTool | null, pad?: Padding): Promise<ArmOutcome> {
  const messages = buildMessages(arm, task, pad, shiki);
  const promptChars = messages.reduce((n, m) => n + (m.content?.length ?? 0), 0) + (arm === "A" || arm === "A2" ? JSON.stringify(shiki?.tool ?? {}).length : 0);
  const usage = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 };

  if (arm === "A" || arm === "A2") {
    if (!shiki?.tool) throw new Error("方式 A には emit_ui の残っている Shiki のソース（--shiki-root）が必要です");
    let elapsed = 0;
    let firstTrySyntaxOk = true;
    let ttftMs: number | undefined;
    let text = "";
    const allCalls: { name: string; arguments: string }[] = [];
    let ex: ReturnType<typeof extractShiki> | null = null;
    let firstFigureMs: number | undefined;
    let turns = 0;
    const finishReasons: string[] = [];
    for (let attempt = 0; attempt <= SHIKI_MAX_REPAIRS; attempt++) {
      turns++;
      const req: ChatRequest = { messages, tools: [shiki.tool] };
      if (arm === "A2" && attempt === 0) req.toolChoice = { type: "function", function: { name: "emit_ui" } };
      const r = await call(req);
      if (ttftMs === undefined && r.ttftMs !== undefined) ttftMs = elapsed + r.ttftMs;
      elapsed += r.totalMs;
      addUsage(usage, r);
      finishReasons.push(r.finishReason ?? "");
      text += r.text;
      allCalls.push(...r.toolCalls);
      const cur = extractShiki(r.toolCalls);
      if (attempt === 0) firstTrySyntaxOk = cur.syntaxOk;
      if (!ex || cur.figures.length > 0 || cur.attempted) ex = cur;
      const emitted = r.toolCalls.filter((c) => c.name === "emit_ui");
      if (cur.figures.length > 0) {
        firstFigureMs = elapsed;
        break;
      }
      if (emitted.length === 0 || cur.syntaxOk) break;
      // 検証エラーを is_error の観測として返し、直させる（Shiki の emit_ui と同じ流れ）。
      messages.push({
        role: "assistant",
        content: r.text || null,
        tool_calls: r.toolCalls.map((c, i) => ({ id: c.id || `call_${attempt}_${i}`, type: "function" as const, function: { name: c.name, arguments: c.arguments } })),
      });
      r.toolCalls.forEach((c, i) => {
        const errs = cur.validationErrors[i] ?? [];
        messages.push({
          role: "tool",
          tool_call_id: c.id || `call_${attempt}_${i}`,
          content: errs.length === 0 ? "ok" : `UI スペックの検証に失敗しました:\n${errs.map((e) => `- ${e}`).join("\n")}\nエラーを直して再試行するか、通常のテキストで回答してください。`,
        } satisfies ChatMessage);
      });
    }
    const extraction: Extraction = { figures: ex!.figures, attempted: ex!.attempted, syntaxOk: ex!.syntaxOk, errors: ex!.errors, warnings: 0 };
    const out: ArmOutcome = { extraction, firstTrySyntaxOk, text, toolCalls: allCalls, turns, usage, totalMs: elapsed, promptChars, finishReasons };
    if (ttftMs !== undefined) out.ttftMs = ttftMs;
    if (firstFigureMs !== undefined) out.firstFigureMs = firstFigureMs;
    return out;
  }

  if (arm === "G" || arm === "H") {
    if (!shiki?.yuiGuide) throw new Error("方式 G・H には Shiki のソース（--shiki-root）の yui_guide.md が必要です");
    const guide = shiki.yuiGuide;
    return runOnDemand(messages, call, [YUI_GUIDE_TOOL], (c) => (c.name === "yui_guide" ? guide : `不明なツール: ${c.name}`), usage, promptChars);
  }
  if (arm === "I") return runArmI(task, messages, call, shiki, usage);

  const yui = arm === "B" || arm === "C" || arm === "F";
  const ready = yui ? yuiReady : arm === "D" ? fenceClosed("uijson") : fenceClosed("mermaid");
  const r = await call({ messages }, ready);
  addUsage(usage, r);
  const extraction =
    yui ? extractYui(r.text) : arm === "D" ? extractJsonui(r.text) : extractMermaid(r.text, task.category === "stack");
  const out: ArmOutcome = {
    extraction,
    firstTrySyntaxOk: extraction.syntaxOk,
    text: r.text,
    toolCalls: r.toolCalls,
    turns: 1,
    usage,
    totalMs: r.totalMs,
    promptChars,
    finishReasons: [r.finishReason ?? ""],
  };
  if (r.ttftMs !== undefined) out.ttftMs = r.ttftMs;
  if (r.firstFigureMs !== undefined && extraction.figures.length > 0) out.firstFigureMs = r.firstFigureMs;
  return out;
}

/** 方式 G・H で、書き方の全文を返すツール（Shiki の yui_guide.md をそのまま返す）。 */
export const YUI_GUIDE_TOOL: ToolDef = {
  type: "function",
  function: {
    name: "yui_guide",
    description: "回答の中に図（```ui ブロック）を書くための書き方を返す。図を書く前に 1 回呼ぶ。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
};

/**
 * 方式 I で、種類ごとの書き方を返すツール（Shiki の `ui_reference` と同じ形）。
 * 中身は @imanect/yui/guide の kindGuide で、Shiki が返すものと同じ。
 */
export const UI_REFERENCE_TOOL: ToolDef = {
  type: "function",
  function: {
    name: "ui_reference",
    description: "```ui ブロックの種類ごとの書き方（用途・書き方・オプション・上限・使い分け・作例）を返す。図を書く前に、使う種類を指定して呼ぶ。",
    parameters: {
      type: "object",
      properties: { kinds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5, description: "読む種類（早見の英字の名前。例: [\"pie\", \"calc\"]）" } },
      required: ["kinds"],
      additionalProperties: false,
    },
  },
};

/** ui_reference の結果（知らない種類は、知っている種類の一覧を添えて返す）。 */
export function uiReference(c: { name: string; arguments: string }): string {
  if (c.name !== "ui_reference") return `不明なツール: ${c.name}`;
  let kinds: unknown;
  try {
    kinds = (JSON.parse(c.arguments || "{}") as { kinds?: unknown }).kinds;
  } catch {
    return "引数が JSON ではありません。kinds に種類の名前の配列を渡してください。";
  }
  if (!Array.isArray(kinds) || kinds.length === 0) return "kinds に種類の名前の配列を渡してください。";
  return kinds
    .map((k) => String(k).trim().toLowerCase())
    .map((k) => ((KINDS as readonly string[]).includes(k) ? kindGuide(k as Kind) : `不明な種類: ${k}（使える種類: ${KINDS.join(", ")}）`))
    .join("\n\n");
}

/** 書き方を読みに行くための往復の上限（読む → 書く、に 1 回の余裕）。 */
const ON_DEMAND_MAX_TURNS = 3;

/**
 * 方式 G・H・I: system には短い案内だけを置き、書き方はモデルがツールを呼んだときに返す。
 * 「必要なときだけ読み込む」方式の品質（読みに行くか・読まずに書いて崩れないか）と往復の増分を測る。
 */
async function runOnDemand(
  messages: ChatMessage[],
  call: ChatFn,
  tools: ToolDef[],
  respond: (c: { name: string; arguments: string }) => string,
  usage: ArmOutcome["usage"],
  promptChars: number,
): Promise<ArmOutcome> {
  let elapsed = 0;
  const parts: string[] = [];
  const providers = new Set<string>();
  let ttftMs: number | undefined;
  let firstFigureMs: number | undefined;
  const allCalls: { id: string; name: string; arguments: string }[] = [];
  const finishReasons: string[] = [];
  let turns = 0;
  for (let i = 0; i < ON_DEMAND_MAX_TURNS; i++) {
    turns++;
    const r = await call({ messages, tools }, yuiReady);
    if (ttftMs === undefined && r.ttftMs !== undefined) ttftMs = elapsed + r.ttftMs;
    if (firstFigureMs === undefined && r.firstFigureMs !== undefined) firstFigureMs = elapsed + r.firstFigureMs;
    elapsed += r.totalMs;
    addUsage(usage, r);
    finishReasons.push(r.finishReason ?? "");
    parts.push(r.text);
    if (r.provider) providers.add(r.provider);
    allCalls.push(...r.toolCalls);
    if (r.toolCalls.length === 0) break;
    messages.push({
      role: "assistant",
      content: r.text || null,
      tool_calls: r.toolCalls.map((c, j) => ({ id: c.id || `call_${i}_${j}`, type: "function" as const, function: { name: c.name, arguments: c.arguments || "{}" } })),
    });
    r.toolCalls.forEach((c, j) => {
      messages.push({ role: "tool", tool_call_id: c.id || `call_${i}_${j}`, content: respond(c) });
    });
  }
  // 往復ごとの文章は別の段落。つなげると、前置きの直後の ```ui が行頭から外れて図に見えなくなる。
  const text = joinParts(parts);
  const extraction = extractYui(text);
  const out: ArmOutcome = {
    extraction,
    firstTrySyntaxOk: extraction.syntaxOk,
    text,
    toolCalls: allCalls,
    turns,
    usage,
    totalMs: elapsed,
    promptChars: promptChars + tools.reduce((n, t) => n + JSON.stringify(t).length, 0),
    finishReasons,
  };
  if (parts.filter((p) => p !== "").length > 1) out.textParts = parts;
  if (providers.size) out.providers = [...providers];
  if (ttftMs !== undefined) out.ttftMs = ttftMs;
  if (firstFigureMs !== undefined && extraction.figures.length > 0) out.firstFigureMs = firstFigureMs;
  return out;
}


// ------------------------------------------------------------ 方式 I

/** 道具の結果から図を書く課題で渡す csv.query（名前は、Shiki が送信時に `.` を `_` に写した形）。 */
export function csvQueryTool(description: string): ToolDef {
  return {
    type: "function",
    function: {
      name: "csv_query",
      description,
      parameters: {
        type: "object",
        properties: { node_id: { type: "string", description: "CSV のノード ID（テーブル名 data）" }, sql: { type: "string", description: "読み取り専用 SELECT（主 CSV は data）" } },
        required: ["node_id", "sql"],
      },
    },
  };
}

function done(s: ToolStep): DoneCall {
  const args = JSON.stringify(s.arguments);
  return { name: s.name, arguments: args, result: s.result ?? uiReference({ name: s.name, arguments: args }), ok: true };
}

const kindsOf = (args: string): string[] => {
  try {
    const k = (JSON.parse(args || "{}") as { kinds?: unknown }).kinds;
    return Array.isArray(k) ? k.map((x) => String(x).trim().toLowerCase()) : [];
  } catch {
    return [];
  }
};

/** 文章の中の ```ui ブロックの種類（読めなかったブロックも、1 行目の先頭の語で数える）。 */
export function writtenKinds(text: string): string[] {
  const out = new Set<string>();
  for (const seg of parseMarkdown(text, { final: true })) {
    if (seg.type !== "ui") continue;
    const kind = seg.result.figure?.kind ?? seg.kind ?? /^\s*([a-z]+)/i.exec(seg.source)?.[1]?.toLowerCase();
    if (kind && (KINDS as readonly string[]).includes(kind)) out.add(kind);
  }
  return [...out];
}

/**
 * 読まずに書いた種類。図を書いた時点までに読んだ種類（同じ往復の中で後から読んだものは含めない）と、
 * 会話に残っている書き方（前のターンで読んだもの）を「読んだ」とみなす。
 */
export function guideUse(turns: { text: string; calls: { name: string; arguments: string }[] }[], inHistory: string[]): GuideUse {
  const read = new Set<string>();
  const written = new Set<string>();
  const unread = new Set<string>();
  for (const t of turns) {
    for (const k of writtenKinds(t.text)) {
      written.add(k);
      if (!read.has(k) && !inHistory.includes(k)) unread.add(k);
    }
    for (const c of t.calls) if (c.name === "ui_reference") for (const k of kindsOf(c.arguments)) read.add(k);
  }
  return { read: [...read], written: [...written], unread: [...unread] };
}

/** 会話の途中の課題のメッセージ（system の後ろ）。 */
export function dialogMessages(task: EvalTask, shiki: ShikiTool): ChatMessage[] {
  if (!shiki.history) throw new Error("会話の途中の課題には、作業記録を履歴に残す版の Shiki のソース（--shiki-root）が必要です");
  const turns = (task.history ?? []).map((t) => ({ user: t.user, calls: t.calls.map(done), answer: t.answer }));
  const out: ChatMessage[] = historyMessages(turns, task.question, shiki.history);
  if (task.toolSteps?.length) {
    const steps = task.toolSteps.map(done);
    out.push({ role: "assistant", content: null, tool_calls: steps.map((c, i) => ({ id: `given_${i}`, type: "function" as const, function: { name: c.name, arguments: c.arguments } })) });
    steps.forEach((c, i) => out.push({ role: "tool", tool_call_id: `given_${i}`, content: c.result }));
  }
  return out;
}

const NO_MORE_SQL = "SQL の実行に失敗しました。すでに得た結果を使って回答してください。";
const answered = (result: string) => ({ result, ok: result !== NO_MORE_SQL });

/** 済んでいる道具の結果のほかに集計はできない。同じ SQL なら同じ結果を返す。 */
export function respondI(task: EvalTask): (c: { name: string; arguments: string }) => string {
  const known = [...(task.toolSteps ?? []), ...(task.history ?? []).flatMap((t) => t.calls)].filter((s) => s.result !== undefined);
  return (c) => {
    if (c.name !== "csv_query") return uiReference(c);
    let sql: unknown;
    try {
      sql = (JSON.parse(c.arguments || "{}") as { sql?: unknown }).sql;
    } catch {
      return "引数が JSON ではありません。";
    }
    const squash = (s: unknown) => String(s).replace(/\s+/g, " ").trim().toLowerCase();
    return known.find((s) => s.name === c.name && squash(s.arguments.sql) === squash(sql))?.result ?? NO_MORE_SQL;
  };
}

/** 方式 I の道具。csv_query は、それを使った会話の課題にだけ渡す。 */
export function toolsI(task: EvalTask, shiki: ShikiTool | null): ToolDef[] {
  const usesCsv = [...(task.toolSteps ?? []), ...(task.history ?? []).flatMap((t) => t.calls)].some((s) => s.name === "csv_query");
  if (!usesCsv) return [UI_REFERENCE_TOOL];
  if (!shiki?.csvQueryDescription) throw new Error("道具の結果を使う課題には、csv.query のある Shiki のソース（--shiki-root）が必要です");
  return [csvQueryTool(shiki.csvQueryDescription), UI_REFERENCE_TOOL];
}

async function runArmI(task: EvalTask, base: ChatMessage[], call: ChatFn, shiki: ShikiTool | null, usage: ArmOutcome["usage"]): Promise<ArmOutcome> {
  const messages = task.history || task.toolSteps ? [base[0]!, ...dialogMessages(task, shiki!)] : base;
  const promptChars = messages.reduce((n, m) => n + (m.content?.length ?? 0), 0);
  const turns: { text: string; calls: DoneCall[] }[] = [];
  const respond = respondI(task);
  const spy: ChatFn = async (req, ready) => {
    const r = await call(req, ready);
    turns.push({ text: r.text, calls: r.toolCalls.map((c) => ({ name: c.name, arguments: c.arguments || "{}", ...answered(respond(c)) })) });
    return r;
  };
  const out = await runOnDemand(messages, spy, toolsI(task, shiki), respond, usage, promptChars);
  const inHistory = (task.history ?? []).flatMap((t) => t.calls).filter((c) => c.name === "ui_reference").flatMap((c) => kindsOf(JSON.stringify(c.arguments)));
  out.guide = guideUse(turns, inHistory);
  if (shiki?.history) {
    out.history = historySize(turns.map((t) => t.text), [...(task.toolSteps ?? []).map(done), ...turns.flatMap((t) => t.calls)], shiki.history);
  }
  return out;
}
