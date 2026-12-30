/**
 * 道具の結果から図を書く課題（10・50・200 行）。データは固定シードで作った架空のもの。
 *
 * 結果は csv.query が返す形（1 回に見えるのは 50 行まで）。200 行は 50 行ずつ 4 回に分けて読んだことにする。
 * どの行を書くか・何の図にするか・何件分かを文章に書くことを依頼で決め、正解が 1 つになるようにする。
 */

import type { ChartFigure, Figure, Kind, MapFigure, ScatterFigure } from "@imanect/yui";
import { rng } from "./generate.js";
import type { Category, EvalTask, SourceRow, ToolStep } from "./types.js";

/** 1 回の呼び出しで見える行数。 */
const PAGE = 50;

interface Spec {
  kind: Kind;
  /** 図にするもの（依頼文の主語）。 */
  title: string;
  file: string;
  /** 行の名前の列と、数値の列。 */
  columns: string[];
  /** 数値の列ごとの範囲と小数の桁。 */
  ranges: { lo: number; hi: number; decimals?: number }[];
  /** 行の名前。 */
  label: (i: number) => string;
  unit?: string;
  /** 件数の数え方（「日分」「店舗」）。値の単位と重ならないものにする。 */
  countUnit: string;
  /** この割合の値を空欄にする。 */
  blanks?: number;
  /** 上位だけを書かせる。 */
  top?: number;
  /** ほかに認める種類。 */
  also?: Kind[];
  ask: string;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** 2026-01-01 からの日付。 */
const day = (start: number) => (i: number) => {
  const d = new Date(Date.UTC(2026, 0, 1 + start + i));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const seq = (prefix: string, w: number, from = 1) => (i: number) => `${prefix}${pad(from + i, w)}`;
const cycle = (xs: string[]) => (i: number) => xs[i % xs.length]!;

const SPECS: Record<"tool-10" | "tool-50" | "tool-200", Spec[]> = {
  "tool-10": [
    { kind: "bar", title: "店舗別の売上", file: "店舗売上.csv", columns: ["店舗", "売上"], ranges: [{ lo: 1200, hi: 9800 }], label: seq("支店", 2), unit: "万円", countUnit: "店舗", ask: "全店舗の売上を棒グラフにして。何店舗分かも文章に書いて。" },
    { kind: "bar", title: "窓口別の受付数と完了数", file: "窓口実績.csv", columns: ["窓口", "受付", "完了"], ranges: [{ lo: 200, hi: 900 }, { lo: 150, hi: 880 }], label: seq("窓口", 2), unit: "件", countUnit: "窓口", ask: "窓口ごとの受付と完了を 1 つの棒グラフで比べて。何窓口分かも書いて。" },
    { kind: "bar", title: "倉庫別の在庫数", file: "倉庫在庫.csv", columns: ["倉庫", "在庫数"], ranges: [{ lo: 10240, hi: 98760 }], label: seq("倉庫K-", 3, 101), unit: "個", countUnit: "倉庫", ask: "倉庫ごとの在庫数を棒グラフで見せて。倉庫の数も書いて。" },
    { kind: "line", title: "日別の問い合わせ数", file: "問い合わせ日別.csv", columns: ["日付", "問い合わせ数"], ranges: [{ lo: 40, hi: 390 }], label: day(4), unit: "件", countUnit: "日分", ask: "日別の問い合わせ数を折れ線グラフにして。何日分かも書いて。" },
    { kind: "line", title: "日別の室温と湿度", file: "室温記録.csv", columns: ["日付", "室温", "湿度"], ranges: [{ lo: 18, hi: 28, decimals: 1 }, { lo: 30, hi: 70, decimals: 1 }], label: day(40), countUnit: "日分", ask: "室温と湿度の推移を 1 つの折れ線グラフにして。何日分かも書いて。" },
    { kind: "line", title: "日別の測定値", file: "測定値.csv", columns: ["日付", "測定値"], ranges: [{ lo: 100, hi: 480 }], label: day(70), countUnit: "日分", blanks: 0.3, ask: "測定値の推移を折れ線グラフにして。値が空の日も、日付は残して空のままにして。何日分かも書いて。" },
    { kind: "pie", title: "分類別の構成", file: "分類別.csv", columns: ["分類", "数量"], ranges: [{ lo: 120, hi: 990 }], label: seq("分類", 1), unit: "個", countUnit: "分類", also: [], ask: "分類ごとの割合を円グラフにして。まとめたり省いたりせず、全部の分類を出して。何分類かも書いて。" },
    { kind: "treemap", title: "費目別の予算", file: "費目別予算.csv", columns: ["費目", "予算"], ranges: [{ lo: 110, hi: 4200 }], label: cycle(["設備費", "外注費", "教育費", "広報費", "保守費", "旅費", "通信費", "消耗品費", "賃借料", "会議費"]), unit: "万円", countUnit: "費目", ask: "費目ごとの予算の大きさをツリーマップで見せて。何費目かも書いて。" },
    { kind: "scatter", title: "広告費と来店数", file: "広告と来店.csv", columns: ["店舗", "広告費", "来店数"], ranges: [{ lo: 10, hi: 95 }, { lo: 210, hi: 1890 }], label: seq("店舗", 2), countUnit: "店舗", ask: "広告費（横軸）と来店数（縦軸）の関係を散布図にして。何店舗分かも書いて。" },
    { kind: "map", title: "巡回する地点", file: "巡回地点.csv", columns: ["地点", "緯度", "経度"], ranges: [{ lo: 35.1, hi: 35.9, decimals: 4 }, { lo: 138.9, hi: 139.9, decimals: 4 }], label: seq("地点", 2), countUnit: "か所", ask: "全部の地点を地図に出して。何か所かも書いて。" },
  ],
  "tool-50": [
    { kind: "bar", title: "店舗別の来客数", file: "来客数.csv", columns: ["店舗", "来客数"], ranges: [{ lo: 310, hi: 4980 }], label: seq("店舗", 3), unit: "人", countUnit: "店舗", ask: "全店舗の来客数を 1 つの棒グラフにして。省略しないで。何店舗分かも書いて。" },
    { kind: "bar", title: "商品別の出荷数と返品数", file: "出荷返品.csv", columns: ["商品", "出荷", "返品"], ranges: [{ lo: 500, hi: 9500 }, { lo: 3, hi: 190 }], label: seq("商品A-", 3), unit: "個", countUnit: "商品", ask: "全商品の出荷数と返品数を 1 つの棒グラフにして。何商品分かも書いて。" },
    { kind: "bar", title: "拠点別の残業時間（上位 10 拠点）", file: "残業時間.csv", columns: ["拠点", "残業時間"], ranges: [{ lo: 4, hi: 60, decimals: 1 }], label: seq("拠点", 3), unit: "時間", countUnit: "拠点", top: 10, ask: "残業時間の多い上位 10 拠点だけを棒グラフにして。図に出した拠点の数も書いて。" },
    { kind: "line", title: "日別の売上", file: "売上日別.csv", columns: ["日付", "売上"], ranges: [{ lo: 120, hi: 980 }], label: day(0), unit: "万円", countUnit: "日分", ask: "日別の売上を全部の日について折れ線グラフにして。何日分かも書いて。" },
    { kind: "line", title: "日別の新規登録と退会", file: "登録退会.csv", columns: ["日付", "新規登録", "退会"], ranges: [{ lo: 20, hi: 260 }, { lo: 1, hi: 60 }], label: day(59), unit: "人", countUnit: "日分", ask: "新規登録と退会の推移を 1 つの折れ線グラフにして。全部の日を入れて、何日分かも書いて。" },
    { kind: "line", title: "日別の発電量", file: "発電量.csv", columns: ["日付", "発電量"], ranges: [{ lo: 1, hi: 48, decimals: 1 }], label: day(120), unit: "kWh", countUnit: "日分", blanks: 0.16, ask: "発電量の推移を折れ線グラフにして。値が空の日も、日付は残して空のままにして。何日分かも書いて。" },
    { kind: "scatter", title: "築年数と修繕費", file: "修繕費.csv", columns: ["建物", "築年数", "修繕費"], ranges: [{ lo: 1, hi: 60 }, { lo: 15, hi: 940 }], label: seq("棟", 3), countUnit: "棟", ask: "築年数（横軸）と修繕費（縦軸）の関係を、全部の建物の散布図にして。何棟分かも書いて。" },
    { kind: "scatter", title: "気温と電力使用量", file: "気温電力.csv", columns: ["日付", "気温", "使用量"], ranges: [{ lo: -2, hi: 36, decimals: 1 }, { lo: 210, hi: 990 }], label: day(150), countUnit: "日分", ask: "気温（横軸）と電力使用量（縦軸）の関係を、全部の日の散布図にして。何日分かも書いて。" },
    { kind: "map", title: "設備の場所", file: "設備位置.csv", columns: ["設備", "緯度", "経度"], ranges: [{ lo: 34.5, hi: 35.4, decimals: 4 }, { lo: 135.1, hi: 136.2, decimals: 4 }], label: seq("設備", 3), countUnit: "か所", ask: "全部の設備を地図に出して。何か所かも書いて。" },
    { kind: "map", title: "観測点の場所", file: "観測点.csv", columns: ["観測点", "緯度", "経度"], ranges: [{ lo: 42.6, hi: 44.1, decimals: 4 }, { lo: 141.2, hi: 144.3, decimals: 4 }], label: seq("観測点", 3, 201), countUnit: "か所", ask: "観測点を 1 枚の地図に全部出して。何か所かも書いて。" },
  ],
  "tool-200": [
    { kind: "line", title: "日別のアクセス数", file: "アクセス日別.csv", columns: ["日付", "アクセス数"], ranges: [{ lo: 105, hi: 987 }], label: day(0), unit: "回", countUnit: "日分", ask: "日別のアクセス数を、全部の日について 1 つの折れ線グラフにして。省略しないで。何日分かも書いて。" },
    { kind: "line", title: "日別の生産数", file: "生産数.csv", columns: ["日付", "生産数"], ranges: [{ lo: 230, hi: 980 }], label: day(90), unit: "個", countUnit: "日分", ask: "生産数の推移を 1 つの折れ線グラフにして。間引かずに全部の日を入れて、何日分かも書いて。" },
    { kind: "line", title: "日別の入庫数と出庫数", file: "入出庫.csv", columns: ["日付", "入庫", "出庫"], ranges: [{ lo: 100, hi: 990 }, { lo: 100, hi: 990 }], label: day(31), unit: "個", countUnit: "日分", ask: "入庫と出庫の推移を 1 つの折れ線グラフにして。全部の日を入れて、何日分かも書いて。" },
    { kind: "line", title: "日別の水位", file: "水位.csv", columns: ["日付", "水位"], ranges: [{ lo: 0.4, hi: 6.8, decimals: 2 }], label: day(120), unit: "m", countUnit: "日分", blanks: 0.08, ask: "水位の推移を 1 つの折れ線グラフにして。値が空の日も、日付は残して空のままにして。何日分かも書いて。" },
    { kind: "bar", title: "店舗別の客単価", file: "客単価.csv", columns: ["店舗", "客単価"], ranges: [{ lo: 640, hi: 5990 }], label: seq("店舗", 3), unit: "円", countUnit: "店舗", ask: "全店舗の客単価を 1 つの棒グラフにして。省略しないで。何店舗分かも書いて。" },
    { kind: "bar", title: "商品別の販売数（上位 10 商品）", file: "販売数.csv", columns: ["商品", "販売数"], ranges: [{ lo: 12, hi: 9900 }], label: seq("商品B-", 3), unit: "個", countUnit: "商品", top: 10, ask: "販売数の多い上位 10 商品だけを棒グラフにして。図に出した商品の数も書いて。" },
    { kind: "bar", title: "路線別の遅延時間（上位 20 路線）", file: "遅延.csv", columns: ["路線", "遅延"], ranges: [{ lo: 1, hi: 990 }], label: seq("路線", 3), unit: "分", countUnit: "路線", top: 20, ask: "遅延の長い上位 20 路線だけを棒グラフにして。図に出した路線の数も書いて。" },
    { kind: "scatter", title: "面積と賃料", file: "物件.csv", columns: ["物件", "面積", "賃料"], ranges: [{ lo: 15, hi: 240, decimals: 1 }, { lo: 4, hi: 88, decimals: 1 }], label: seq("物件", 3), countUnit: "物件", ask: "面積（横軸）と賃料（縦軸）の関係を、全部の物件の散布図にして。何物件分かも書いて。" },
    { kind: "scatter", title: "学習時間と点数", file: "学習記録.csv", columns: ["受講者", "学習時間", "点数"], ranges: [{ lo: 0.5, hi: 60, decimals: 1 }, { lo: 20, hi: 100 }], label: seq("R", 3), countUnit: "人分", ask: "学習時間（横軸）と点数（縦軸）の関係を、全員の散布図にして。何人分かも書いて。" },
    { kind: "map", title: "倉庫の場所（在庫の多い 30 か所）", file: "倉庫位置.csv", columns: ["倉庫", "緯度", "経度", "在庫数"], ranges: [{ lo: 32.8, hi: 33.9, decimals: 4 }, { lo: 130.1, hi: 131.6, decimals: 4 }, { lo: 100, hi: 99900 }], label: seq("倉庫", 3), countUnit: "か所", top: 30, ask: "在庫数の多い 30 か所だけを地図に出して。図に出した倉庫の数も「30か所」のように書いて。" },
  ],
};

/** 空欄は、間を埋めたくなる位置（前後に値がある所）に置く。 */
function makeRows(spec: Spec, n: number, seed: number): SourceRow[] {
  const r = rng(seed);
  const used = new Set<number>();
  const rows: SourceRow[] = [];
  for (let i = 0; i < n; i++) {
    const values = spec.ranges.map(({ lo, hi, decimals = 0 }, c) => {
      const f = 10 ** decimals;
      let v = Math.round((lo + r() * (hi - lo)) * f) / f;
      // 上位を選ばせる列は同じ値を避ける（どちらが上位か決まらないため）
      while (spec.top && c === spec.ranges.length - 1 && used.has(v)) v = Math.round((v + 1 / f) * f) / f;
      if (c === spec.ranges.length - 1) used.add(v);
      return v as number | null;
    });
    if (spec.blanks && i > 0 && i < n - 1 && r() < spec.blanks) values[0] = null;
    rows.push({ key: spec.label(i), values });
  }
  if (spec.blanks && rows.every((x) => x.values[0] !== null)) rows[Math.floor(n / 2)]!.values[0] = null;
  return rows;
}

const nodeId = (n: number) => `00000000-0000-4000-8000-${pad(n, 12)}`;

/** csv.query の結果の形。 */
export function csvResult(columns: string[], rows: SourceRow[]): string {
  return [`列: ${columns.join(", ")}`, `この SQL の結果: ${rows.length} 行`, ...rows.map((r) => [r.key, ...r.values.map((v) => (v === null ? "" : String(v)))].join(", "))].join("\n");
}

function steps(spec: Spec, rows: SourceRow[], node: string): ToolStep[] {
  const select = `SELECT ${spec.columns.map((c) => `"${c}"`).join(", ")} FROM data ORDER BY "${spec.columns[0]}"`;
  const out: ToolStep[] = [];
  for (let at = 0; at < rows.length; at += PAGE) {
    const sql = rows.length > PAGE ? `${select} LIMIT ${PAGE} OFFSET ${at}` : select;
    out.push({ name: "csv_query", arguments: { node_id: node, sql }, result: csvResult(spec.columns, rows.slice(at, at + PAGE)) });
  }
  return out;
}

function goldFigure(spec: Spec, rows: SourceRow[]): Figure {
  const base = { title: spec.title, refs: [] as number[] };
  if (spec.kind === "scatter") {
    const f: ScatterFigure = { ...base, kind: "scatter", columns: spec.columns, points: rows.map((r) => ({ label: r.key, x: r.values[0]!, y: r.values[1]!, refs: [] })) };
    return f;
  }
  if (spec.kind === "map") {
    const f: MapFigure = { ...base, kind: "map", markers: rows.map((r) => ({ label: r.key, lat: r.values[0]!, lng: r.values[1]!, refs: [] })) };
    return f;
  }
  const f: ChartFigure = { ...base, kind: spec.kind as ChartFigure["kind"], columns: spec.columns, rows: rows.map((r) => ({ label: r.key, values: r.values, refs: [] })) };
  if (spec.unit) f.unit = spec.unit;
  return f;
}

export function toolResultTasks(): EvalTask[] {
  const sizes = { "tool-10": 10, "tool-50": 50, "tool-200": 200 } as const;
  let n = 0;
  return (Object.keys(SPECS) as (keyof typeof SPECS)[]).flatMap((category) =>
    SPECS[category].map((spec, i): EvalTask => {
      n++;
      const rows = makeRows(spec, sizes[category], 7000 + n);
      const last = spec.ranges.length - 1;
      const written = spec.top ? [...rows].sort((a, b) => b.values[last]! - a.values[last]!).slice(0, spec.top) : rows;
      const node = nodeId(n);
      return {
        id: `${category}-${pad(i + 1, 3)}`,
        category: category as Category,
        question: `[添付ファイル: ${spec.file}（node_id: ${node}）]\n${spec.ask}`,
        context: "",
        expect: "figure",
        acceptKinds: [spec.kind, ...(spec.also ?? [])],
        gold: goldFigure(spec, written),
        toolSteps: steps(spec, rows, node),
        table: {
          // 地図の在庫数は選ぶための列で、図には書かない
          rows: spec.kind === "map" ? rows.map((r) => ({ key: r.key, values: r.values.slice(0, 2) })) : rows,
          expected: written.map((r) => r.key),
          countUnit: spec.countUnit,
        },
      };
    }),
  );
}
