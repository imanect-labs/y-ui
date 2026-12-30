/** Shiki のソースの代わり。文言は、このテストのために書いたもの（Shiki の文章は写さない）。 */

import { parseHistoryRule } from "../src/history.js";
import type { ShikiTool } from "../src/prompts.js";

export const WORK_LOG_SRC = String.raw`
const WORK_LOG_TURNS: usize = 3;
const CLIPPED: &str = "…(略)";
impl LogDetail {
    const LATEST: Self = Self {
        max_calls: 4,
        input_chars: 80,
        result_chars: 200,
        total_chars: 4_000,
    };
    const OLDER: Self = Self {
        max_calls: 2,
        input_chars: 20,
        result_chars: 30,
        total_chars: 800,
    };
}
fn lines() {
    let a = format!("- {name} {args} → {outcome}");
    let b = format!("成功: {}", x);
    let c = format!("失敗: {}", x);
    let d = format!("- ほか {} 件の呼び出し（記録の上限で省略）", n);
}
fn work_log() {
    Some(format!("<work_log>\n{WORK_LOG_MARK}\n{body}\n</work_log>\n"))
}
`;
export const GATEWAY_SRC = 'pub const WORK_LOG_MARK: &str = "前の記録";';

export const FAKE_SHIKI: ShikiTool = {
  commit: "test",
  yuiGuide: "# 図の書き方",
  tool: { type: "function", function: { name: "emit_ui", description: "", parameters: {} } },
  history: parseHistoryRule(WORK_LOG_SRC, GATEWAY_SRC),
  csvQueryDescription: "CSV に SQL を実行する",
};
