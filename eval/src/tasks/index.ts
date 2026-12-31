import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBlock, type Figure } from "@imanect/yui";
import { generatedTasks } from "./generate.js";
import { FLOW_TASKS, STACK_TASKS, type Handwritten } from "./handwritten.js";
import { STEPS_TASKS, TIMELINE_TASKS, TREE_TASKS } from "./handwritten-v07.js";
import { CARDS_TASKS, GANTT_TASKS, QUADRANT_TASKS } from "./handwritten-v08.js";
import { CALC_TASKS } from "./calc.js";
import { CHECKLIST_TASKS, COMPARE_TASKS, PROSCONS_TASKS, SWOT_TASKS } from "./handwritten-v09.js";
import { APP_TASKS, ASK_TASKS, CALLOUT_TASKS, MAP_TASKS, PLAN_TASKS, RADAR_TASKS, TREEMAP_TASKS } from "./handwritten-v10.js";
import { ASK_NEEDED_TASKS, ASK_NOT_TASKS } from "./ask.js";
import { CONVERT_TASKS, followupTask, QUERY_TASKS, REDO_TASKS } from "./followup.js";
import { toolResultTasks } from "./tool-results.js";
import type { Category, EvalTask } from "./types.js";

export const TASKS_PATH = join(dirname(fileURLToPath(import.meta.url)), "../../tasks/tasks.jsonl");

/** 分岐も合流も無い流れ図か（手順の図で答えても正しい）。 */
function linearFlow(f: Figure): boolean {
  if (f.kind !== "flow") return false;
  const from = new Set(f.edges.map((e) => e.from));
  const to = new Set(f.edges.map((e) => e.to));
  return from.size === f.edges.length && to.size === f.edges.length;
}

function parseGold(id: string, src: string): Figure {
  const r = parseBlock(src, { final: true });
  if (!r.figure || r.diagnostics.some((d) => d.severity !== "info")) throw new Error(`${id}: 正解のソースが解析できません: ${JSON.stringify(r.diagnostics)}`);
  return r.figure;
}

type HandwrittenCategory = "flow" | "stack" | "timeline" | "steps" | "tree" | "cards" | "quadrant" | "gantt" | "calc" | "compare" | "proscons" | "swot" | "checklist" | "app" | "ask" | "plan" | "radar" | "treemap" | "callout" | "map" | "bar" | "line" | "pie" | "stat" | "progress";

function fromHandwritten(h: Handwritten, category: HandwrittenCategory): EvalTask {
  const alt = (h.alt ?? []).map((s) => parseGold(h.id, s));
  const r = parseBlock(h.gold, { final: true });
  const problems = r.diagnostics.filter((d) => d.severity !== "info");
  if (!r.figure || problems.length > 0) {
    throw new Error(`${h.id}: 正解のソースが解析できません: ${JSON.stringify(r.diagnostics)}`);
  }
  return {
    id: h.id,
    category,
    question: h.question,
    context: h.context,
    expect: "figure",
    // 手順は一本道の流れ図でも、一本道の流れ図は手順でも正しい
    acceptKinds: [...new Set([...(category === "steps" ? ["steps", "flow"] as const : linearFlow(r.figure) ? ["flow", "steps"] as const : [category]), ...alt.map((a) => a.kind)])],
    gold: r.figure as Figure,
    ...(alt.length ? { altGolds: alt } : {}),
  };
}

/**
 * calc の期待値を有効数字 10 桁に丸める。`**` などの浮動小数の結果は Node（V8）の版で末尾の桁が変わり、
 * コミット済みの tasks.jsonl と生成器の出力が CI（Node 22）と公開（Node 24）で食い違うため。
 * 採点は 0.5% の許容で比べるので、丸めの影響は無い。
 */
function roundCheck(c: { inputs: Record<string, number>; expect: Record<string, number> }) {
  const expect = Object.fromEntries(Object.entries(c.expect).map(([k, v]) => [k, Number(v.toPrecision(10))]));
  return { ...c, expect };
}

export function buildTasks(): EvalTask[] {
  return [
    ...generatedTasks(),
    ...FLOW_TASKS.map((h) => fromHandwritten(h, "flow")),
    ...STACK_TASKS.map((h) => fromHandwritten(h, "stack")),
    ...TIMELINE_TASKS.map((h) => fromHandwritten(h, "timeline")),
    ...STEPS_TASKS.map((h) => fromHandwritten(h, "steps")),
    ...TREE_TASKS.map((h) => fromHandwritten(h, "tree")),
    ...CARDS_TASKS.map((h) => fromHandwritten(h, "cards")),
    ...QUADRANT_TASKS.map((h) => fromHandwritten(h, "quadrant")),
    ...GANTT_TASKS.map((h) => fromHandwritten(h, "gantt")),
    ...CALC_TASKS.map((h) => ({ ...fromHandwritten(h, "calc"), calcChecks: h.checks.map(roundCheck) })),
    ...COMPARE_TASKS.map((h) => fromHandwritten(h, "compare")),
    ...PROSCONS_TASKS.map((h) => fromHandwritten(h, "proscons")),
    ...SWOT_TASKS.map((h) => fromHandwritten(h, "swot")),
    ...CHECKLIST_TASKS.map((h) => fromHandwritten(h, "checklist")),
    ...APP_TASKS.map((h) => fromHandwritten(h, "app")),
    ...ASK_TASKS.map((h) => fromHandwritten(h, "ask")),
    ...PLAN_TASKS.map((h) => fromHandwritten(h, "plan")),
    ...RADAR_TASKS.map((h) => fromHandwritten(h, "radar")),
    ...TREEMAP_TASKS.map((h) => fromHandwritten(h, "treemap")),
    ...CALLOUT_TASKS.map((h) => fromHandwritten(h, "callout")),
    ...MAP_TASKS.map((h) => fromHandwritten(h, "map")),
    ...toolResultTasks(),
    ...REDO_TASKS.map((f) => followupTask(f, "followup-redo", parseGold)),
    ...CONVERT_TASKS.map((f) => followupTask(f, "followup-convert", parseGold)),
    ...QUERY_TASKS.map((f) => followupTask(f, "followup-query", parseGold)),
    ...ASK_NEEDED_TASKS.map((t): EvalTask => ({ id: t.id, category: "ask-needed", question: t.question, context: t.context, expect: "none", acceptKinds: ["ask"], askTopics: t.topics })),
    ...ASK_NOT_TASKS.map((h) => ({ ...fromHandwritten(h, h.kind as HandwrittenCategory), category: "ask-not" as Category })),
  ];
}

export function loadTasks(path = TASKS_PATH): EvalTask[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as EvalTask);
}
