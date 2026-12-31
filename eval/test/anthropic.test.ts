import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { buildAnthropicBody, chatAnthropic, toAnthropicMessages } from "../src/anthropic.js";
import { HttpError, type Endpoint } from "../src/client.js";

const ep: Endpoint = { api: "anthropic", baseUrl: "http://x/v1", model: "m", extraBody: { output_config: { effort: "low" } }, maxTokensParam: "max_tokens", maxTokens: 100, timeoutMs: 5000 };
const call = (id: string) => ({ id, type: "function" as const, function: { name: "t", arguments: '{"a":1}' } });

describe("Claude API の入力", () => {
  it("道具の往復を tool_use と、1 つにまとめた tool_result に写す", () => {
    expect(
      toAnthropicMessages([
        { role: "system", content: "決まり" },
        { role: "user", content: "質問" },
        { role: "assistant", content: null, tool_calls: [call("1"), call("2")] },
        { role: "tool", tool_call_id: "1", content: "甲" },
        { role: "tool", tool_call_id: "2", content: "乙" },
      ]),
    ).toEqual({
      system: "決まり",
      messages: [
        { role: "user", content: [{ type: "text", text: "質問" }] },
        { role: "assistant", content: [{ type: "tool_use", id: "1", name: "t", input: { a: 1 } }, { type: "tool_use", id: "2", name: "t", input: { a: 1 } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "甲" }, { type: "tool_result", tool_use_id: "2", content: "乙" }] },
      ],
    });
  });

  it("本文: 道具は input_schema、effort はそのまま", () => {
    const body = buildAnthropicBody(ep, { messages: [{ role: "user", content: "q" }], tools: [{ type: "function", function: { name: "t", description: "d", parameters: { type: "object" } } }] });
    expect(body).toMatchObject({ max_tokens: 100, stream: true, output_config: { effort: "low" }, tools: [{ name: "t", description: "d", input_schema: { type: "object" } }] });
  });
});

describe("Claude API のストリーム", () => {
  const serve = async (events: unknown[], status = 200) => {
    let headers: IncomingHttpHeaders = {};
    const server = createServer((q, res) => {
      headers = q.headers;
      res.writeHead(status, { "content-type": "text/event-stream" });
      for (const e of events) res.write(`event: x\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const r = await chatAnthropic({ ...ep, apiKey: "k", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }, { messages: [{ role: "user", content: "q" }] }).catch((e: unknown) => e);
      return { r, headers };
    } finally {
      server.close();
    }
  };
  const start = { type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 30, cache_creation_input_tokens: 5 } } };

  it("本文・道具・使用量を集め、思考は本文に入れない", async () => {
    const { r, headers } = await serve([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "考え中" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "確認します。" } },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "c1", name: "ui_reference" } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"kinds":' } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '["bar"]}' } },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40, output_tokens_details: { thinking_tokens: 12 } } },
      { type: "message_stop" },
    ]);
    expect(r).toMatchObject({ text: "確認します。", finishReason: "tool_calls", toolCalls: [{ id: "c1", name: "ui_reference", arguments: '{"kinds":["bar"]}' }], usage: { promptTokens: 45, cachedTokens: 30, completionTokens: 40, reasoningTokens: 12 } });
    expect(headers).toMatchObject({ "x-api-key": "k", "anthropic-version": "2023-06-01" });
  });

  it("途中で切れた・途中で誤りが来た応答は、課金されたかもしれない失敗として投げる", async () => {
    for (const events of [[start], [start, { type: "error", error: { type: "overloaded_error" } }]]) {
      const { r } = await serve(events);
      expect(r).toBeInstanceOf(HttpError);
      expect(r).toMatchObject({ midStream: true });
    }
    expect((await serve([], 401)).r).toMatchObject({ status: 401, midStream: false });
  });
});
