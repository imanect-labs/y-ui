/** 名前を付けた課題の組（eval/tasks/sets.json）。後から課題を足しても、組の中身は変わらない。 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { armApplies, DIALOG_CATEGORIES } from "./prompts.js";
import type { EvalTask } from "./tasks/types.js";

export const SETS_PATH = join(dirname(fileURLToPath(import.meta.url)), "../tasks/sets.json");

export function loadSets(): Record<string, string[]> {
  return JSON.parse(readFileSync(SETS_PATH, "utf8")) as Record<string, string[]>;
}

/** 種類ごとに選ぶ件数（方式 I で測る 37 種類で合わせて 100 件）。 */
export function coreQuota(category: string): number {
  if (category.startsWith("tool-") || category.startsWith("followup-")) return 4;
  if (category === "ask-needed" || category === "ask-not") return 5;
  if (["radar", "treemap", "callout", "map", "flow", "stack", "calc", "app"].includes(category)) return 3;
  return 2;
}

/** 種類ごとに、並びの中から等間隔で選ぶ。 */
export function selectCore(tasks: EvalTask[]): string[] {
  const byCat = new Map<string, EvalTask[]>();
  for (const t of tasks) if (armApplies("I", t)) byCat.set(t.category, [...(byCat.get(t.category) ?? []), t]);
  return [...byCat].flatMap(([cat, ts]) => {
    const k = Math.min(coreQuota(cat), ts.length);
    return Array.from({ length: k }, (_, i) => ts[Math.floor(((i + 0.5) * ts.length) / k)]!.id);
  });
}

/** 会話の途中の課題と、少ない種類の追加分を足す前の 281 件。過去の結果と比べるときに使う。 */
export function selectBase281(tasks: EvalTask[]): string[] {
  const added = /^(radar|treemap|callout|map)-00[3-6]$/;
  return tasks.filter((t) => !DIALOG_CATEGORIES.includes(t.category) && !added.test(t.id)).map((t) => t.id);
}
