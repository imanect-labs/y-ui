/**
 * 次の発話以降の履歴に何が残るか。Shiki の履歴の組み立て（crates/chat/src/worker の generate.rs・
 * history.rs・history_work_log.rs）と同じ規則で作り、量も同じ規則で数える。
 *
 * - 前の回答は本文だけを残す（道具の前後で分かれた文章は改行でつなぐ）。道具の呼び出しと結果は本文に入れない。
 * - 直近の数ターンだけ、呼び出しごとに 1 行の作業記録を、次の利用者の発話の前に置く。
 *   直前のターンは長く、それより前は短く切る。
 *
 * 文言と上限は Shiki のソースから読む（このリポジトリに写さない）。
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readRustString } from "./rust.js";

export interface LogDetail {
  maxCalls: number;
  inputChars: number;
  resultChars: number;
  totalChars: number;
}

export interface HistoryRule {
  /** 作業記録を添える直近のターン数。 */
  turns: number;
  latest: LogDetail;
  older: LogDetail;
  /** 途中で切れた印。 */
  clipped: string;
  /** 記録の枠の文。`{body}` に各行が入る。 */
  frame: string;
}

/** 記録の行の書き方。Shiki のソースに同じ文字列があることを読み込み時に確かめる。 */
const LINE_LITERALS = ['"- {name} {args} → {outcome}"', '"成功: {}"', '"失敗: {}"', '"- ほか {} 件の呼び出し（記録の上限で省略）"'];

/** 記録しないメタツール（計画の更新・道具の検索・保存済みの記録の読み戻し）。 */
const SKIPPED = new Set(["plan", "tool_search", "recall_read", "recall_search"]);

const WORK_LOG_FILE = "crates/chat/src/worker/history_work_log.rs";

/** Shiki のソースから規則を読む。作業記録の無い古い版なら undefined、形が変わっていれば失敗する。 */
export function loadHistoryRule(shikiRoot: string): HistoryRule | undefined {
  const path = join(shikiRoot, WORK_LOG_FILE);
  if (!existsSync(path)) return undefined;
  return parseHistoryRule(readFileSync(path, "utf8"), readFileSync(join(shikiRoot, "crates/llm-gateway/src/lib.rs"), "utf8"));
}

export function parseHistoryRule(src: string, gatewaySrc: string): HistoryRule {
  const fail = (what: string): never => {
    throw new Error(`Shiki の履歴の規則（${WORK_LOG_FILE}）から ${what} を読めません。eval/src/history.ts を今の Shiki に合わせてください`);
  };
  const at = (s: string, needle: string, from = 0): number => {
    const i = s.indexOf(needle, from);
    return i < 0 ? fail(needle) : i;
  };
  const num = (body: string, name: string): number => {
    const m = new RegExp(`\\b${name}:\\s*([\\d_]+)`).exec(body);
    return m ? Number(m[1]!.replace(/_/g, "")) : fail(name);
  };
  const detail = (name: string): LogDetail => {
    const from = at(src, `const ${name}: Self = Self {`);
    const body = src.slice(from, src.indexOf("}", from));
    return { maxCalls: num(body, "max_calls"), inputChars: num(body, "input_chars"), resultChars: num(body, "result_chars"), totalChars: num(body, "total_chars") };
  };
  const turns = /const WORK_LOG_TURNS: usize = (\d+)/.exec(src)?.[1] ?? fail("WORK_LOG_TURNS");
  for (const l of LINE_LITERALS) at(src, l);
  const clipped = readRustString(src, at(src, "const CLIPPED: &str"));
  const mark = readRustString(gatewaySrc, at(gatewaySrc, "const WORK_LOG_MARK: &str"));
  const frame = readRustString(src, at(src, "Some(format!(", at(src, "fn work_log("))).replace("{WORK_LOG_MARK}", mark).replace("{CLIPPED}", clipped);
  if (!frame.includes("{body}")) fail("{body}");
  return { turns: Number(turns), latest: detail("LATEST"), older: detail("OLDER"), clipped, frame };
}

const chars = (s: string) => [...s].length;

function oneLine(s: string, max: number, clipped: string): string {
  const c = s.split(/\s+/).filter(Boolean).join(" ");
  const cs = [...c];
  return cs.length <= max ? c : `${cs.slice(0, max).join("")}${clipped}`;
}

export interface DoneCall {
  name: string;
  arguments: string;
  result: string;
  ok: boolean;
}

/** 1 ターンの作業記録。記録する呼び出しが無ければ null。 */
export function workLog(calls: DoneCall[], detail: LogDetail, rule: HistoryRule): string | null {
  const shown = calls.filter((c) => !SKIPPED.has(c.name));
  if (shown.length === 0) return null;
  const lines: string[] = [];
  let used = 0;
  for (const c of shown.slice(0, detail.maxCalls)) {
    const line = `- ${c.name} ${oneLine(c.arguments, detail.inputChars, rule.clipped)} → ${c.ok ? "成功" : "失敗"}: ${oneLine(c.result, detail.resultChars, rule.clipped)}`;
    used += chars(line);
    if (used > detail.totalChars && lines.length > 0) break;
    lines.push(line);
  }
  if (shown.length > lines.length) lines.push(`- ほか ${shown.length - lines.length} 件の呼び出し（記録の上限で省略）`);
  // 結果の中の閉じタグで枠を抜けさせない
  const body = lines.join("\n").replace(/<(?=\s*\/\s*work_log)/gi, "<\\");
  return rule.frame.replace("{body}", () => body);
}

/** 道具の前後で分かれた文章をつなぐ（Shiki の message_text と同じく改行 1 つ）。 */
export function joinParts(parts: string[]): string {
  return parts.filter((p) => p !== "").join("\n");
}

export interface HistorySize {
  /** 回答の本文（以後ずっと残る）。 */
  body: number;
  /** 次の発話に添えられる作業記録。 */
  latestLog: number;
  /** その次から rule.turns ターン目まで添えられる、短い作業記録。 */
  olderLog: number;
}

/** この回答が、次の発話以降の履歴に入れる量（文字数）。 */
export function historySize(parts: string[], calls: DoneCall[], rule: HistoryRule): HistorySize {
  return {
    body: chars(joinParts(parts)),
    latestLog: chars(workLog(calls, rule.latest, rule) ?? ""),
    olderLog: chars(workLog(calls, rule.older, rule) ?? ""),
  };
}

export interface DoneTurn {
  user: string;
  calls: DoneCall[];
  answer: string;
}

/** 終わったターンと今の発話を、Shiki が次の生成に渡す形のメッセージにする。 */
export function historyMessages(turns: DoneTurn[], question: string, rule: HistoryRule): { role: "user" | "assistant"; content: string }[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  let pending: string | null = null;
  const pushUser = (text: string) => {
    // Shiki は作業記録と発話を別のブロックで持ち、Chat Completions へは区切りを入れずに 1 つの文字列で送る
    out.push({ role: "user", content: `${pending ?? ""}${text}` });
    pending = null;
  };
  turns.forEach((t, i) => {
    pushUser(t.user);
    out.push({ role: "assistant", content: t.answer });
    const back = turns.length - i;
    pending = back <= rule.turns ? workLog(t.calls, back === 1 ? rule.latest : rule.older, rule) : null;
  });
  pushUser(question);
  return out;
}
