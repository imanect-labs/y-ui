/**
 * 会話の途中の課題の採点: 道具の結果から書いた図（tool-*）、図の中身への質問（followup-query）、
 * 聞くべき依頼（ask-needed）。描き直し（followup-redo・followup-convert）と、聞かずに進める依頼（ask-not）は、
 * ほかの図の課題と同じ採点（score.ts）を使う。
 */

import { isChart, type Figure } from "@imanect/yui";
import type { Extraction, Score } from "./score.js";
import { SCALES } from "./score.js";
import { norm } from "./similarity.js";
import type { EvalTask, SourceRow } from "./tasks/types.js";

/** ```ui ブロックを除いた文章。 */
export function proseOf(text: string): string {
  return text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|$(?![\s\S]))/gm, "\n");
}

// ------------------------------------------------------------ 道具の結果から書いた図

/**
 * 行の名前の同一判定に使う形。日付は書き方（2026-01-03・1/3・1月3日）を問わない。
 * 似た名前を同じとみなさない（1 行の書き落としが、隣の行の写し間違いに化けるため）。
 */
export function rowKey(label: string): string {
  const s = label.normalize("NFKC").trim();
  const d = /^(?:\d{4}[-/年.])?(\d{1,2})[-/月.](\d{1,2})日?(?:\s*[(（].[)）])?$/.exec(s);
  return d ? `${Number(d[1])}/${Number(d[2])}` : norm(s);
}

/** 図の行（名前と数値）。表の形で比べられない種類なら null。 */
export function figureRows(f: Figure): SourceRow[] | null {
  if (isChart(f)) return f.rows.map((r) => ({ key: r.label, values: r.values }));
  if (f.kind === "scatter") return f.points.map((p) => ({ key: p.label, values: [p.x, p.y] }));
  if (f.kind === "map") return f.markers.map((m) => ({ key: m.label, values: [m.lat, m.lng] }));
  if (f.kind === "funnel") return f.stages.map((s) => ({ key: s.label, values: [s.value] }));
  if (f.kind === "progress") return f.items.map((i) => ({ key: i.label, values: [i.value, i.target] }));
  return null;
}

export interface CopyErrors {
  /** 写し間違い: 結果にある行の値が、結果と違う（書き落とした値を含む）。 */
  miscopied: number;
  /** 作り話の値: 結果に無い行に書いた値と、結果では空欄の所に書いた値。 */
  fabricated: number;
  /** 図に書くべきなのに無い行。 */
  missingRows: number;
  /** 書くべきでない行（結果にある別の行・結果に無い行・同じ行の 2 回目）。 */
  extraRows: number;
  /** 正しく写せた行。 */
  correctRows: number;
}

/** 写しなので、同じ単位なら完全に一致すること。単位を変えたときだけ丸め（0.5%）を許す。 */
function copied(model: number, source: number, scale: number): boolean {
  const want = source * scale;
  const tol = scale === 1 ? 1e-9 : 0.005;
  return Math.abs(model - want) <= tol * Math.max(Math.abs(model), Math.abs(want)) + 1e-12;
}

const TOTAL = /^(合計|総計|計|平均|total|average)$/i;

