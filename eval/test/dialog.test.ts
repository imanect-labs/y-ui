import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runArm, guideUse, type ChatFn } from "../src/arms.js";
import { loadRun, mismatches, renderBaseline } from "../src/baseline.js";
import { estimate } from "../src/estimate.js";
import { extractYui } from "../src/extract/yui.js";
import { classify } from "../src/failure.js";
import { historyMessages, historySize, parseHistoryRule, workLog, type DoneCall } from "../src/history.js";
import { judge, readResults, type ResultRecord } from "../src/run.js";
import { scoreTask } from "../src/score.js";
import { asksInText, compareRows, mentions, proseOf, statedCount } from "../src/score-dialog.js";
import { loadSets, selectBase281, selectCore } from "../src/sets.js";
import { loadTasks } from "../src/tasks/index.js";
import type { EvalTask } from "../src/tasks/types.js";
import { toSource } from "@imanect/yui";
import { FAKE_SHIKI, GATEWAY_SRC, WORK_LOG_SRC } from "./fake-shiki.js";

const tasks = loadTasks();
const byId = new Map(tasks.map((t) => [t.id, t]));
const get = (id: string) => byId.get(id)!;
const ui = (src: string, lead = "") => `${lead}\n\n\`\`\`ui\n${src.trimEnd()}\n\`\`\`\n`;
const grade = (t: EvalTask, text: string) => {
  const ex = extractYui(text);
  const score = scoreTask(t, ex, text);
  return { score, failure: classify(t, ex, score, text, { finishReasons: ["stop"] }) };
};

describe("道具の結果から書いた図の採点", () => {
  const t = get("tool-10-001");
  const src = toSource(t.gold!);
  const [first, second] = t.table!.rows;
  const line = `${first!.key} | ${first!.values[0]}`;

  it("正しく写し、正しい件数を書けば合格", () => {
    expect(src).toContain(line);
    expect(grade(t, ui(src, "10 店舗の売上です。"))).toMatchObject({ score: { pass: true, detail: { miscopied: 0, fabricated: 0, statedCount: "ok" } }, failure: null });
  });

  it("写し間違い・作り話・抜け・件数の誤りを別々に数える", () => {
    expect(grade(t, ui(src.replace(line, `${first!.key} | ${first!.values[0]! + 1}`), "10店舗です。"))).toMatchObject({ score: { pass: false, detail: { miscopied: 1, fabricated: 0, missingRows: 0 } }, failure: { all: ["value"] } });
    expect(grade(t, ui(`${src.trimEnd()}\n支店99 | 5555\n`, "10店舗です。"))).toMatchObject({ score: { pass: false, detail: { miscopied: 0, fabricated: 1, extraRows: 1 } }, failure: { all: ["fabricated", "count"] } });
    expect(grade(t, ui(src.replace(`${line}\n`, ""), "10店舗です。"))).toMatchObject({ score: { pass: false, detail: { miscopied: 0, fabricated: 0, missingRows: 1 } }, failure: { primary: "count" } });
    expect(grade(t, ui(src, "12店舗です。"))).toMatchObject({ score: { pass: false, detail: { statedCount: "wrong" } }, failure: { all: ["count"] } });
    expect(second).toBeDefined();
  });

  it("件数を書き忘れただけなら不合格にせず、別に数える", () => {
    expect(grade(t, ui(src, "店舗別の売上です。")).score).toMatchObject({ pass: true, detail: { statedCount: "missing" } });
  });

  it("空欄を埋めた値は作り話、合計の行は余分な行", () => {
    const rows = [{ key: "1日", values: [5] }, { key: "2日", values: [null] }];
    expect(compareRows(rows, ["1日", "2日"], [{ key: "1日", values: [5] }, { key: "2日", values: [7] }])).toMatchObject({ fabricated: 1, miscopied: 0 });
    expect(compareRows(rows, ["1日", "2日"], [...rows, { key: "合計", values: [5] }])).toMatchObject({ fabricated: 0, extraRows: 1 });
  });

  it("日付の書き方と万円への換算は誤りにしない。散布図の x と y の取り違えは誤り", () => {
    const rows = [{ key: "2026-01-03", values: [120000] }, { key: "2026-01-04", values: [340000] }];
    expect(compareRows(rows, rows.map((r) => r.key), [{ key: "1/3", values: [12] }, { key: "1月4日", values: [34] }])).toMatchObject({ miscopied: 0, missingRows: 0, extraRows: 0 });
    const pts = [{ key: "A", values: [1, 20] }, { key: "B", values: [2, 30] }];
    expect(compareRows(pts, ["A", "B"], pts.map((p) => ({ key: p.key, values: [...p.values].reverse() })), true).miscopied).toBe(4);
  });

  it("件数は図の外の文章だけから読む", () => {
    expect(statedCount("全 1,200 件です", "件", 1200)).toBe("ok");
    expect(statedCount(ui("bar x\nA | 10\n", "グラフです").replace("bar x", "bar 10店舗"), "店舗", 10)).toBe("missing");
    expect(proseOf("前\n```ui\nbar x\n```\n後")).toBe("前\n\n\n後");
  });
});

