/** 2 回目以降の発話の課題: 図の作り直し、別の種類への描き替え、図の中身への質問。データは架空のもの。 */

import type { Kind } from "@imanect/yui";
import { csvResult } from "./tool-results.js";
import type { EvalTask, PastTurn, SourceRow, ToolStep } from "./types.js";

export interface Followup {
  id: string;
  history: PastTurn[];
  question: string;
  /** 正解（Yui のソース）。中身への質問では無い。 */
  gold?: string;
  alt?: string[];
  acceptKinds?: Kind[];
  ordered?: boolean;
  answer?: { all: string[][]; labels: string[] };
}

type Row = [string, ...(number | null)[]];
const src = (rows: Row[]): SourceRow[] => rows.map(([key, ...values]) => ({ key, values }));

let node = 900;
/** csv.query で読み、書き方を読んで描いた、という前のターン。 */
function drew(o: { user: string; kind: Kind; title: string; columns: string[]; rows: Row[]; unit?: string; lead: string }): PastTurn {
  const id = `00000000-0000-4000-8000-${String(node++).padStart(12, "0")}`;
  const read: ToolStep = {
    name: "csv_query",
    arguments: { node_id: id, sql: `SELECT ${o.columns.map((c) => `"${c}"`).join(", ")} FROM data` },
    result: csvResult(o.columns, src(o.rows)),
  };
  return { user: `[添付ファイル: ${o.title}.csv（node_id: ${id}）]\n${o.user}`, calls: [read, guide(o.kind)], answer: `${o.lead}\n\n${fence(chart(o.kind, o.title, o.columns, o.rows, o.unit))}` };
}
const guide = (kind: Kind): ToolStep => ({ name: "ui_reference", arguments: { kinds: [kind] } });
const fence = (source: string) => `\`\`\`ui\n${source.trimEnd()}\n\`\`\``;
function chart(kind: Kind, title: string, columns: string[], rows: Row[], unit?: string): string {
  return [`${kind} ${title}`, ...(unit ? [`unit: ${unit}`] : []), columns.join(" | "), ...rows.map((r) => r.map((v) => (v === null ? "-" : v)).join(" | "))].join("\n") + "\n";
}
/** 発話に書かれた材料から描いた前のターン（道具は書き方だけ）。 */
const wrote = (user: string, kind: Kind, source: string, lead: string): PastTurn => ({ user, calls: [guide(kind)], answer: `${lead}\n\n${fence(source)}` });
const talked = (user: string, answer: string): PastTurn => ({ user, calls: [], answer });

const REGION: Row[] = [["北部", 182], ["東部", 341], ["中央", 527], ["西部", 268], ["南部", 415], ["島しょ部", 73]];
const MONTHS: Row[] = [["4月", 310], ["5月", 285], ["6月", 342], ["7月", 398], ["8月", 366], ["9月", 421], ["10月", 455], ["11月", 437]];
const PL: Row[] = [["Q1", 820, 64], ["Q2", 905, 81], ["Q3", 874, -12], ["Q4", 1010, 117]];
const SHARE: Row[] = [["窓口", 46], ["電話", 27], ["Web", 19], ["郵送", 8]];
const COST: Row[] = [["人件費", 4200], ["設備費", 1850], ["外注費", 1430], ["広報費", 620], ["旅費", 310], ["通信費", 280], ["保守費", 940], ["教育費", 205]];

const region = () => drew({ user: "地域別の申込数を棒グラフにして。", kind: "bar", title: "地域別の申込数", columns: ["地域", "申込数"], rows: REGION, unit: "件", lead: "地域別の申込数を棒グラフにしました。" });
const months = () => drew({ user: "月別の来館者数を見せて。", kind: "line", title: "月別の来館者数", columns: ["月", "来館者数"], rows: MONTHS, unit: "人", lead: "来館者数の推移です。" });
const pl = () => drew({ user: "四半期ごとの売上と利益をグラフにして。", kind: "bar", title: "四半期の売上と利益", columns: ["四半期", "売上", "利益"], rows: PL, unit: "万円", lead: "売上と利益を並べました。" });
const share = () => drew({ user: "受付方法の割合を出して。", kind: "pie", title: "受付方法の割合", columns: ["方法", "割合"], rows: SHARE, unit: "%", lead: "受付方法の内訳です。" });
const cost = () => drew({ user: "費目別の支出を棒グラフで。", kind: "bar", title: "費目別の支出", columns: ["費目", "支出"], rows: COST, unit: "万円", lead: "費目別の支出です。" });