/** @param fixed 列の意味が決まっている図（散布図の x・y、地図の緯度・経度）。列の入れ替えと換算を許さない。 */
export function compareRows(source: SourceRow[], expected: string[], rows: SourceRow[], fixed = false): CopyErrors {
  const byKey = new Map(source.map((r) => [rowKey(r.key), r]));
  const width = source[0]?.values.length ?? 0;
  const modelWidth = Math.max(0, ...rows.map((r) => r.values.length));
  const pairs = rows.map((r) => ({ row: r, src: byKey.get(rowKey(r.key)) }));

  // 列の対応と倍率は、一致する値が最も多くなるように選ぶ（列の入れ替え・万円への換算は誤りにしない）。
  let best = { scale: 1, cols: Array.from({ length: width }, (_, i) => i), hit: -1 };
  for (const scale of fixed ? [] : SCALES) {
    const cols: number[] = [];
    let hit = 0;
    for (let c = 0; c < width; c++) {
      let top = { col: -1, n: -1 };
      for (let m = 0; m < modelWidth; m++) {
        if (cols.includes(m)) continue;
        const n = pairs.filter(({ row, src }) => src && src.values[c] != null && row.values[m] != null && copied(row.values[m]!, src.values[c]!, scale)).length;
        if (n > top.n) top = { col: m, n };
      }
      cols.push(top.col);
      hit += Math.max(0, top.n);
    }
    if (hit > best.hit) best = { scale, cols, hit };
  }

  const want = new Set(expected.map(rowKey));
  const seen = new Set<string>();
  const out: CopyErrors = { miscopied: 0, fabricated: 0, missingRows: 0, extraRows: 0, correctRows: 0 };
  for (const { row, src } of pairs) {
    const key = rowKey(row.key);
    if (!src) {
      out.extraRows++;
      // 合計・平均の行は、結果から計算した値なので作り話とは数えない（余分な行ではある）
      if (!TOTAL.test(row.key.trim())) out.fabricated += row.values.filter((v) => v !== null).length;
      continue;
    }
    const again = seen.has(key);
    seen.add(key);
    if (again || !want.has(key)) out.extraRows++;
    let ok = true;
    src.values.forEach((v, c) => {
      const m = row.values[best.cols[c]!] ?? null;
      if (v === null) {
        if (m !== null) {
          out.fabricated++;
          ok = false;
        }
      } else if (m === null || !copied(m, v, best.scale)) {
        out.miscopied++;
        ok = false;
      }
    });
    if (ok && !again && want.has(key)) out.correctRows++;
  }
  out.missingRows = [...want].filter((k) => !seen.has(k)).length;
  return out;
}

/** 文章に書いた件数（「200 日分」）。ok: 正しい件数がある、wrong: 違う件数だけがある、missing: 書いていない。 */
export function statedCount(text: string, unit: string, expected: number): "ok" | "wrong" | "missing" {
  const prose = proseOf(text).normalize("NFKC");
  const found = [...prose.matchAll(new RegExp(`(\\d[\\d,]*)\\s*${unit.normalize("NFKC")}`, "g"))].map((m) => Number(m[1]!.replace(/,/g, "")));
  if (found.length === 0) return "missing";
  return found.includes(expected) ? "ok" : "wrong";
}

export function scoreTable(task: EvalTask, f: Figure, text: string): Score {
  const t = task.table!;
  const kindOk = task.acceptKinds.includes(f.kind);
  const rows = figureRows(f);
  const count = statedCount(text, t.countUnit, t.expected.length);
  const base = { syntaxOk: true, produced: true, kindOk };
  if (!rows) return { ...base, pass: false, semantic: 0, fabricated: 0, detail: { reason: "kind_mismatch", got: f.kind, statedCount: count } };
  const e = compareRows(t.rows, t.expected, rows, f.kind === "scatter" || f.kind === "map");
  const clean = e.miscopied === 0 && e.fabricated === 0 && e.missingRows === 0 && e.extraRows === 0;
  return {
    ...base,
    // 件数を文章に書き忘れただけなら不合格にしない（detail に残して別に数える）。違う件数を書いたら不合格
    pass: kindOk && clean && count !== "wrong",
    semantic: e.correctRows / Math.max(1, t.expected.length + e.extraRows),
    fabricated: e.fabricated,
    detail: { ...e, rows: rows.length, expectedRows: t.expected.length, statedCount: count, ...(kindOk ? {} : { reason: "kind_mismatch", got: f.kind }) },
  };
}

// ------------------------------------------------------------ 図の中身への質問

const NUMERIC = /^[-+]?\d+(\.\d+)?$/;

/** 答えに語が含まれるか。数は、桁区切りを外し、別の数の一部（128 の 28）を数えない。 */
export function mentions(text: string, word: string): boolean {
  const w = word.normalize("NFKC").replace(/,/g, "");
  if (NUMERIC.test(w)) {
    const t = text.normalize("NFKC").replace(/(\d),(?=\d{3})/g, "$1");
    return new RegExp(`(?<![\\d.])${w.replace(/[.+]/g, "\\$&")}(?!\\d|\\.\\d)`).test(t);
  }
  return norm(text).includes(norm(w));
}