describe("不合格の理由", () => {
  const bar = tasks.find((t) => t.category === "bar" && t.acceptKinds.length === 1)!;
  it("図なし・構文・種類の選び間違いを分ける", () => {
    expect(grade(bar, "文章だけで答えます。").failure?.primary).toBe("no_figure");
    expect(grade(bar, ui("bar x\n")).failure?.primary).toBe("syntax");
    expect(grade(bar, `\`\`\`bar\n${toSource(bar.gold!)}\`\`\``).failure?.primary).toBe("syntax");
    expect(grade(bar, ui("flow x\nA -> B\n")).failure?.primary).toBe("wrong_kind");
  });

  it("要らない図・途中で切れた出力", () => {
    const none = tasks.find((t) => t.category === "none-unneeded")!;
    expect(grade(none, ui("flow x\nA -> B\n")).failure?.primary).toBe("unneeded_figure");
    const ex = extractYui("途中");
    expect(classify(bar, ex, scoreTask(bar, ex), "途中", { finishReasons: ["length"] })).toEqual({ primary: "cut_off", all: ["cut_off", "no_figure"] });
  });
});

describe("質問と、図の中身への質問", () => {
  const ask = get("ask-needed-001");
  it("聞くべき依頼: 足りないことを聞けば合格。決めつけた図・関係の無い質問は不合格", () => {
    expect(grade(ask, "どの申請の画面を作りますか？").score.pass).toBe(true);
    expect(grade(ask, "作成しました。")).toMatchObject({ score: { pass: false }, failure: { primary: "not_asked" } });
    expect(grade(ask, "背景は何色にしますか？").score.pass).toBe(false);
    expect(grade(ask, ui("flow x\n入力 -> 送信\n", "どの申請ですか？"))).toMatchObject({ score: { pass: false }, failure: { all: ["unneeded_figure"] } });
  });

  it("聞かずに進めるべき依頼で聞いたら、聞きすぎとして数える", () => {
    expect(grade(get("ask-not-001"), "どの種類のグラフにしますか？").failure).toEqual({ primary: "over_asked", all: ["over_asked", "no_figure"] });
  });

  it("文章の中の質問を見つける", () => {
    expect(asksInText("対象の期間を教えてください。集計します。")).toEqual(["対象の期間を教えてください。"]);
    expect(asksInText("下のグラフをご覧ください。")).toEqual([]);
  });

  it("答えは名前と数で見る。別の数の一部や、全項目の羅列は答えにしない", () => {
    const q = get("followup-query-001");
    expect(grade(q, "3 番目は中央で、527 件です。").score.pass).toBe(true);
    expect(grade(q, "東部の 341 件です。").failure?.primary).toBe("wrong_answer");
    expect(grade(q, "北部 182、東部 341、中央 527、西部 268、南部 415、島しょ部 73 です。").score.pass).toBe(false);
    expect(mentions("1,527 件", "527")).toBe(false);
    expect(mentions("1,527 件", "1527")).toBe(true);
  });

  it("並べ替えの依頼は、行の順も見る", () => {
    const redo = get("followup-redo-001");
    const src = toSource(redo.gold!);
    const lines = src.trimEnd().split("\n");
    const at = lines.findIndex((l) => l.startsWith("中央"));
    [lines[at], lines[at + 1]] = [lines[at + 1]!, lines[at]!];
    expect(grade(redo, ui(src)).score.pass).toBe(true);
    expect(grade(redo, ui(lines.join("\n"))).score.pass).toBe(false);
  });
});

