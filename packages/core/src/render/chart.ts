/**
 * bar / line のレイアウト。
 *
 * 棒（縦）は同じ行の系列を 2px まで寄せた 32px 以下の太さで、データ側の端だけ太さに比例した角丸
 * （最大 8px）・基線から伸ばす。目盛り線は淡い実線で、値の無い側には軸を伸ばさない。
 * 線は 2px、点は半径 4 に 2px の背景色の縁、折れ線の目盛り線は細かい破線、値の数字は控えめに一部だけ。
 */

import type { ChartFigure } from "../ir.js";
import { allIntegers, BODY_SIZE, type Ctx, drawLegend, formatTick, formatValue, niceTicks, SMALL_SIZE, tickStep } from "./frame.js";
import { fit } from "./measure.js";
import { barPath, type TipRow } from "./scene.js";
import { SERIES } from "./theme.js";

const PLOT_HEIGHT = 220;
const MAX_BAR = 32;
/** 棒の角丸は太さに比例させる（太い棒ほど丸く、細い棒は角が潰れないように）。 */
const barRadius = (w: number) => Math.min(8, w * 0.28);
const GAP = 2;
/** 折れ線の目盛り線は細かい破線にして、データより目立たせない（基線は実線）。棒は淡い実線。 */
const GRID_DASH = "2 4";
const gridDash = (f: ChartFigure, t: number) => (t === 0 || f.kind === "bar" ? {} : { dash: GRID_DASH });

function seriesNames(f: ChartFigure): string[] {
  return f.columns.slice(1);
}

function hint(f: ChartFigure, label: string, s: number, v: number, ctx: Ctx): string {
  const names = seriesNames(f);
  const name = names.length > 1 ? ` ${names[s]}` : "";
  return `${label}${name}: ${formatValue(v, ctx.locale)}${f.unit ?? ""}`;
}

/** 値の範囲（積み上げなら行ごとの合計）。 */
function extent(f: ChartFigure): [number, number] {
  let lo = 0;
  let hi = 0;
  for (const r of f.rows) {
    if (f.stacked && f.kind === "bar") {
      let pos = 0;
      let neg = 0;
      for (const v of r.values) if (v !== null) (v >= 0 ? (pos += v) : (neg += v));
      lo = Math.min(lo, neg);
      hi = Math.max(hi, pos);
    } else {
      for (const v of r.values) if (v !== null) ((lo = Math.min(lo, v)), (hi = Math.max(hi, v)));
    }
  }
  return [lo, hi];
}

/** ホバーで出す、行のすべての系列の値。 */
function tipRows(ctx: Ctx, f: ChartFigure, values: (number | null)[]): TipRow[] {
  const names = seriesNames(f);
  const rows: TipRow[] = [];
  values.forEach((v, s) => {
    if (v !== null && v !== undefined) rows.push({ label: names[s] ?? "", value: formatValue(v, ctx.locale), token: SERIES[s % 8]! });
  });
  return rows;
}

/** 値がすべて整数か（人数・回数の図。目盛りも整数だけにする・積み上げの合計も整数になる）。 */
function integerValues(f: ChartFigure): boolean {
  return allIntegers(f.rows.flatMap((r) => r.values));
}

/** 行の値が描く範囲の端（積み上げは正と負の合計、それ以外は値そのもの）。 */
function rowExtent(f: ChartFigure, values: (number | null)[]): [number, number] {
  const vs = values.filter((v): v is number => v !== null && v !== undefined);
  if (f.stacked && f.kind === "bar") {
    return [vs.filter((v) => v < 0).reduce((a, v) => a + v, 0), vs.filter((v) => v > 0).reduce((a, v) => a + v, 0)];
  }
  return [Math.min(0, ...vs), Math.max(0, ...vs)];
}

