/**
 * Claude API（Messages API、`/v1/messages`）をストリーミングで呼ぶ。
 *
 * 要求の形は Shiki の Claude API の呼び出しに合わせる: 道具の結果は user の `tool_result`、
 * 思考のブロックは次の往復に送り返さない、temperature などは送らない、キャッシュの指定は付けない。
 * 終わり方は Chat Completions と同じ名前に揃える（`stop` / `tool_calls` / `length`）。
 */

import { HttpError, type ChatMessage, type ChatRequest, type ChatResult, type Endpoint } from "./client.js";

const API_VERSION = "2023-06-01";

type Block = Record<string, unknown>;

/** OpenAI 形式のメッセージを system と messages に写す。続く道具の結果は 1 つの user メッセージにまとめる。 */
export function toAnthropicMessages(messages: ChatMessage[]): { system?: string; messages: { role: "user" | "assistant"; content: Block[] }[] } {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content ?? "")
    .join("\n\n");
  const out: { role: "user" | "assistant"; content: Block[] }[] = [];
  let prev: ChatMessage["role"] | undefined;
  for (const m of messages) {
    if (m.role === "system") continue;
    const content: Block[] = [];
    if (m.role === "tool") content.push({ type: "tool_result", tool_use_id: m.tool_call_id ?? "", content: m.content ?? "" });
    else {
      if (m.content) content.push({ type: "text", text: m.content });
      for (const c of m.tool_calls ?? []) content.push({ type: "tool_use", id: c.id, name: c.function.name, input: parseInput(c.function.arguments) });
    }
    if (m.role === "tool" && prev === "tool") out.at(-1)!.content.push(...content);
    else out.push({ role: m.role === "assistant" ? "assistant" : "user", content });
    prev = m.role;
  }
  return system ? { system, messages: out } : { messages: out };
}

/** 道具の引数は物で送る決まり。途中で切れて JSON にならない引数は空にする（結果の側で誤りを返している）。 */
function parseInput(args: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(args || "{}");
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function buildAnthropicBody(ep: Endpoint, req: ChatRequest): Record<string, unknown> {
  const body: Record<string, unknown> = { model: ep.model, max_tokens: ep.maxTokens, stream: true, ...toAnthropicMessages(req.messages), ...ep.extraBody };
  if (req.tools) body.tools = req.tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
  if (req.toolChoice) body.tool_choice = req.toolChoice === "auto" ? { type: "auto" } : { type: "tool", name: req.toolChoice.function.name };
  return body;
}

interface Usage {
  input_tokens?: number | null;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  output_tokens_details?: { thinking_tokens?: number } | null;
}

interface AnthropicEvent {
  type?: string;
  index?: number;
  message?: { usage?: Usage };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string | null };
  usage?: Usage;
  error?: { type?: string; message?: string };
}

const FINISH: Record<string, string> = { end_turn: "stop", stop_sequence: "stop", tool_use: "tool_calls", max_tokens: "length" };

export async function chatAnthropic(ep: Endpoint, req: ChatRequest, figureReady?: (text: string) => boolean): Promise<ChatResult> {
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ep.timeoutMs);
  try {
    const res = await fetch(`${ep.baseUrl.replace(/\/$/, "")}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "anthropic-version": API_VERSION, ...(ep.apiKey ? { "x-api-key": ep.apiKey } : {}), ...(ep.headers ?? {}) },
      body: JSON.stringify(buildAnthropicBody(ep, req)),
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new HttpError(res.status, await res.text());

    const out: ChatResult = { text: "", toolCalls: [], totalMs: 0 };
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    const usage: Usage = {};
    let stopped = false;
    const onEvent = (ev: AnthropicEvent) => {
      if (ev.type === "error") throw new HttpError(500, JSON.stringify(ev.error ?? ev), true);
      if (ev.type === "message_start") Object.assign(usage, ev.message?.usage);
      if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
        calls.set(ev.index ?? 0, { id: ev.content_block.id ?? "", name: ev.content_block.name ?? "", arguments: "" });
      }
      if (ev.type === "content_block_delta" && ev.delta?.type === "input_json_delta") {
        const c = calls.get(ev.index ?? 0);
        if (c) c.arguments += ev.delta.partial_json ?? "";
      }
      if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
        if (out.ttftMs === undefined) out.ttftMs = performance.now() - started;
        out.text += ev.delta.text;
        if (figureReady && out.firstFigureMs === undefined && ev.delta.text.includes("\n") && figureReady(out.text)) out.firstFigureMs = performance.now() - started;
      }
      if (ev.type === "message_delta") {
        // 使用量は累計で届く。後から来た値で上書きする
        for (const [k, v] of Object.entries(ev.usage ?? {})) if (v !== null) (usage as Record<string, unknown>)[k] = v;
        if (ev.delta?.stop_reason) out.finishReason = FINISH[ev.delta.stop_reason] ?? ev.delta.stop_reason;
      }
      if (ev.type === "message_stop") stopped = true;
    };

    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        // 1 つのイベントの data は 1 行で届く
        if (line.startsWith("data:")) onEvent(JSON.parse(line.slice(5)) as AnthropicEvent);
      }
    }
    if (!stopped || out.finishReason === undefined) throw new HttpError(502, "stream ended without message_stop", true);
    out.toolCalls = [...calls.values()].map((c) => ({ ...c, arguments: c.arguments || "{}" }));
    if (usage.input_tokens != null && usage.output_tokens !== undefined) {
      // input_tokens はキャッシュの分を含まない。ほかの API と同じく、全部の入力に揃える
      const cached = usage.cache_read_input_tokens ?? 0;
      out.usage = { promptTokens: usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0), completionTokens: usage.output_tokens, cachedTokens: cached };
      const thinking = usage.output_tokens_details?.thinking_tokens;
      if (thinking !== undefined) out.usage.reasoningTokens = thinking;
    }
    out.totalMs = performance.now() - started;
    if (figureReady && out.firstFigureMs === undefined && figureReady(out.text)) out.firstFigureMs = out.totalMs;
    return out;
  } finally {
    clearTimeout(timer);
  }
}