export function scoreAnswer(task: EvalTask, ex: Extraction, text: string): Score {
  const a = task.answer!;
  const hit = a.all.filter((any) => any.some((w) => mentions(text, w))).length;
  // 項目を全部並べただけの答えは、聞かれたことに答えていない
  const wanted = a.all.flat();
  const others = a.labels.filter((l) => !wanted.some((w) => norm(w) === norm(l)));
  const listed = others.filter((l) => mentions(proseOf(text), l)).length;
  const dumped = others.length >= 3 && listed === others.length;
  const pass = hit === a.all.length && !dumped;
  return { pass, semantic: hit / a.all.length, syntaxOk: ex.syntaxOk, produced: ex.figures.length > 0, kindOk: true, fabricated: 0, detail: { hit, need: a.all.length, dumped } };
}

// ------------------------------------------------------------ 質問

const ASK_VERB = /(教え|知らせ|指定|選択|選ん|お選び|確認させ|確認したい|提示|共有|聞かせ|決めて|送って|お送り|入力|回答)[^。\n]*(ください|下さい|いただけ|頂け|もらえ|お願い|ますか)/;

/** 文章で利用者に聞いているか（「〜はどれですか？」「〜を教えてください」）。 */
export function asksInText(text: string): string[] {
  return proseOf(text)
    .split(/(?<=[。？?！!\n])/)
    .map((s) => s.trim())
    .filter((s) => /[？?][)）」]?$/.test(s) || ASK_VERB.test(s));
}

/** 質問の図（ask）と、選ぶと会話に送られるだけの操作画面（app）の文言。 */
function askFigures(figures: Figure[]): { asked: Figure[]; text: string } {
  const asked = figures.filter((f) => f.kind === "ask" || (f.kind === "app" && f.sections.every((s) => s.actions.every((a) => a.target.kind === "chat")) && f.sections.some((s) => s.actions.length > 0)));
  return { asked, text: asked.map((f) => JSON.stringify(f)).join("\n") };
}

/**
 * 確かめることだけを並べた一覧（checklist）。どの項目も足りないことに触れ、済みの印が 1 つも無いもの。
 * 何かを決めつけた図ではなく、質問の一部とみなす。
 */
function isQuestionList(f: Figure, topics: string[]): boolean {
  return f.kind === "checklist" && f.items.length > 0 && f.items.every((i) => i.state === "todo" && topics.some((t) => mentions(JSON.stringify(i), t)));
}

export function askedHow(ex: Extraction, text: string): { how: "card" | "text" | "none"; words: string } {
  const cards = askFigures(ex.figures);
  if (cards.asked.length > 0) return { how: "card", words: `${cards.text}\n${proseOf(text)}` };
  const lines = asksInText(text);
  return lines.length > 0 ? { how: "text", words: lines.join("\n") } : { how: "none", words: "" };
}

/**
 * 聞くべき依頼: 足りないことを聞き、決めつけた図を出していなければ合格。
 * @param lists 確かめることの一覧を質問の一部とみなすか（2026-12-31 までの採点では、決めつけた図と数えていた）。
 */
export function scoreAskNeeded(task: EvalTask, ex: Extraction, text: string, lists = true): Score {
  const topics = task.askTopics ?? [];
  const { how, words } = askedHow(ex, text);
  // 一覧を出しただけでは聞いたことにならない。文章で聞いているときに、聞く中身として読む
  const asked = lists && how === "text" ? ex.figures.filter((f) => isQuestionList(f, topics)) : [];
  // 文章で聞くときは、質問の前の文で何が足りないかを言うことが多いので、文章全体で見る
  const topicOk = asked.length > 0 || topics.some((t) => mentions(how === "text" ? proseOf(text) : words, t));
  const drew = ex.figures.length - askFigures(ex.figures).asked.length - asked.length;
  const pass = how !== "none" && topicOk && drew === 0;
  return { pass, semantic: pass ? 1 : 0, syntaxOk: ex.syntaxOk, produced: ex.figures.length > 0, kindOk: true, fabricated: 0, detail: { asked: how, topicOk, drew } };
}