/** 棒・折れ線を描く。凡例・単位の下に、縦向きか横向き（棒だけ）の本体を置き、下端の y を返す。 */
export function layoutChart(ctx: Ctx, f: ChartFigure, y0: number): number {
  const names = seriesNames(f);
  const legend = drawLegend(ctx, names, y0, f.unit ? ctx.labels.unit(f.unit) : undefined);
  let y = legend.y;
  if (f.unit && !legend.aside) {
    ctx.items.push({ t: "text", x: ctx.pad, y: y + 12, text: ctx.labels.unit(f.unit), size: SMALL_SIZE, fill: "muted" });
    y += 18;
  }
  if (f.rows.length === 0) return y;

  const maxLabel = Math.max(...f.rows.map((r) => ctx.measure(r.label, SMALL_SIZE)));
  const { band } = verticalAxis(ctx, f);
  // 縦のままだと横軸の項目名を間引くことになるなら横向きにする。棒が 6 本以下で間引くと、
  // 名前の無い棒が大半になり何の棒か分からない（狭い画面・長い項目名）。7 本以上は、項目名が
  // 区画の 1.6 倍を超えるまでは 1 つおきに間引いて縦のまま描く（従来どおり）
  const crowded = f.rows.length > 6 ? maxLabel > band * 1.6 : maxLabel + 6 > band;
  const horizontal = f.kind === "bar" && (f.horizontal === true || f.rows.length > 14 || crowded);
  return horizontal ? horizontalBars(ctx, f, y) : vertical(ctx, f, y);
}

// ---------------------------------------------------------------- 縦向き（棒・折れ線）

/** 縦向きの目盛りと描画域の左右・1 行の区画の幅（向きの判定と描画で同じ値を使う）。 */
function verticalAxis(ctx: Ctx, f: ChartFigure) {
  const [lo, hi] = extent(f);
  const all = niceTicks(lo, hi, 5, integerValues(f));
  const step = tickStep(all);
  let tMin = all[0]!;
  const tMax = all[all.length - 1]!;
  // 棒は、負の値がわずかなときに軸を 1 目盛り分まるごと伸ばさない（−5 のために −50 まで描かない）。
  // 下の目盛りが値から目盛り半分以上離れているときだけ、値の少し下で切る
  if (f.kind === "bar" && lo < 0 && step !== undefined && lo - tMin > step / 2) tMin = lo - (tMax - lo) * 0.06;
  const ticks = all.filter((t) => t >= tMin - 1e-9);
  const tickLabels = ticks.map((t) => formatTick(t, ctx.locale, step));
  const left = ctx.pad + Math.max(...tickLabels.map((l) => ctx.measure(l, SMALL_SIZE))) + 8;
  const right = ctx.width - ctx.pad;
  return { ticks, tickLabels, tMin, tMax, left, right, band: (right - left) / f.rows.length };
}

