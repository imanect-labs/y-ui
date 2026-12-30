/** 方式ごとのプロンプトの組み立て。 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KINDS, type Kind } from "@imanect/yui";
import { GUIDE_RULES, guideIndex } from "@imanect/yui/guide";
import type { ChatMessage, ToolDef } from "./client.js";
import { loadHistoryRule, type HistoryRule } from "./history.js";
import { readRustString } from "./rust.js";
import { rng } from "./tasks/generate.js";
import type { EvalTask } from "./tasks/types.js";

const PROMPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../prompts");
const read = (name: string) => readFileSync(join(PROMPTS_DIR, name), "utf8").trim();

export const ARMS = ["A", "A2", "B", "C", "D", "E", "F", "G", "H", "I"] as const;
export type ArmId = (typeof ARMS)[number];

export const ARM_LABELS: Record<ArmId, string> = {
  A: "現行 emit_ui（ツール＋JSON）",
  A2: "emit_ui をツール指定で強制",
  B: "Yui 本文中（簡易版の説明）",
  C: "Yui 本文中（完全版の説明）",
  D: "短い JSON を本文中のフェンスに",
  E: "Mermaid（flow / stack のみ）",
  F: "Yui 本文中（Shiki の yui_guide.md）",
  G: "Yui 本文中（説明は必要なときにツールで読む）",
  H: "Yui 本文中（必要なときに読む＋種類の早見）",
  I: "Yui 本文中（Shiki の決まり＋@imanect/yui/guide の早見、種類ごとの書き方はツールで読む）",
};

/**
 * 方式 I で早見に載せる種類。Shiki と同じく ask・plan は載せない（実行前フェーズの門が、
 * 書き方を添えて書くよう指示したときだけ使う）。
 */
export const ARM_I_KINDS: readonly Kind[] = KINDS.filter((k) => k !== "ask" && k !== "plan");

/**
 * 方式 I の system に足す Yui の説明。Shiki の `with_yui_guide`（crates/chat/src/worker/yui.rs）と
 * 同じ順に組む: Shiki の決まり（yui_guide.md）→ 共通の決まり → 種類の早見。
 */
export function armIGuide(hostGuide: string): string {
  return `${hostGuide}\n\n${GUIDE_RULES}\n\n種類の早見:\n${guideIndex({ kinds: ARM_I_KINDS })}`;
}

/** その方式で評価する課題か。 */
export const V07_CATEGORIES: string[] = ["scatter", "timeline", "steps", "tree", "cards", "progress", "funnel", "quadrant", "gantt", "calc", "compare", "proscons", "swot", "checklist", "app", "ask", "plan", "radar", "treemap", "callout", "map"];

/** 会話の途中（道具の結果・2 回目以降の発話）と、質問すべきかの課題。今の Shiki と同じ形の方式 I だけで測る。 */
export const DIALOG_CATEGORIES: string[] = ["tool-10", "tool-50", "tool-200", "followup-redo", "followup-convert", "followup-query", "ask-needed", "ask-not"];

export function armApplies(arm: ArmId, task: EvalTask): boolean {
  if (DIALOG_CATEGORIES.includes(task.category)) return arm === "I";
  if (arm === "A2") return task.expect === "figure";
  if (arm === "E") return task.category === "flow" || task.category === "stack";
  // D（JSON）は比較用の方式で、v0.7 で足した種類の書き方を持たない
  if (arm === "D") return !V07_CATEGORIES.includes(task.category);
  // I は ask・plan を早見に載せない（Shiki では門が書き方ごと指示する）
  if (arm === "I") return task.category !== "ask" && task.category !== "plan";
  return true;
}

// ------------------------------------------------------------ Shiki の emit_ui

export interface ShikiTool {
  /** Shiki の emit_ui（方式 A・A2）。Shiki から emit_ui を消した後の版では無い。 */
  tool?: ToolDef;
  /** 読み込んだ Shiki のコミット。 */
  commit: string;
  /** Shiki がチャットの system に足す Yui の説明（`crates/chat/src/worker/yui_guide.md`）。方式 F で使う。 */
  yuiGuide?: string;
  /** 次の発話以降の履歴に、道具の呼び出しと結果をどう残すか（Shiki の履歴の組み立て）。 */
  history?: HistoryRule;
  /** csv.query の説明文（道具の結果から図を書く課題で、道具の定義として渡す）。 */
  csvQueryDescription?: string;
}

