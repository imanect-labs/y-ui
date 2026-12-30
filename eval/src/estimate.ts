/** 回す前の費用の見積もり。モデルは呼ばない。 */

import { toSource } from "@imanect/yui";
import { dialogMessages, toolsI, uiReference } from "./arms.js";
import { costOf, worstCase, type Price } from "./budget.js";
import { buildMessages, type ShikiTool } from "./prompts.js";
import type { EvalTask } from "./tasks/types.js";

/**
 * 1 文字あたりのトークン数。2026-10-27 の実行（方式 I、552 生成）の入力トークンを、同じ数え方で組み立て直した
 * 文字数で割ると 0.665（書き方を 1 回読んだ生成）。Luna の値で、ほかのモデルの分は多めの見積もりで見る。
 */
export const TOKENS_PER_CHAR = 0.67;
/** ほかのモデルのトークナイザーが細かい場合の倍率（多めの見積もり）。 */
const HIGH_TOKENIZER = 1.5;
/** 図の前後の文章と、道具の呼び出し。 */
const PROSE_TOKENS = 60;
/** 思考の出力（1 往復あたり）。見込みと、多めの見積もり。 */
const THINKING = { likely: 50, high: 1000 };
const MAX_TURNS = 3;

export interface Estimate {
  generations: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
  /** 多めの見積もり（細かいトークナイザー・思考が長い）。 */
  highUsd: number;
  /** 全部の往復が出力の上限まで書き、入力もバイト数だけトークンになった場合（失敗のやり直しは含まない）。 */
  maxUsd: number;
}

/** 1 生成の、往復ごとの入力の文字数と、出力の文字数。書き方を 1 回読んでから書く場合。 */
export function charsOf(task: EvalTask, shiki: ShikiTool): { turns: number[]; output: number } {
  const base = buildMessages("I", task, undefined, shiki);
  const messages = task.history || task.toolSteps ? [base[0]!, ...dialogMessages(task, shiki)] : base;
  const first = messages.reduce((n, m) => n + (m.content?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0) + JSON.stringify(toolsI(task, shiki)).length;
  if (!task.gold) return { turns: [first], output: 60 };
  const read = uiReference({ name: "ui_reference", arguments: JSON.stringify({ kinds: [task.gold.kind] }) }).length;
  return { turns: [first, first + read + 60], output: toSource(task.gold).length };
}

export function estimate(tasks: EvalTask[], seeds: number, price: Price, maxTokens: number, shiki: ShikiTool): Estimate {
  const out: Estimate = { generations: tasks.length * seeds, inputTokens: 0, outputTokens: 0, usd: 0, highUsd: 0, maxUsd: 0 };
  for (const t of tasks) {
    const c = charsOf(t, shiki);
    const input = c.turns.reduce((a, b) => a + b, 0) * TOKENS_PER_CHAR;
    const output = c.output * TOKENS_PER_CHAR + PROSE_TOKENS + THINKING.likely * c.turns.length;
    out.inputTokens += input * seeds;
    out.outputTokens += output * seeds;
    out.usd += costOf(price, { promptTokens: input, completionTokens: output }) * seeds;
    out.highUsd += costOf(price, { promptTokens: input * HIGH_TOKENIZER, completionTokens: (output + (THINKING.high - THINKING.likely) * c.turns.length) * HIGH_TOKENIZER }) * seeds;
    const last = { role: "user" as const, content: "あ".repeat(c.turns.at(-1)! + maxTokens * 2) };
    out.maxUsd += worstCase(price, { messages: [last] }, maxTokens) * MAX_TURNS * seeds;
  }
  return out;
}
