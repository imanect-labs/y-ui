/** 結果どうしを比べてよいか（同じ課題・同じ採点・同じ説明の版か）を確かめるための識別。 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KINDS } from "@imanect/yui";
import { kindGuide } from "@imanect/yui/guide";
import { TURN_LIMITS, UI_REFERENCE_TOOL } from "./arms.js";
import { systemPrompt, type ArmId, type ShikiTool } from "./prompts.js";
import type { EvalTask } from "./tasks/types.js";

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface Fingerprint {
  /** 課題の中身。 */
  tasks: string;
  /** 採点のソース。 */
  scorer: string;
  /** モデルに渡す説明（system・種類ごとの書き方・道具の定義・履歴の規則）。 */
  guide: string;
  /** 道具の動き（csv_query の実行と、往復の上限）。2026-12-31 より前の記録には無い。 */
  tools?: string;
}

const SRC = dirname(fileURLToPath(import.meta.url));
const TOOL_FILES = ["csv-query.ts"];
const SCORER_FILES = ["score.ts", "score-v07.ts", "score-v09.ts", "score-v10.ts", "score-dialog.ts", "similarity.ts", "failure.ts", "extract/yui.ts"];

export function fingerprint(tasks: EvalTask[], arms: ArmId[], shiki: ShikiTool | null): Fingerprint {
  const prompts = tasks[0] ? arms.map((a) => systemPrompt(a, tasks[0]!, shiki)) : [];
  return {
    tasks: sha256(JSON.stringify(tasks)),
    scorer: sha256(SCORER_FILES.map((f) => readFileSync(join(SRC, f), "utf8")).join("\n")),
    guide: sha256(JSON.stringify([prompts, KINDS.map((k) => kindGuide(k)), UI_REFERENCE_TOOL, shiki?.history ?? null, shiki?.csvQueryDescription ?? null])),
    tools: sha256(JSON.stringify([TOOL_FILES.map((f) => readFileSync(join(SRC, f), "utf8")), TURN_LIMITS])),
  };
}