/** 縦向きの棒・折れ線（目盛り・横軸のラベル・本体・ホバーの対象）を描き、下端の y を返す。 */
function vertical(ctx: Ctx, f: ChartFigure, top: number): number {
  const S = Math.max(1, f.columns.length - 1);
  const { ticks, tickLabels, tMin, tMax, left, right, band } = verticalAxis(ctx, f);
  const plotTop = top + 6;
  const plotBottom = plotTop + PLOT_HEIGHT;
  const yOf = (v: number) => plotBottom - ((v - tMin) / (tMax - tMin)) * PLOT_HEIGHT;

  // 目盛り線と基線
  ticks.forEach((t, i) => {
    const yy = Math.round(yOf(t)) + 0.5;
    ctx.items.push({ t: "path", d: `M${left},${yy}H${right}`, stroke: t === 0 ? "axis" : "grid", strokeWidth: 1, ...gridDash(f, t) });
    ctx.items.push({ t: "text", x: left - 8, y: yy + 4, text: tickLabels[i]!, size: SMALL_SIZE, fill: "muted", anchor: "end", tabular: true });
  });

  // 横軸のラベル（重なるなら間引く）
  const maxLabel = Math.max(...f.rows.map((r) => ctx.measure(r.label, SMALL_SIZE)));
  const every = Math.max(1, Math.ceil((maxLabel + 6) / band));
  // 間引いたラベルは区画より広いので、両端のラベルは図の外へはみ出さないように内側へ寄せる。
  // 寄せて前のラベルに重なるなら、そのラベルは省く
  let prevRight = -Infinity;
  f.rows.forEach((r, i) => {
    if (i % every !== 0) return;
    const text = fit(r.label, Math.min(band * every - 4, right - ctx.pad), SMALL_SIZE, ctx.measure);
    const half = ctx.measure(text, SMALL_SIZE) / 2;
    const x = Math.min(Math.max(left + band * (i + 0.5), ctx.pad + half), right - half);
    if (x - half < prevRight + 4) return;
    prevRight = x + half;
    ctx.items.push({ t: "text", x, y: plotBottom + 16, text, size: SMALL_SIZE, fill: "muted", anchor: "middle" });
  });

  if (f.kind === "bar") verticalBars(ctx, f, { left, band, yOf, S });
  else lines(ctx, f, { left, band, yOf, S });

  // ホバー: 行（横軸の 1 区画）ごとに、全系列の値を出す。棒はその行以外を薄くし、折れ線は縦線と点で示す
  const footer = f.unit ? ctx.labels.unit(f.unit) : undefined;
  f.rows.forEach((r, i) => {
    const rows = tipRows(ctx, f, r.values);
    if (rows.length === 0) return;
    const x = left + band * (i + 0.5);
    const [lo2, hi2] = rowExtent(f, r.values);
    const line = f.kind === "line";
    const vs = r.values.map((v, s) => [v, s] as const).filter((p): p is readonly [number, number] => p[0] !== null && p[0] !== undefined);
    ctx.targets.push({
      hit: { x: left + band * i, y: plotTop, w: band, h: plotBottom - plotTop },
      keep: line ? [] : [`r${i}`],
      tip: { title: r.label, rows, footer, x, y: line ? Math.min(...vs.map(([v]) => yOf(v))) - 6 : yOf(hi2 > 0 ? hi2 : lo2 < 0 ? 0 : hi2) },
      ...(line ? { guide: { x, y1: plotTop, y2: plotBottom }, points: vs.map(([v, s]) => ({ x, y: yOf(v), token: SERIES[s % 8]! })) } : {}),
    });
  });
  return plotBottom + 24;
}

interface Geo {
  left: number;
  band: number;
  yOf: (v: number) => number;
  S: number;
}

