/** 複数のモデルの結果を、同じ条件でそろっていることを確かめてから 1 つの表にまとめる。 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readLedger, type LedgerEntry } from "./budget.js";
import { FAILURES, type FailureKind } from "./failure.js";
import type { Fingerprint } from "./fingerprint.js";
import { wilson } from "./report.js";
import { readResults, type ResultRecord } from "./run.js";

export interface RunDir {
  dir: string;
  recs: ResultRecord[];
  ledger: LedgerEntry[];
  fingerprint?: Fingerprint;
  shikiCommit?: string;
}

export function loadRun(dir: string): RunDir {
  const cfgPath = join(dir, "config.json");
  const cfg = existsSync(cfgPath) ? (JSON.parse(readFileSync(cfgPath, "utf8")) as { fingerprint?: Fingerprint; shiki?: { commit?: string } }) : {};
  return { dir, recs: readResults(dir), ledger: readLedger(join(dir, "ledger.jsonl")), ...(cfg.fingerprint ? { fingerprint: cfg.fingerprint } : {}), ...(cfg.shiki?.commit ? { shikiCommit: cfg.shiki.commit } : {}) };
}

/** 比べてはいけない理由（空なら、全モデルが同じ課題・同じ採点・同じ説明の版でそろっている）。 */
export function mismatches(runs: RunDir[]): string[] {
  const out: string[] = [];
  for (const k of ["tasks", "scorer", "guide", "tools"] as const) {
    if (new Set(runs.map((r) => r.fingerprint?.[k] ?? (k === "tools" && r.fingerprint ? "記録なし" : `無し:${r.dir}`))).size > 1) out.push(`${{ tasks: "課題", scorer: "採点", guide: "説明", tools: "道具" }[k]}の版が違う実行が混ざっています`);
  }
  const by = groupBy(runs.flatMap((r) => r.recs), (r) => r.model);
  const jobs = (rs: ResultRecord[]) => new Set(rs.filter((r) => r.ok).map((r) => `${r.taskId}|${r.arm}|${r.effort}|${r.seed}`));
  const all = new Set([...by.values()].flatMap((rs) => [...jobs(rs)]));
  for (const [model, rs] of by) {
    const missing = all.size - jobs(rs).size;
    if (missing > 0) out.push(`${model}: ほかのモデルにある生成のうち ${missing} 件が無い（途中で止めた・API の失敗）`);
  }
  return out;
}

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const g = m.get(k);
    if (g) g.push(x);
    else m.set(k, [x]);
  }
  return m;
}

const pct = (k: number, n: number) => (n === 0 ? "–" : `${((k / n) * 100).toFixed(1)}%`);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const avg = (xs: number[], d = 0) => (xs.length === 0 ? "–" : (sum(xs) / xs.length).toFixed(d));
const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
const head = (cells: string[]) => [row(cells), `|---|${cells.slice(1).map(() => "---:").join("|")}|`];
const num = (r: ResultRecord, k: string) => Number(r.score?.detail[k] ?? 0);

