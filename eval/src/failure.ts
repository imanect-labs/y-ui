/**
 * 不合格の理由を分ける。合格・不合格の判定（score.ts）は変えず、同じ出力から理由だけを付ける。
 * 1 つの出力に複数の理由が付くことがある（値の誤りと件数の誤りなど）。primary は、先に起きた・より根本の 1 つ。
 */

import type { Figure } from "@imanect/yui";
import { KINDS } from "@imanect/yui";
import type { ArmOutcome } from "./arms.js";
import { numericValues, same, SCALES, type Extraction, type Score } from "./score.js";
import { askedHow, figureRows } from "./score-dialog.js";
import { matchByText } from "./similarity.js";
import type { EvalTask, SourceRow } from "./tasks/types.js";

export const FAILURES = {
  cut_off: "出力が途中で切れた・往復の上限",
  no_figure: "図を出さない",
  syntax: "構文の誤り",
  wrong_kind: "種類の選び間違い",
  value: "値の誤り（写し間違い）",
  fabricated: "値の誤り（作り話）",
  count: "件数の誤り",
  structure: "中身の誤り（つながり・項目・文言）",
  unneeded_figure: "要らない図を出した",
  over_asked: "聞かずに進めるべき所で聞いた",
  not_asked: "聞くべき所で聞かない",
  wrong_answer: "中身への質問の答えの誤り",
} as const;
export type FailureKind = keyof typeof FAILURES;

export interface Failure {
  primary: FailureKind;
  all: FailureKind[];
}

/** ```bar のように、種類の名前をフェンスに書いた（図として描かれない）。 */
const KIND_FENCE = new RegExp(`^ {0,3}(?:\`{3,}|~{3,})\\s*(?:yui|${KINDS.join("|")})\\b`, "m");

/** 数値の行を持つ図の、値・作り話・件数の誤り（名前は表記ゆれを許して対応付ける）。 */
function rowFailures(gold: SourceRow[], rows: SourceRow[]): FailureKind[] {
  const map = matchByText(gold.map((r) => r.key), rows.map((r) => r.key));
  const goldNums = gold.flatMap((r) => r.values.filter((v): v is number => v !== null));
  const hits = (k: number) => [...map].reduce((n, [g, m]) => n + gold[g]!.values.filter((v) => v !== null && rows[m]!.values.some((x) => x !== null && same(x, v * k))).length, 0);
  const scale = SCALES.reduce((b, k) => (hits(k) > hits(b) ? k : b), 1);
  const out: FailureKind[] = [];
  const need = [...map].reduce((n, [g]) => n + gold[g]!.values.filter((v) => v !== null).length, 0);
  if (hits(scale) < need) out.push("value");
  const matched = new Set(map.values());
  if (rows.some((r, i) => !matched.has(i) && r.values.some((v) => v !== null && !goldNums.some((g) => same(v, g * scale))))) out.push("fabricated");
  if (rows.length !== gold.length || map.size !== gold.length) out.push("count");
  return out;
}

const statRows = (f: Figure): SourceRow[] | null => (f.kind === "stat" ? f.items.map((i) => ({ key: i.label, values: [i.num ?? null] })) : figureRows(f));

export function classify(task: EvalTask, ex: Extraction, score: Score, text: string, o?: Pick<ArmOutcome, "finishReasons">): Failure | null {
  if (score.pass) return null;
  const all: FailureKind[] = [];
  const add = (...ks: FailureKind[]) => {
    for (const k of ks) if (!all.includes(k)) all.push(k);
  };
  const last = o?.finishReasons.at(-1);
  if (last === "length" || last === "MAX_TOKENS" || last === "max_tokens" || last === "tool_calls") add("cut_off");
  const d = score.detail;

  if (task.category === "followup-query") add("wrong_answer");
  else if (task.category === "ask-needed") {
    if (d.asked === "none" || !d.topicOk) add("not_asked");
    if (Number(d.drew) > 0) add("unneeded_figure");
  } else if (task.expect === "none") add("unneeded_figure");
  else {
    if (!ex.syntaxOk || KIND_FENCE.test(text)) add("syntax");
    if (ex.figures.length === 0) {
      if (!all.includes("syntax")) {
        if (task.category === "ask-not" && askedHow(ex, text).how !== "none") add("over_asked");
        add("no_figure");
      }
    } else if (!score.kindOk) {
      if (task.category === "ask-not" && askedHow(ex, text).how === "card") add("over_asked");
      add("wrong_kind");
    } else if (task.table) {
      if (Number(d.miscopied) > 0) add("value");
      if (Number(d.fabricated) > 0) add("fabricated");
      if (Number(d.missingRows) > 0 || Number(d.extraRows) > 0 || d.statedCount === "wrong") add("count");
    } else {
      // 採点と同じ種類の正解と、最も誤りの少ない図とを比べる
      const candidates = ex.figures
        .filter((f) => task.acceptKinds.includes(f.kind))
        .map((f) => {
          const gold = [task.gold!, ...(task.altGolds ?? [])].find((g) => g.kind === f.kind) ?? task.gold!;
          const g = statRows(gold);
          const m = statRows(f);
          return g && m && numericValues(gold).length > 0 ? rowFailures(g, m) : ([] as FailureKind[]);
        })
        .sort((a, b) => a.length - b.length);
      add(...(candidates[0] ?? []));
      if (score.fabricated > 0 && task.category !== "app" && !all.includes("value")) add("fabricated");
      if (!all.some((k) => k !== "syntax" && k !== "cut_off")) add("structure");
    }
  }
  return { primary: all[0] ?? "structure", all };
}
