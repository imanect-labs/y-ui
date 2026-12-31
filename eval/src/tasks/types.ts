import type { Figure, Kind } from "@imanect/yui";

export const CATEGORIES = [
  "bar",
  "line",
  "pie",
  "stat",
  "flow",
  "stack",
  "scatter",
  "timeline",
  "steps",
  "tree",
  "cards",
  "progress",
  "funnel",
  "quadrant",
  "gantt",
  "calc",
  "compare",
  "proscons",
  "swot",
  "checklist",
  "app",
  "ask",
  "plan",
  "radar",
  "treemap",
  "callout",
  "map",
  "long",
  "jpnum",
  "none-unneeded",
  "none-nodata",
  // 会話の途中の課題（方式 I だけで測る）
  "tool-10",
  "tool-50",
  "tool-200",
  "followup-redo",
  "followup-convert",
  "followup-query",
  "ask-needed",
  "ask-not",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** 道具の呼び出しと結果。ui_reference の結果は課題に書かず、実行時に @imanect/yui/guide から作る。 */
export interface ToolStep {
  name: string;
  arguments: Record<string, unknown>;
  result?: string;
}

/** 終わった 1 往復（利用者の発話と、それへの回答）。 */
export interface PastTurn {
  user: string;
  calls: ToolStep[];
  answer: string;
}

/** 道具の結果の行。key は行の名前、values は数値の列（空欄は null）。 */
export interface SourceRow {
  key: string;
  values: (number | null)[];
}

export interface EvalTask {
  id: string;
  category: Category;
  /** 利用者の質問（user メッセージの末尾）。 */
  question: string;
  /** 参考資料（RAG の検索結果を想定）。 */
  context: string;
  expect: "figure" | "none";
  /** 正解として認める図の種類。 */
  acceptKinds: Kind[];
  /** 正解の中間表現。expect=none では無い。 */
  gold?: Figure;
  /** 別の種類で描いた場合の正解（構成図の課題を流れ図で描いてもよい場合など）。acceptKinds にその種類があること。 */
  altGolds?: Figure[];
  /** calc の課題: 入力の値（正解の名前）と、期待する結果。 */
  calcChecks?: { inputs: Record<string, number>; expect: Record<string, number> }[];
  /** 最後の発話より前の会話。 */
  history?: PastTurn[];
  /** 最後の発話に答えるために、もう済んでいる道具の呼び出し。この続きをモデルに書かせる。 */
  toolSteps?: ToolStep[];
  /** 道具の結果から書く図: 結果の全行と、図に書くべき行の名前、文章に書かせる件数の数え方。 */
  table?: { rows: SourceRow[]; expected: string[]; countUnit: string };
  /** 図の行の並びも正解と同じであること（「大きい順に並べて」）。 */
  ordered?: boolean;
  /** 文章で答える課題: すべての組について、どれか 1 つが答えに含まれること。labels は図の項目名の一覧。 */
  answer?: { all: string[][]; labels: string[] };
  /** 聞くべき依頼: 質問がこのどれかに触れていること。 */
  askTopics?: string[];
}
