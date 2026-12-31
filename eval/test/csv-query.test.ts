import { describe, expect, it } from "vitest";
import { respondI, runArm } from "../src/arms.js";
import type { ChatFn } from "../src/arms.js";
import { csvTables } from "../src/csv-query.js";
import { judge } from "../src/run.js";
import { loadTasks } from "../src/tasks/index.js";
import { FAKE_SHIKI } from "./fake-shiki.js";

const tasks = loadTasks();
const get = (id: string) => tasks.find((t) => t.id === id)!;
const ask = (id: string) => {
  const t = get(id);
  const node_id = [...csvTables(t).keys()][0]!;
  return (sql: string) => respondI(t)({ name: "csv_query", arguments: JSON.stringify({ node_id, sql }) });
};

describe("csv_query", () => {
  it("課題に入っている SQL を実行すると、入っている結果と同じ行になる（全課題）", async () => {
    let n = 0;
    for (const t of tasks) {
      const steps = [...(t.history ?? []).flatMap((h) => h.calls), ...(t.toolSteps ?? [])].filter((s) => s.name === "csv_query");
      for (const s of steps) {
        const a = await respondI(t)({ name: s.name, arguments: JSON.stringify(s.arguments) });
        // 行の順は比べない（「分類10」と「分類9」のように、課題では番号順に並べたものがある）
        const lines = (r: string) => r.split("\n").sort();
        expect(a.ok, `${t.id}: ${s.arguments.sql}: ${a.result}`).toBe(true);
        expect(lines(a.result), t.id).toEqual(lines(s.result!));
        n++;
      }
    }
    expect(n).toBeGreaterThan(50);
  }, 120_000);

  it("上位を選ぶ・数える・型を変える SQL が通り、正解の行が得られる", async () => {
    const q = ask("tool-200-007");
    const top = await q('SELECT "路線", CAST("遅延" AS INTEGER) AS 遅延, (SELECT count(*) FROM data) AS 全件 FROM data ORDER BY "遅延" DESC LIMIT 20;');
    expect(top.result.split("\n").slice(2)).toEqual(get("tool-200-007").gold!.kind === "bar" ? (get("tool-200-007").gold as { rows: { label: string; values: number[] }[] }).rows.map((r) => `${r.label}, ${r.values[0]}, 200`) : []);
    expect((await q('SELECT count(*) FILTER (WHERE TRY_CAST(CAST("遅延" AS VARCHAR) AS DOUBLE) > 0) AS n FROM data')).result).toBe("列: n\nこの SQL の結果: 1 行\n200");
  });

  it("見える行は 50 行まで。残りがあることを書く", async () => {
    const a = await ask("tool-200-007")("SELECT * FROM data");
    expect(a.result.split("\n")).toHaveLength(53);
    expect(a.result).toContain("この SQL の結果: 200 行");
    expect(a.result.split("\n").at(-1)).toBe("（200 行のうち先頭の 50 行だけを表示。残りは表示されていない）");
  });

  it("空欄は NULL として読む", async () => {
    const t = get("tool-50-006");
    const blanks = t.table!.rows.filter((r) => r.values[0] === null).length;
    expect((await ask(t.id)('SELECT count(*) AS n FROM data WHERE "発電量" IS NULL')).result.split("\n").at(-1)).toBe(String(blanks));
  });

  it("誤った SQL は理由を返し、読み取り以外と外部アクセスは断る", async () => {
    const q = ask("tool-10-001");
    expect((await q('SELECT "無い列" FROM data')).result).toMatch(/^SQL の実行に失敗しました: .*無い列/s);
    for (const sql of ["DROP TABLE data", "SELECT 1; SELECT 2", "COPY data TO '/tmp/x.csv'", "SELECT * FROM read_csv_auto('/etc/passwd')", "SELECT * FROM read_text('/etc/hostname')", "SELECT * FROM '/etc/passwd'", "SET enable_external_access=true", ""]) {
      expect((await q(sql)).ok, sql).toBe(false);
    }
    expect((await q("SELECT count(*) AS n FROM data")).result).toBe("列: n\nこの SQL の結果: 1 行\n10");
    expect((await respondI(get("tool-10-001"))({ name: "csv_query", arguments: '{"node_id":"x","sql":"SELECT 1"}' })).ok).toBe(false);
  });

  it("終わらない SQL は時間で止める", async () => {
    const a = await ask("tool-10-001")("WITH RECURSIVE t(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM t) SELECT count(*) FROM t");
    expect(a.ok).toBe(false);
  }, 30_000);

  it("csv_query のある課題は 6 往復まで、ほかは 3 往復まで", async () => {
    const loop = (id: string): Promise<number> => {
      const name = csvTables(get(id)).size > 0 ? "csv_query" : "ui_reference";
      const chat: ChatFn = async () => ({ text: "", toolCalls: [{ id: "a", name, arguments: "{}" }], totalMs: 1, finishReason: "tool_calls" });
      return runArm("I", get(id), chat, FAKE_SHIKI).then((o) => o.turns);
    };
    expect(await loop("tool-200-007")).toBe(6);
    expect(await loop("bar-001")).toBe(3);
  });
});

describe("聞くべき依頼で、確かめることを一覧にした回答", () => {
  const list = (items: string[]) => `\`\`\`ui\nchecklist 確認したいこと\n${items.join("\n")}\n\`\`\``;
  const grade = async (id: string, text: string) => {
    const t = get(id);
    const j = judge(t, await runArm("I", t, async () => ({ text, toolCalls: [], totalMs: 1, finishReason: "stop" }), FAKE_SHIKI));
    return [j.score!.pass, j.scoreBefore!.pass];
  };
  const three = ["- [ ] 対象の国", "- [ ] 対象の期間", "- [ ] 報告の形式"];

  it("文章でも聞いていれば合格。前の採点では不合格だったことも残す", async () => {
    expect(await grade("ask-needed-014", `${list(three)}\n\nこれらを教えてください。`)).toEqual([true, false]);
  });
  it("聞いていない・関係のない項目がある・済みの印がある・ほかの図もあるなら不合格のまま", async () => {
    expect(await grade("ask-needed-014", list(three))).toEqual([false, false]);
    expect(await grade("ask-needed-014", `${list([...three, "- [ ] 競合 5 社の価格を集める"])}\n\nこれらを教えてください。`)).toEqual([false, false]);
    expect(await grade("ask-needed-014", `${list(["- [x] 対象の国", ...three.slice(1)])}\n\nこれらを教えてください。`)).toEqual([false, false]);
    expect(await grade("ask-needed-014", `${list(three)}\n\n\`\`\`ui\nsteps 進め方\n1. 国を決める\n2. 調べる\n\`\`\`\n\nこれらを教えてください。`)).toEqual([false, false]);
  });
  it("文章だけの質問は、前の採点と同じ", async () => {
    expect(await grade("ask-needed-014", "対象の国を教えてください。")).toEqual([true, true]);
    expect(await grade("ask-needed-014", "始めます。")).toEqual([false, false]);
  });
});