export function loadShikiTool(shikiRoot: string): ShikiTool {
  let commit = "unknown";
  try {
    commit = execFileSync("git", ["-C", shikiRoot, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    // git が無い環境でも評価は続ける
  }
  const guidePath = join(shikiRoot, "crates/chat/src/worker/yui_guide.md");
  const yuiGuide = existsSync(guidePath) ? readFileSync(guidePath, "utf8").trim() : undefined;
  // emit_ui は Shiki から消えた（#604）。残っている古い版を測るときだけ読む。
  const path = join(shikiRoot, "crates/gui/src/emit_tool.rs");
  let tool: ToolDef | undefined;
  if (existsSync(path)) {
    const src = readFileSync(path, "utf8");
    const desc = readRustString(src, src.indexOf("fn description"));
    const schemaAt = src.indexOf("fn input_schema");
    const specDesc = readRustString(src, src.indexOf('"description"', schemaAt) + '"description"'.length);
    tool = {
      type: "function",
      function: {
        name: "emit_ui",
        description: desc,
        parameters: { type: "object", properties: { spec: { type: "object", description: specDesc } }, required: ["spec"] },
      },
    };
  }
  const history = loadHistoryRule(shikiRoot);
  const csvPath = join(shikiRoot, "crates/chat/src/csv_tool.rs");
  let csvQueryDescription: string | undefined;
  if (existsSync(csvPath)) {
    const src = readFileSync(csvPath, "utf8");
    const at = src.indexOf("const QUERY_DESCRIPTION");
    if (at >= 0) csvQueryDescription = readRustString(src, at);
  }
  return { commit, ...(yuiGuide ? { yuiGuide } : {}), ...(tool ? { tool } : {}), ...(history ? { history } : {}), ...(csvQueryDescription ? { csvQueryDescription } : {}) };
}

// ------------------------------------------------------------ 文脈の水増し（長い文脈の下での劣化を見る）

export interface Padding {
  dir: string;
  /** 追加する文字数の目安。日本語はおよそ 1 文字 ≒ 1 トークン。 */
  chars: number;
}

let padCorpus: string[] | null = null;

function loadCorpus(dir: string): string[] {
  if (padCorpus) return padCorpus;
  const files: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith(".md")) files.push(p);
    }
  };
  walk(dir);
  // 段落単位に切る（数字を多く含む段落は、捏造の判定を乱すので避ける）。
  padCorpus = files
    .flatMap((f) => readFileSync(f, "utf8").split(/\n{2,}/))
    .map((p) => p.trim())
    .filter((p) => p.length >= 80 && p.length <= 1500 && (p.match(/[0-9０-９]/g)?.length ?? 0) < 8);
  return padCorpus;
}

function paddingDocs(task: EvalTask, pad: Padding): string[] {
  const corpus = loadCorpus(pad.dir);
  if (corpus.length === 0) return [];
  const r = rng([...task.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7));
  const docs: string[] = [];
  let total = 0;
  while (total < pad.chars) {
    const p = corpus[Math.floor(r() * corpus.length)]!;
    docs.push(p);
    total += p.length;
  }
  return docs;
}

// ------------------------------------------------------------ メッセージ

export function userMessage(task: EvalTask, pad?: Padding): string {
  // 会話の途中の課題は、資料を添えず発話だけを送る（材料は道具の結果と前の回答にある）
  if (task.history || task.toolSteps) return task.question;
  const docs = [task.context, ...(pad ? paddingDocs(task, pad) : [])];
  const refs = docs.map((d, i) => `[${i + 1}]\n${d}`).join("\n\n");
  return `# 参考資料\n\n${refs}\n\n# 質問\n${task.question}`;
}

export function systemPrompt(arm: ArmId, task: EvalTask, shiki?: ShikiTool | null): string {
  const base = read("base.md");
  switch (arm) {
    case "A":
    case "A2":
      return base;
    case "B":
      return `${base}\n\n${read("miniui-lite.md")}`;
    case "C":
      return `${base}\n\n${read("miniui-full.md")}`;
    case "D":
      return `${base}\n\n${read("jsonui.md")}`;
    case "E":
      return `${base}\n\n${read("mermaid.md")}`;
    case "F":
      // Shiki が実際に使う説明をそのまま読む（説明を直した効果を、出荷する文面で測る）。
      if (!shiki?.yuiGuide) throw new Error("方式 F には Shiki のソース（--shiki-root）の yui_guide.md が必要です");
      return `${base}\n\n${shiki.yuiGuide}`;
    case "G":
      return `${base}\n\n${read("yui-ondemand.md")}`;
    case "H":
      return `${base}\n\n${read("yui-ondemand-kinds.md")}`;
    case "I":
      // Shiki の決まりは Shiki のソースから読み、早見はこのリポジトリの @imanect/yui/guide から作る。
      if (!shiki?.yuiGuide) throw new Error("方式 I には Shiki のソース（--shiki-root）の yui_guide.md が必要です");
      return `${base}\n\n${armIGuide(shiki.yuiGuide)}`;
  }
  void task;
}

export function buildMessages(arm: ArmId, task: EvalTask, pad?: Padding, shiki?: ShikiTool | null): ChatMessage[] {
  return [
    { role: "system", content: systemPrompt(arm, task, shiki) },
    { role: "user", content: userMessage(task, pad) },
  ];
}