function verticalBars(ctx: Ctx, f: ChartFigure, g: Geo): void {
  const { left, band, yOf, S } = g;
  const zero = yOf(0);
  const stacked = f.stacked === true && S > 1;
  const bw = stacked ? Math.min(MAX_BAR, band * 0.6) : Math.min(MAX_BAR, (band * 0.72 - GAP * (S - 1)) / S);
  const groupW = stacked ? bw : bw * S + GAP * (S - 1);
  const showValues = S === 1 && f.rows.length <= 12;

  f.rows.forEach((r, i) => {
    const gx = left + band * i + (band - groupW) / 2;
    if (stacked) {
      let pos = 0;
      let neg = 0;
      const lastPos = r.values.reduce<number>((k, v, s) => (v !== null && v > 0 ? s : k), -1);
      const lastNeg = r.values.reduce<number>((k, v, s) => (v !== null && v < 0 ? s : k), -1);
      r.values.forEach((v, s) => {
        if (v === null || v === 0) return;
        const from = v > 0 ? pos : neg;
        const to = from + v;
        if (v > 0) pos = to;
        else neg = to;
        const y1 = Math.min(yOf(from), yOf(to));
        const y2 = Math.max(yOf(from), yOf(to));
        const isEnd = v > 0 ? s === lastPos : s === lastNeg;
        // 積み重ねの切れ目に 2px の背景色の隙間
        const h = Math.max(0.5, y2 - y1 - (isEnd ? 0 : GAP));
        const yy = v > 0 ? y2 - h : y1;
        ctx.items.push({ t: "path", d: isEnd ? barPath(gx, yy, bw, h, barRadius(bw), v > 0 ? "top" : "bottom") : `M${gx},${yy}h${bw}v${h}h${-bw}Z`, fill: SERIES[s % 8]!, hint: hint(f, r.label, s, v, ctx), group: `r${i}` });
      });
      return;
    }
    r.values.forEach((v, s) => {
      if (v === null) return;
      const x = gx + s * (bw + GAP);
      const yv = yOf(v);
      const h = Math.max(1, Math.abs(zero - yv));
      ctx.items.push({ t: "path", d: barPath(x, Math.min(zero, yv), bw, h, barRadius(bw), v >= 0 ? "top" : "bottom"), fill: SERIES[s % 8]!, hint: hint(f, r.label, s, v, ctx), group: `r${i}` });
      if (showValues) {
        const text = formatValue(v, ctx.locale);
        if (ctx.measure(text, SMALL_SIZE) <= band - 2) {
          ctx.items.push({ t: "text", x: x + bw / 2, y: v >= 0 ? yv - 5 : yv + 13, text, size: SMALL_SIZE, fill: "ink2", anchor: "middle", tabular: true, group: `r${i}` });
        }
      }
    });
  });
}

function lines(ctx: Ctx, f: ChartFigure, g: Geo): void {
  const { left, band, yOf, S } = g;
  const dots = f.rows.length <= 16;
  for (let s = 0; s < S; s++) {
    const token = SERIES[s % 8]!;
    let d = "";
    let pen = false;
    const pts: [number, number, number, string][] = [];
    f.rows.forEach((r, i) => {
      const v = r.values[s];
      if (v === null || v === undefined) {
        pen = false;
        return;
      }
      const x = +(left + band * (i + 0.5)).toFixed(2);
      const yy = +yOf(v).toFixed(2);
      d += `${pen ? "L" : "M"}${x},${yy}`;
      pen = true;
      pts.push([x, yy, v, r.label]);
    });
    if (d) ctx.items.push({ t: "path", d, stroke: token, strokeWidth: 2 });
    const marked = dots ? pts : pts.slice(-1);
    for (const [x, yy, v, label] of marked) {
      ctx.items.push({ t: "circle", cx: x, cy: yy, r: 4, fill: token, stroke: "surface", strokeWidth: 2, hint: hint(f, label, s, v, ctx) });
    }
  }
  // 1 系列なら終点の値だけ添える
  if (S === 1) {
    const lastRow = [...f.rows].reverse().find((r) => r.values[0] !== null && r.values[0] !== undefined);
    if (lastRow) {
      const i = f.rows.indexOf(lastRow);
      const v = lastRow.values[0]!;
      ctx.items.push({ t: "text", x: left + band * (i + 0.5), y: yOf(v) - 10, text: formatValue(v, ctx.locale), size: SMALL_SIZE, fill: "ink2", anchor: "middle", tabular: true });
    }
  }
}

// ---------------------------------------------------------------- 横向きの棒（行が多い・ラベルが長い）

