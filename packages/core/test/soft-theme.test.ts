/**
 * デフォルトコンポーネントの「やわらか」の見た目（凡例のチップ・棒・注意書き）の約束ごと。
 * - 文字の横に色の点を置かない（凡例・円グラフの凡例・注意書きと SWOT の箇条書き）
 * - 系列の文字色は、系列色の淡い地の上で本文の大きさの文字が読める（4.5:1 以上）
 * - 棒グラフは、わずかな負の値のために軸を 1 目盛り分まるごと伸ばさない
 */
import { describe, expect, it } from "vitest";
import { parseBlock } from "../src/index.js";
import { layout } from "../src/svg.js";
import { DARK, LIGHT, SERIES, SERIES_INK, WASH_OPACITY, inkOf, type Palette } from "../src/render/theme.js";

const fig = (src: string) => parseBlock(src, { final: true }).figure!;

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const over = (fg: number[], bg: number[], a: number) => fg.map((v, i) => v * a + bg[i]! * (1 - a));
const lum = (c: number[]) => {
  const l = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
};
const contrast = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe("系列の文字色", () => {
  it.each([
    ["明", LIGHT],
    ["暗", DARK],
  ] as [string, Palette][])("%s: 系列色の淡い地・背景のどちらの上でも 4.5:1 以上", (_, p) => {
    SERIES.forEach((s, i) => {
      const ink = rgb(p[SERIES_INK[i]!]);
      const wash = over(rgb(p[s]), rgb(p.surface), WASH_OPACITY);
      expect(contrast(ink, wash), `${s} の地`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, rgb(p.surface)), `${s} の背景`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("系列色から文字色を引ける（系列色以外はそのまま）", () => {
    expect(inkOf("s3")).toBe("s3Ink");
    expect(inkOf("ink2")).toBe("ink2");
  });
});

describe("凡例", () => {
  const src = "bar 売上と利益\nunit: 百万円\n四半期 | 売上 | 利益\nQ1 | 120 | 30\nQ2 | 150 | -5";

  it("色の点や線の印を置かず、系列色の淡い地のチップに系列の文字色で名前を書く", () => {
    const items = layout(fig(src), { width: 560 }).items;
    expect(items.some((it) => it.t === "circle")).toBe(false);
    const chips = items.filter((it) => it.t === "rect" && it.opacity === WASH_OPACITY);
    expect(chips.map((c) => c.t === "rect" && c.fill)).toEqual(["s1", "s2"]);
    const names = items.filter((it) => it.t === "text" && (it.text === "売上" || it.text === "利益"));
    expect(names.map((t) => t.t === "text" && t.fill)).toEqual(["s1Ink", "s2Ink"]);
  });

  it("単位は凡例の行に収まれば右端に置き、別の行にしない", () => {
    const items = layout(fig(src), { width: 560 }).items;
    const unit = items.find((it) => it.t === "text" && it.text === "単位: 百万円");
    expect(unit && unit.t === "text" && unit.anchor).toBe("end");
  });

  it("系列が多く 1 行に収まらなければ折り返し、単位は凡例の下に置く", () => {
    const many = "bar 地域別\nunit: 件\n期 | 東京都 | 大阪府 | 愛知県 | 福岡県 | 北海道 | 宮城県 | 広島県 | 京都府\n上期 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8";
    const items = layout(fig(many), { width: 320 }).items;
    const chips = items.filter((it) => it.t === "rect" && it.opacity === WASH_OPACITY);
    expect(new Set(chips.map((c) => c.t === "rect" && c.y)).size).toBeGreaterThan(1);
    const unit = items.find((it) => it.t === "text" && it.text === "単位: 件");
    expect(unit && unit.t === "text" && unit.anchor).toBeUndefined();
  });
});

describe("棒グラフ", () => {
  const ticks = (src: string) =>
    layout(fig(src), { width: 560 })
      .items.filter((it) => it.t === "text" && it.anchor === "end" && it.tabular)
      .map((it) => (it.t === "text" ? it.text : ""));

  it("わずかな負の値のために軸を 1 目盛り分伸ばさない（−5 で −50 の目盛りを出さない）", () => {
    const t = ticks("bar 損益\n期 | 売上 | 利益\nQ1 | 120 | 30\nQ2 | 150 | -5\nQ4 | 210 | 44");
    expect(t[0]).toBe("0");
    expect(t).not.toContain("-50");
  });

  it("負の値が目盛りに届くほど大きければ、その目盛りは残す", () => {
    expect(ticks("bar 損益\n部門 | 前期 | 今期\nA | 40 | -35\nB | -12 | 8")[0]).toBe("-40");
  });

  it("目盛り線は破線にしない（折れ線は破線のまま）", () => {
    const dashed = (src: string) => layout(fig(src), { width: 560 }).items.some((it) => it.t === "path" && it.dash);
    expect(dashed("bar 売上\n月 | 売上\n1月 | 30\n2月 | 45")).toBe(false);
    expect(dashed("line 売上\n月 | 売上\n1月 | 30\n2月 | 45")).toBe(true);
  });
});

describe("注意書き", () => {
  it("枠線の無い種類の色の淡い面に置き、箇条書きの行頭は点ではなくダッシュ", () => {
    const items = layout(fig("callout warning 申請の締め切り\n本文\n- 一つ目\n- 二つ目"), { width: 560 }).items;
    const panel = items.find((it) => it.t === "rect");
    expect(panel && panel.t === "rect" && [panel.fill, panel.stroke, panel.opacity]).toEqual(["s6", undefined, WASH_OPACITY]);
    // 円は種類の印（!）の 1 つだけ
    expect(items.filter((it) => it.t === "circle")).toHaveLength(1);
    expect(items.filter((it) => it.t === "text" && it.text === "–")).toHaveLength(2);
  });
});

describe("円グラフの凡例と SWOT", () => {
  const pieSrc = "pie 事業別の売上\n事業 | 売上\nクラウド | 145\n保守 | 98\nオンプレミス | 52";

  it("円グラフの凡例は点を使わず、項目名を扇の色の淡いチップに載せる", () => {
    const items = layout(fig(pieSrc), { width: 560 }).items;
    expect(items.filter((it) => it.t === "circle")).toHaveLength(0);
    const chips = items.filter((it) => it.t === "rect" && it.opacity === WASH_OPACITY);
    expect(chips.map((c) => c.t === "rect" && c.fill)).toEqual(["s1", "s2", "s3"]);
    const names = items.filter((it) => it.t === "text" && ["クラウド", "保守", "オンプレミス"].includes(it.text));
    expect(names.map((t) => t.t === "text" && [t.fill, t.anchor])).toEqual([
      ["s1Ink", "middle"],
      ["s2Ink", "middle"],
      ["s3Ink", "middle"],
    ]);
  });

  it("狭い幅（凡例が下）でも点を使わない", () => {
    const items = layout(fig(pieSrc), { width: 320 }).items;
    expect(items.filter((it) => it.t === "circle")).toHaveLength(0);
    expect(items.filter((it) => it.t === "rect" && it.opacity === WASH_OPACITY)).toHaveLength(3);
  });

  it("9 項目目以降の灰色のチップは、文字を ink2 で書く（明るい表示でも 4.5:1 以上）", () => {
    const rows = Array.from({ length: 10 }, (_, i) => `項目${i + 1} | ${10 - i}`).join("\n");
    const items = layout(fig(`pie 内訳\n項目 | 値\n${rows}`), { width: 560 }).items;
    const t9 = items.find((it) => it.t === "text" && it.text === "項目9");
    expect(t9 && t9.t === "text" && t9.fill).toBe("ink2");
    [LIGHT, DARK].forEach((p) => {
      const wash = over(rgb(p.muted), rgb(p.surface), WASH_OPACITY);
      expect(contrast(rgb(p.ink2), wash)).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("SWOT の項目の行頭は点ではなく「–」", () => {
    const items = layout(fig("swot 自社製品\n強み:\n- 検索\n- 動作\n弱み:\n- 知名度\n機会:\n- 普及\n脅威:\n- 競争"), { width: 560 }).items;
    expect(items.filter((it) => it.t === "circle")).toHaveLength(0);
    expect(items.filter((it) => it.t === "text" && it.text === "–")).toHaveLength(5);
  });
});
