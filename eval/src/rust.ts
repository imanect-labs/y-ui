/** Shiki の Rust のソースから、評価に使う文言を読む。 */

/**
 * Rust の文字列リテラルを読む（`\` + 改行 + 字下げの継続、`\"` `\n` `\\`）。
 * Shiki のプロンプトを Yui リポジトリに複製しないため、評価のたびに Shiki のソースから読む。
 */
export function readRustString(src: string, from: number): string {
  const start = src.indexOf('"', from);
  let out = "";
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '"') return out;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = src[i + 1];
    if (next === "\n") {
      i++;
      while (src[i + 1] === " " || src[i + 1] === "\t") i++;
    } else if (next === "n") {
      out += "\n";
      i++;
    } else {
      out += next ?? "";
      i++;
    }
  }
  throw new Error("文字列リテラルが閉じていません");
}
