/**
 * 評価用の csv_query。課題に入っている CSV を DuckDB に読み込み、モデルが書いた SELECT を実際に実行する。
 *
 * エンジンの版・読み込み方・型の推定・見える行数は Shiki の csv.query と同じ。SQL はモデルが書くので、
 * 読み込んだ後に外部アクセス（ファイル・ネットワーク・拡張）を閉じ、設定も戻せないようにする。
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance, StatementType, type DuckDBConnection } from "@duckdb/node-api";
import type { EvalTask, ToolStep } from "./tasks/types.js";

export interface ToolAnswer {
  result: string;
  ok: boolean;
}

/** 1 回の結果でモデルに見せる行数。 */
const SHOWN = 50;
/** 結果として読む行数の上限。 */
const MAX_ROWS = 10_000;
const TIMEOUT_MS = 10_000;

export interface CsvTable {
  columns: string[];
  rows: string[][];
}

const callsOf = (task: EvalTask): ToolStep[] => [...(task.history ?? []).flatMap((t) => t.calls), ...(task.toolSteps ?? [])].filter((s) => s.name === "csv_query" && s.result !== undefined);

/** 課題に入っている結果から、ファイルごとの CSV を組み立てる（50 行ずつ読んだものはつなぐ）。 */
export function csvTables(task: EvalTask): Map<string, CsvTable> {
  const out = new Map<string, CsvTable>();
  for (const s of callsOf(task)) {
    const [head, , ...lines] = s.result!.split("\n");
    const columns = head!.replace(/^列: /, "").split(", ");
    const rows = lines.map((l) => l.split(", "));
    const bad = rows.find((r) => r.length !== columns.length);
    if (bad) throw new Error(`${task.id}: 道具の結果を CSV に戻せません: ${bad.join(", ")}`);
    const id = String(s.arguments.node_id);
    const t = out.get(id);
    if (t) t.rows.push(...rows);
    else out.set(id, { columns, rows });
  }
  return out;
}

const field = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

async function open(table: CsvTable): Promise<{ con: DuckDBConnection; close: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "yui-eval-csv-"));
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  const close = () => {
    con.closeSync();
    db.closeSync();
  };
  try {
    const path = join(dir, "data.csv");
    writeFileSync(path, [table.columns, ...table.rows].map((r) => `${r.map(field).join(",")}\n`).join(""));
    await con.run("SET memory_limit='512MB'; SET threads=1; SET max_temp_directory_size='0GB'");
    await con.run(`CREATE TABLE data AS SELECT * FROM read_csv_auto('${path.replace(/'/g, "''")}', header=true)`);
    await con.run("SET autoinstall_known_extensions=false; SET autoload_known_extensions=false; SET enable_external_access=false; SET lock_configuration=true");
  } catch (e) {
    close();
    throw e;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { con, close };
}

/** そのまま文字にできる型。ほか（日付・小数・リストなど）は DuckDB の文字の形で読む。 */
const PLAIN = /^(BOOLEAN|U?(TINY|SMALL|BIG|HUGE)INT|U?INTEGER|DOUBLE|VARCHAR)$/;

async function select(con: DuckDBConnection, sql: string): Promise<{ columns: string[]; rows: string[][] }> {
  const body = sql.trim().replace(/[;\s]+$/, "");
  const described = (await con.runAndReadAll(`DESCRIBE SELECT * FROM (\n${body}\n) AS q`)).getRows();
  const columns = described.map((r) => String(r[0]));
  const alias = columns.map((_, i) => `c${i}`);
  const cells = described.map((r, i) => (PLAIN.test(String(r[1])) ? alias[i]! : `CAST(${alias[i]} AS VARCHAR)`));
  const read = await con.runAndReadAll(`SELECT ${cells.join(", ")} FROM (\n${body}\n) AS q(${alias.join(", ")}) LIMIT ${MAX_ROWS + 1}`);
  return { columns, rows: read.getRows().map((r) => r.map((v) => (v === null ? "" : String(v)))) };
}

/** 読み取りの 1 文だけか。違えば断る理由。 */
async function refusal(con: DuckDBConnection, sql: string): Promise<string | null> {
  const st = await con.extractStatements(sql);
  if (st.count !== 1) return "SELECT を 1 文だけ書いてください";
  const p = await st.prepare(0);
  try {
    return p.statementType === StatementType.SELECT ? null : "実行できるのは SELECT だけです";
  } finally {
    p.destroySync();
  }
}

function format(columns: string[], rows: string[][]): string {
  const more = rows.length > MAX_ROWS;
  const n = Math.min(rows.length, MAX_ROWS);
  const out = [`列: ${columns.join(", ")}`];
  if (!more) out.push(`この SQL の結果: ${n} 行`);
  out.push(...rows.slice(0, SHOWN).map((r) => r.join(", ")));
  if (n > SHOWN) out.push(`（${n} 行${more ? "以上" : ""}のうち先頭の ${SHOWN} 行だけを表示。残りは表示されていない）`);
  return out.join("\n");
}

const failed = (why: string): ToolAnswer => ({ result: `SQL の実行に失敗しました: ${why}`, ok: false });

/** 1 回の csv_query。毎回、読み込み直した表に対して実行する（前の呼び出しの影響を残さない）。 */
export async function csvQuery(tables: Map<string, CsvTable>, args: string): Promise<ToolAnswer> {
  let input: { node_id?: unknown; sql?: unknown };
  try {
    input = JSON.parse(args || "{}") as typeof input;
  } catch {
    return { result: "引数が JSON ではありません。", ok: false };
  }
  const table = tables.get(String(input?.node_id));
  if (!table) return { result: "その node_id の CSV はありません。", ok: false };
  if (typeof input.sql !== "string" || input.sql.trim() === "") return failed("sql が空です");
  const { con, close } = await open(table);
  const timer = setTimeout(() => con.interrupt(), TIMEOUT_MS);
  try {
    const why = await refusal(con, input.sql);
    if (why) return failed(why);
    const { columns, rows } = await select(con, input.sql);
    return { result: format(columns, rows), ok: true };
  } catch (e) {
    return failed(String((e as Error).message ?? e).trim());
  } finally {
    clearTimeout(timer);
    close();
  }
}