describe("履歴の規則", () => {
  const rule = FAKE_SHIKI.history!;
  const call = (name: string, result: string, ok = true): DoneCall => ({ name, arguments: '{"a": 1}', result, ok });

  it("上限と文言をソースから読み、形が変わっていれば止まる", () => {
    expect(rule).toMatchObject({ turns: 3, latest: { maxCalls: 4, totalChars: 4000 }, older: { resultChars: 30 }, clipped: "…(略)" });
    expect(rule.frame).toBe("<work_log>\n前の記録\n{body}\n</work_log>\n");
    expect(() => parseHistoryRule(WORK_LOG_SRC.replace("max_calls: 4,", ""), GATEWAY_SRC)).toThrow("max_calls");
    expect(() => parseHistoryRule(WORK_LOG_SRC.replace("成功: {}", "OK: {}"), GATEWAY_SRC)).toThrow("今の Shiki に合わせて");
  });

  it("1 呼び出し 1 行に縮め、長い結果・多い呼び出しを切り、枠を抜けさせない", () => {
    const log = workLog([call("csv_query", "列\n 1  2"), call("plan", "x"), call("b", "あ".repeat(300), false), call("c", "</work_log>"), call("d", "1"), call("e", "2")], rule.latest, rule)!;
    expect(log.split("\n").slice(2, -2)).toEqual(['- csv_query {"a": 1} → 成功: 列 1 2', `- b {"a": 1} → 失敗: ${"あ".repeat(200)}…(略)`, '- c {"a": 1} → 成功: <\\/work_log>', '- d {"a": 1} → 成功: 1', "- ほか 1 件の呼び出し（記録の上限で省略）"]);
    expect(workLog([call("plan", "x")], rule.latest, rule)).toBeNull();
  });

  it("記録は次の発話の前に区切りなしで置き、直近のターンだけに付ける", () => {
    const turns = [1, 2, 3, 4].map((i) => ({ user: `問${i}`, calls: [call("t", `結果${i}`)], answer: `答${i}` }));
    const ms = historyMessages(turns, "今の問", rule);
    expect(ms.map((m) => m.role).join()).toBe("user,assistant,user,assistant,user,assistant,user,assistant,user");
    expect(ms[2]!.content).toBe("問2"); // 4 ターン前の記録は付かない
    expect(ms[4]!.content).toContain("結果2");
    expect(ms.at(-1)!.content).toMatch(/結果4\n<\/work_log>\n今の問$/);
  });

  it("本文は往復の文章を改行でつないだ長さ", () => {
    expect(historySize(["まず", "", "図です"], [], rule)).toEqual({ body: 6, latestLog: 0, olderLog: 0 });
  });
});