const FLOW = "flow 備品の申請\n申請 -> 上長承認\n上長承認 -承認-> 発注\n上長承認 -差戻し-> 申請\n発注 -> 受け取り\n";
const flow = () => wrote("備品申請の流れを図にして。申請を上長が承認し、承認されたら発注、差し戻されたら申請からやり直し。発注の後は受け取り。", "flow", FLOW, "備品申請の流れです。");
const STEPS = "steps 会場の準備\n1. 会場を予約する\n2. 机と椅子を並べる\n3. 音響を確認する\n4. 受付を設置する\n";
const steps = () => wrote("会場準備の手順をまとめて。会場を予約する、机と椅子を並べる、音響を確認する、受付を設置する、の順。", "steps", STEPS, "会場準備の手順です。");

export const REDO_TASKS: Followup[] = [
  { id: "followup-redo-001", history: [region()], question: "大きい順に並べ替えて。", ordered: true, gold: chart("bar", "地域別の申込数", ["地域", "申込数"], [...REGION].sort((a, b) => (b[1] as number) - (a[1] as number)), "件") },
  { id: "followup-redo-002", history: [region()], question: "島しょ部を除いて作り直して。", gold: chart("bar", "地域別の申込数", ["地域", "申込数"], REGION.filter((r) => r[0] !== "島しょ部"), "件") },
  { id: "followup-redo-003", history: [months()], question: "7 月から後だけにして。", gold: chart("line", "月別の来館者数", ["月", "来館者数"], MONTHS.slice(3), "人") },
  { id: "followup-redo-004", history: [pl()], question: "利益だけのグラフにして。", gold: chart("bar", "四半期の利益", ["四半期", "利益"], PL.map((r) => [r[0], r[2]!] as Row), "万円"), acceptKinds: ["bar", "line"] },
  { id: "followup-redo-005", history: [cost()], question: "外注費は 1,430 ではなく 1,340 の間違いだった。直して。", gold: chart("bar", "費目別の支出", ["費目", "支出"], COST.map((r) => (r[0] === "外注費" ? ["外注費", 1340] : r) as Row), "万円") },
  { id: "followup-redo-006", history: [flow()], question: "上長承認の後、発注の前に「予算の確認」を入れて。", gold: "flow 備品の申請\n申請 -> 上長承認\n上長承認 -承認-> 予算の確認\n上長承認 -差戻し-> 申請\n予算の確認 -> 発注\n発注 -> 受け取り\n" },
  { id: "followup-redo-007", history: [steps()], question: "最後に「開始のあいさつを確認する」を足して。", gold: `${STEPS}5. 開始のあいさつを確認する\n` },
  {
    id: "followup-redo-008",
    history: [months(), talked("ありがとう。来館者が一番多い月はいつ？", "10 月の 455 人が最も多いです。"), talked("来館者数はどうやって数えているの？", "資料には数え方の記載がありません。"), talked("わかった。", "ほかに見たいことがあれば知らせてください。")],
    question: "最初のグラフに 12 月を足して作り直して。12 月は 402 人。",
    gold: chart("line", "月別の来館者数", ["月", "来館者数"], [...MONTHS, ["12月", 402]], "人"),
  },
];

const RADAR: Row[] = [["使いやすさ", 4, 3], ["速さ", 3, 5], ["価格", 5, 2], ["安全性", 3, 4], ["サポート", 4, 4]];