function horizontalBars(ctx: Ctx, f: ChartFigure, top: number): number {
  const S = Math.max(1, f.columns.length - 1);
  const stacked = f.stacked === true && S > 1;
  const thick = stacked || S === 1 ? 14 : Math.max(6, Math.min(12, 30 / S));
  const rowH = stacked || S === 1 ? 24 : S * (thick + GAP) + 10;
  const [lo, hi] = extent(f);
  const ticks = niceTicks(lo, hi, 4, integerValues(f));
  const tMin = ticks[0]!;
  const tMax = ticks[ticks.length - 1]!;
  const labelW = Math.min(Math.max(...f.rows.map((r) => ctx.measure(r.label, BODY_SIZE))), ctx.width * 0.32);
  const left = ctx.pad + labelW + 8;
  const right = ctx.width - ctx.pad - (S === 1 ? 52 : 8);
  const xOf = (v: number) => left + ((v - tMin) / (tMax - tMin)) * (right - left);
  const zero = xOf(0);
  const plotTop = top + 4;
  const plotBottom = plotTop + rowH * f.rows.length;

  ticks.forEach((t) => {
    const xx = Math.round(xOf(t)) + 0.5;
    ctx.items.push({ t: "path", d: `M${xx},${plotTop}V${plotBottom}`, stroke: t === 0 ? "axis" : "grid", strokeWidth: 1, ...gridDash(f, t) });
    ctx.items.push({ t: "text", x: xx, y: plotBottom + 14, text: formatTick(t, ctx.locale, tickStep(ticks)), size: SMALL_SIZE, fill: "muted", anchor: "middle", tabular: true });
  });

  f.rows.forEach((r, i) => {
    const cy = plotTop + rowH * i + rowH / 2;
    ctx.items.push({ t: "text", x: left - 8, y: cy + 4, text: fit(r.label, labelW, BODY_SIZE, ctx.measure), size: BODY_SIZE, fill: "ink2", anchor: "end" });
    if (stacked) {
      let pos = 0;
      let neg = 0;
      r.values.forEach((v, s) => {
        if (v === null || v === 0) return;
        const from = v > 0 ? pos : neg;
        const to = from + v;
        if (v > 0) pos = to;
        else neg = to;
        const x1 = Math.min(xOf(from), xOf(to));
        const w = Math.max(0.5, Math.abs(xOf(to) - xOf(from)) - GAP);
        ctx.items.push({ t: "rect", x: v > 0 ? x1 : x1 + GAP, y: cy - thick / 2, w, h: thick, fill: SERIES[s % 8]!, hint: hint(f, r.label, s, v, ctx), group: `r${i}` });
      });
      return;
    }
    const groupH = S * thick + (S - 1) * GAP;
    r.values.forEach((v, s) => {
      if (v === null) return;
      const yy = cy - groupH / 2 + s * (thick + GAP);
      const xv = xOf(v);
      const w = Math.max(1, Math.abs(xv - zero));
      ctx.items.push({ t: "path", d: barPath(Math.min(zero, xv), yy, w, thick, 4, v >= 0 ? "right" : "left"), fill: SERIES[s % 8]!, hint: hint(f, r.label, s, v, ctx), group: `r${i}` });
      if (S === 1) {
        ctx.items.push({ t: "text", x: v >= 0 ? xv + 6 : xv - 6, y: cy + 4, text: formatValue(v, ctx.locale), size: SMALL_SIZE, fill: "ink2", anchor: v >= 0 ? "start" : "end", tabular: true, group: `r${i}` });
      }
    });
  });
  // ホバー: 行ごとに全系列の値を出し、その行以外を薄くする
  const footer = f.unit ? ctx.labels.unit(f.unit) : undefined;
  f.rows.forEach((r, i) => {
    const rows = tipRows(ctx, f, r.values);
    if (rows.length === 0) return;
    const [lo2, hi2] = rowExtent(f, r.values);
    const end = hi2 > 0 ? xOf(hi2) : xOf(lo2);
    ctx.targets.push({
      hit: { x: ctx.pad, y: plotTop + rowH * i, w: ctx.width - ctx.pad * 2, h: rowH },
      keep: [`r${i}`],
      tip: { title: r.label, rows, footer, x: (Math.min(zero, end) + Math.max(zero, end)) / 2, y: plotTop + rowH * i + 2 },
    });
  });
  return plotBottom + 24;
}