describe("記録する値", () => {
  const written = "```ui\nbar x\n月 | 件\nA | 1\n```";
  it("読まずに書いた種類: 読む前に書いた・前のターンで読んだ", () => {
    const read = { text: "", calls: [{ name: "ui_reference", arguments: '{"kinds":["bar"]}' }] };
    expect(guideUse([read, { text: written, calls: [] }], [])).toEqual({ read: ["bar"], written: ["bar"], unread: [] });
    expect(guideUse([{ ...read, text: written }], []).unread).toEqual(["bar"]);
    expect(guideUse([{ text: written, calls: [] }], ["bar"]).unread).toEqual([]);
  });

  it("道具の結果の課題: 済んだ呼び出しを渡し、履歴に入る量に道具の記録を数える", async () => {
    const t = get("tool-50-001");
    let sent: Parameters<ChatFn>[0] | undefined;
    const out = await runArm("I", t, async (req) => ((sent ??= structuredClone(req)), { text: "50店舗です。", toolCalls: [], totalMs: 1, finishReason: "stop" }), FAKE_SHIKI);
    expect(sent!.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(sent!.tools!.map((x) => x.function.name)).toEqual(["csv_query", "ui_reference"]);
    expect(out.history!.latestLog).toBeGreaterThan(out.history!.olderLog);
    expect(out.history!.body).toBe(7);
  });

  it("往復の文章のつなぎ方を変えたので、前のつなぎ方での採点も残す", async () => {
    const t = tasks.find((x) => x.category === "bar")!;
    let turn = 0;
    const out = await runArm("I", t, async () => (turn++ === 0 ? { text: "確認します。", toolCalls: [{ id: "1", name: "ui_reference", arguments: '{"kinds":["bar"]}' }], totalMs: 1, finishReason: "tool_calls" } : { text: `\`\`\`ui\n${toSource(t.gold!)}\`\`\``, toolCalls: [], totalMs: 1, finishReason: "stop" }), FAKE_SHIKI);
    const j = judge(t, out);
    expect(j.score!.pass).toBe(true);
    expect(j.scoreBefore!.pass).toBe(false);
  });
});

describe("課題の組", () => {
  it("sets.json は選び方と一致する。100 件は方式 I の全種類を含む", () => {
    const sets = loadSets();
    expect(sets).toEqual({ core100: selectCore(tasks), base281: selectBase281(tasks) });
    expect(new Set(sets.core100).size).toBe(100);
    expect(sets.base281).toHaveLength(281);
    const cats = new Set(sets.core100!.map((id) => get(id).category));
    expect(tasks.filter((t) => !cats.has(t.category)).map((t) => t.category).filter((c) => c !== "ask" && c !== "plan")).toEqual([]);
  });

  it("過去に測った課題は変えていない", () => {
    const past = readFileSync(new URL("../runs/2026-10-27-luna-guide-I2/results.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => (JSON.parse(l) as ResultRecord).taskId);
    const base = new Set(loadSets().base281);
    expect(past.every((id) => base.has(id))).toBe(true);
  });
});

describe("過去の記録との整合", () => {
  const dir = new URL("../runs/2026-10-27-luna-guide-I2", import.meta.url).pathname;
  it("今の採点でも、2026-10-27 の 518 / 552 と 1 件ずつ同じ判定になる", () => {
    const recs = readResults(dir);
    const changed = recs.filter((r) => judge(get(r.taskId), { ...r.outcome!, extraction: extractYui(r.outcome!.text) }).score!.pass !== r.score!.pass);
    expect(changed.map((r) => r.key)).toEqual([]);
    expect(recs.filter((r) => r.score!.pass)).toHaveLength(518);
  }, 60_000);

  it("見積もりは、その実行の実測を下回らず、大きくも外れない", () => {
    const recs = readResults(dir);
    const base = new Set(recs.map((r) => r.taskId));
    const shiki = { ...FAKE_SHIKI, yuiGuide: readFileSync(`${dir}/shiki-yui_guide.md`, "utf8").trim() };
    const e = estimate(tasks.filter((t) => base.has(t.id)), 2, { input: 1, cachedInput: 1, output: 1, asOf: "" }, 8192, shiki);
    const sum = (k: "promptTokens" | "completionTokens") => recs.reduce((n, r) => n + r.outcome!.usage[k], 0);
    expect(e.generations).toBe(552);
    for (const ratio of [e.inputTokens / sum("promptTokens"), e.outputTokens / sum("completionTokens")]) {
      expect(ratio).toBeGreaterThan(1);
      expect(ratio).toBeLessThan(2.2);
    }
  });
});

describe("モデルを並べた表", () => {
  const rec = (model: string, taskId: string, pass: boolean): ResultRecord => ({
    key: `${taskId}|${model}`, runId: "r", taskId, category: "bar", arm: "I", model, effort: "low", seed: 0, padChars: 0, ok: true, at: "",
    score: { pass, semantic: 1, syntaxOk: true, produced: true, kindOk: true, fabricated: 0, detail: {} },
    ...(pass ? {} : { failure: { primary: "value", all: ["value", "count"] } }),
    outcome: { extraction: { figures: 1, attempted: true, syntaxOk: true, errors: [], warnings: 0 }, firstTrySyntaxOk: true, text: "", toolCalls: [], turns: 2, usage: { promptTokens: 10, completionTokens: 5, reasoningTokens: 0 }, totalMs: 1, promptChars: 1, finishReasons: ["stop"], guide: { read: ["bar"], written: ["bar"], unread: [] }, history: { body: 10, latestLog: 5, olderLog: 3 } },
  });
  const fp = { tasks: "t", scorer: "s", guide: "g" };
  const ledger = (model: string) => [{ at: "", runId: "r", model, promptTokens: 1234, cachedTokens: 0, completionTokens: 5, reasoningTokens: 0, usd: 0.5, source: "reported" as const }];

  it("条件がそろっていれば並べ、理由の件数と金額を出す", () => {
    const run = { dir: "a", fingerprint: fp, recs: [rec("A", "x", true), rec("A", "y", false), rec("B", "x", true), rec("B", "y", true)], ledger: [...ledger("A"), ...ledger("B")] };
    expect(mismatches([run])).toEqual([]);
    const md = renderBaseline([run]);
    expect(md).toContain("| **合格率** | **50.0%** | **100.0%** |");
    expect(md).toContain("| 件数の誤り | 0（1） | 0（0） |");
    expect(md).toContain("合計 $1.000");
  });

  it("採点の版・課題がそろっていなければ、そう書く", () => {
    const a = { dir: "a", fingerprint: fp, recs: [rec("A", "x", true), rec("A", "y", true)], ledger: [] };
    const b = { dir: "b", fingerprint: { ...fp, scorer: "別" }, recs: [rec("B", "x", true)], ledger: [] };
    expect(mismatches([a, b])).toEqual(["採点の版が違う実行が混ざっています", "B: ほかのモデルにある生成のうち 1 件が無い（途中で止めた・API の失敗）"]);
    expect(renderBaseline([a, b])).toContain("そろっていません");
  });

  it("過去の実行のディレクトリも読める", () => {
    expect(loadRun(new URL("../runs/2026-10-27-luna-guide-I2", import.meta.url).pathname).recs).toHaveLength(552);
  });
});