export function renderBaseline(runs: RunDir[]): string {
  const by = groupBy(runs.flatMap((r) => r.recs), (r) => r.model);
  const models = [...by.keys()];
  const ok = new Map(models.map((m) => [m, by.get(m)!.filter((r) => r.ok && r.score && r.outcome)]));
  const each = (label: string, f: (rs: ResultRecord[], model: string) => string | number) => row([label, ...models.map((m) => f(ok.get(m)!, m))]);
  const out: string[] = [];

  const bad = mismatches(runs);
  out.push("## 条件", "");
  out.push(bad.length ? `**そろっていません:**\n${bad.map((b) => `- ${b}`).join("\n")}` : "全モデルが、同じ課題・同じ採点・同じ説明の版でそろっています。", "");
  const fp = runs[0]?.fingerprint;
  if (fp) out.push(`課題 \`${fp.tasks.slice(0, 12)}\`、採点 \`${fp.scorer.slice(0, 12)}\`、説明 \`${fp.guide.slice(0, 12)}\`${fp.tools ? `、道具 \`${fp.tools.slice(0, 12)}\`` : ""}、Shiki \`${runs[0]!.shikiCommit ?? "不明"}\``, "");

  out.push("## 合格率", "", ...head(["", ...models]));
  out.push(each("生成", (rs) => rs.length));
  out.push(row(["API の失敗", ...models.map((m) => by.get(m)!.filter((r) => !r.ok).length)]));
  out.push(each("合格", (rs) => rs.filter((r) => r.score!.pass).length));
  out.push(each("**合格率**", (rs) => `**${pct(rs.filter((r) => r.score!.pass).length, rs.length)}**`));
  out.push(each("95% 信頼区間", (rs) => wilson(rs.filter((r) => r.score!.pass).length, rs.length).map((x) => `${(x * 100).toFixed(1)}`).join("–")));
  out.push(each("変える前の採点での合格率", (rs) => pct(rs.filter((r) => (r.scoreBefore ?? r.score!).pass).length, rs.length)), "");

  out.push("## 不合格の理由", "", "主な理由 1 つで分けた件数。かっこの中は、ほかの理由と重なったものも含めた件数。", "", ...head(["", ...models]));
  for (const k of Object.keys(FAILURES) as FailureKind[]) {
    if (!models.some((m) => ok.get(m)!.some((r) => r.failure?.all.includes(k)))) continue;
    out.push(each(FAILURES[k], (rs) => `${rs.filter((r) => r.failure?.primary === k).length}（${rs.filter((r) => r.failure?.all.includes(k)).length}）`));
  }
  out.push("");

  for (const cat of ["tool-10", "tool-50", "tool-200"]) {
    if (!models.some((m) => ok.get(m)!.some((r) => r.category === cat))) continue;
    const pick = (rs: ResultRecord[]) => rs.filter((r) => r.category === cat);
    const total = (k: string) => (rs: ResultRecord[]) => `${pick(rs).filter((r) => num(r, k) > 0).length}（${sum(pick(rs).map((r) => num(r, k)))}）`;
    out.push(`## 道具の結果 ${cat.slice(5)} 行から書いた図`, "", "誤りのあった生成の数。かっこの中は、値・行の合計。", "", ...head(["", ...models]));
    out.push(each("合格", (rs) => `${pick(rs).filter((r) => r.score!.pass).length} / ${pick(rs).length}`));
    out.push(each("写し間違いの値", total("miscopied")), each("作り話の値", total("fabricated")), each("抜けた行", total("missingRows")), each("余分な行", total("extraRows")));
    out.push(each("文章の件数が違う", (rs) => pick(rs).filter((r) => r.score!.detail.statedCount === "wrong").length));
    out.push(each("文章に件数を書いていない", (rs) => pick(rs).filter((r) => r.score!.detail.statedCount === "missing").length), "");
  }

  out.push("## 書き方の読み込みと、履歴に入る量", "", ...head(["", ...models]));
  const wrote = (rs: ResultRecord[]) => rs.filter((r) => (r.outcome!.guide?.written.length ?? 0) > 0);
  const unread = (rs: ResultRecord[]) => wrote(rs).filter((r) => r.outcome!.guide!.unread.length > 0);
  const readIt = (rs: ResultRecord[]) => wrote(rs).filter((r) => r.outcome!.guide!.unread.length === 0);
  out.push(each("図を書いた生成", (rs) => wrote(rs).length));
  out.push(each("書き方を読まずに書いた", (rs) => `${unread(rs).length}（${pct(unread(rs).length, wrote(rs).length)}）`));
  out.push(each("読んで書いたときの合格率", (rs) => pct(readIt(rs).filter((r) => r.score!.pass).length, readIt(rs).length)));
  out.push(each("読まずに書いたときの合格率", (rs) => pct(unread(rs).filter((r) => r.score!.pass).length, unread(rs).length)));
  out.push(each("往復の数（平均）", (rs) => avg(rs.map((r) => r.outcome!.turns), 2)));
  const hist = (f: (h: NonNullable<NonNullable<ResultRecord["outcome"]>["history"]>) => number) => (rs: ResultRecord[]) => avg(rs.flatMap((r) => (r.outcome!.history ? [f(r.outcome!.history)] : [])));
  out.push(each("次の発話の履歴に入る量（文字、平均）", hist((h) => h.body + h.latestLog)));
  out.push(each("　うち本文（以後ずっと残る）", hist((h) => h.body)));
  out.push(each("　うち直前の作業記録", hist((h) => h.latestLog)));
  out.push(each("その次からの作業記録", hist((h) => h.olderLog)), "");

  out.push("## トークンと金額", "", "金額と合計は台帳（やり直した呼び出しも含む）から。", "", ...head(["", ...models]));
  const u = (k: "promptTokens" | "cachedTokens" | "completionTokens" | "reasoningTokens") => (rs: ResultRecord[]) => avg(rs.map((r) => r.outcome!.usage[k] ?? 0));
  out.push(each("入力（1 生成の平均）", u("promptTokens")), each("　うちキャッシュから", u("cachedTokens")), each("出力（1 生成の平均）", u("completionTokens")), each("　うち思考", u("reasoningTokens")));
  const led = (m: string) => runs.flatMap((r) => r.ledger).filter((e) => e.model === m);
  out.push(row(["入力の合計", ...models.map((m) => sum(led(m).map((e) => e.promptTokens)).toLocaleString("en-US"))]));
  out.push(row(["出力の合計", ...models.map((m) => sum(led(m).map((e) => e.completionTokens)).toLocaleString("en-US"))]));
  out.push(row(["**金額（USD）**", ...models.map((m) => `**$${sum(led(m).map((e) => e.usd)).toFixed(3)}**`)]));
  out.push(row(["　うち使用量が不明で最大額で数えた分", ...models.map((m) => `$${sum(led(m).filter((e) => e.source === "assumed").map((e) => e.usd)).toFixed(3)}`)]));
  out.push(row(["応答した提供元", ...models.map((m) => [...new Set(ok.get(m)!.flatMap((r) => r.outcome!.providers ?? []))].join("・") || "–")]), "");
  out.push(`合計 $${sum(runs.flatMap((r) => r.ledger).map((e) => e.usd)).toFixed(3)}`, "");

  out.push("## 種類ごとの合格", "", ...head(["", ...models]));
  for (const c of new Set(runs.flatMap((r) => r.recs.map((x) => x.category)))) {
    out.push(each(c, (rs) => { const g = rs.filter((r) => r.category === c); return `${g.filter((r) => r.score!.pass).length} / ${g.length}`; }));
  }
  return `${out.join("\n")}\n`;
}