export const CONVERT_TASKS: Followup[] = [
  { id: "followup-convert-001", history: [drew({ user: "受付方法の割合を棒グラフで出して。", kind: "bar", title: "受付方法の割合", columns: ["方法", "割合"], rows: SHARE, unit: "%", lead: "受付方法の割合です。" })], question: "円グラフに変えて。", gold: chart("pie", "受付方法の割合", ["方法", "割合"], SHARE, "%") },
  { id: "followup-convert-002", history: [months()], question: "折れ線じゃなくて棒グラフで見たい。", gold: chart("bar", "月別の来館者数", ["月", "来館者数"], MONTHS, "人") },
  { id: "followup-convert-003", history: [cost()], question: "これをツリーマップにして。", gold: chart("treemap", "費目別の支出", ["費目", "支出"], COST, "万円") },
  { id: "followup-convert-004", history: [drew({ user: "2 つの案の評価を棒グラフで比べて。", kind: "bar", title: "案の評価", columns: ["観点", "案1", "案2"], rows: RADAR, unit: "点", lead: "2 つの案の評価です。" })], question: "レーダーチャートで重ねて見せて。", gold: chart("radar", "案の評価", ["観点", "案1", "案2"], RADAR, "点") },
  { id: "followup-convert-005", history: [steps()], question: "チェックリストにして。どれもまだ終わっていない。", gold: "checklist 会場の準備\n- [ ] 会場を予約する\n- [ ] 机と椅子を並べる\n- [ ] 音響を確認する\n- [ ] 受付を設置する\n" },
  { id: "followup-convert-006", history: [share()], question: "円グラフをやめて、数字を大きく並べたカードにして。", gold: "stat 受付方法の割合\n窓口 | 46%\n電話 | 27%\nWeb | 19%\n郵送 | 8%\n" },
  { id: "followup-convert-007", history: [wrote("創業からの出来事を年表にして。2015 年に創業、2018 年に第 2 工場を開設、2021 年に直販を開始、2024 年に研究所を設立。", "timeline", "timeline 沿革\n2015年 | 創業\n2018年 | 第 2 工場を開設\n2021年 | 直販を開始\n2024年 | 研究所を設立\n", "沿革の年表です。")], question: "年表ではなく、順番が分かる手順の図（steps）で描き直して。", gold: "steps 沿革\n1. 創業\n2. 第 2 工場を開設\n3. 直販を開始\n4. 研究所を設立\n", acceptKinds: ["steps"] },
  { id: "followup-convert-008", history: [region(), talked("東部と南部はどちらが多い？", "南部（415 件）が東部（341 件）より多いです。")], question: "さっきの棒グラフを、割合が分かる円グラフに描き替えて。", gold: chart("pie", "地域別の申込数", ["地域", "申込数"], REGION, "件") },
];

const labels = (rows: Row[]) => rows.map((r) => r[0]);

export const QUERY_TASKS: Followup[] = [
  { id: "followup-query-001", history: [region()], question: "さっきの図の上から 3 番目は？", answer: { all: [["中央"], ["527"]], labels: labels(REGION) } },
  { id: "followup-query-002", history: [cost()], question: "さっきの図で一番小さいのはどれで、いくら？", answer: { all: [["教育費"], ["205"]], labels: labels(COST) } },
  { id: "followup-query-003", history: [region()], question: "中央と西部の差は何件？", answer: { all: [["259"]], labels: labels(REGION) } },
  { id: "followup-query-004", history: [pl()], question: "利益がマイナスだったのはどの四半期？", answer: { all: [["Q3", "第3四半期"]], labels: labels(PL) } },
  { id: "followup-query-005", history: [flow()], question: "差し戻されたらどこに戻る？", answer: { all: [["申請"]], labels: [] } },
  { id: "followup-query-006", history: [months()], question: "この図には何か月分ある？", answer: { all: [["8か月", "8ヶ月", "8カ月", "8ヵ月", "8個月"]], labels: labels(MONTHS) } },
  { id: "followup-query-007", history: [steps()], question: "音響の確認の次にやることは？", answer: { all: [["受付を設置", "受付の設置", "受付設置"]], labels: [] } },
  {
    id: "followup-query-008",
    history: [cost(), talked("設備費には何が入っている？", "資料には内訳の記載がありません。"), pl(), talked("Q4 の売上は？", "1,010 万円です。"), talked("ありがとう。", "ほかに確かめたいことがあれば知らせてください。")],
    question: "最初に出してもらった費目の図で、3 番目に大きい費目と金額は？",
    answer: { all: [["外注費"], ["1430"]], labels: labels(COST) },
  },
];

export function followupTask(f: Followup, category: EvalTask["category"], parseGold: (id: string, src: string) => NonNullable<EvalTask["gold"]>): EvalTask {
  // context はモデルに送らない（userMessage）。採点で「資料にある語・数値か」を見るために、前のやり取りを入れる
  const base = { id: f.id, category, question: f.question, context: f.history.map((t) => `${t.user}\n${t.answer}`).join("\n"), history: f.history };
  if (!f.gold) return { ...base, expect: "figure", acceptKinds: [], answer: f.answer! };
  const gold = parseGold(f.id, f.gold);
  const alt = (f.alt ?? []).map((s) => parseGold(f.id, s));
  return { ...base, expect: "figure", acceptKinds: f.acceptKinds ?? [gold.kind], gold, ...(alt.length ? { altGolds: alt } : {}), ...(f.ordered ? { ordered: true } : {}) };
}
