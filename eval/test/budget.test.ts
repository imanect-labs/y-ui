import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChatFn } from "../src/arms.js";
import { Budget, costOf, readLedger, StopRun, worstCase, type Price } from "../src/budget.js";
import { HttpError, type ChatResult } from "../src/client.js";
import { loadModels, readResults, run, type RunConfig } from "../src/run.js";
import { loadTasks } from "../src/tasks/index.js";
import { FAKE_SHIKI } from "./fake-shiki.js";

const price: Price = { input: 1, cachedInput: 0.1, output: 10, asOf: "2026-01-01" };
const req = { messages: [{ role: "user" as const, content: "質問" }] };
const MAX = worstCase(price, req, 1000);
const reply = (usage?: ChatResult["usage"]): ChatResult => ({ text: "", toolCalls: [], totalMs: 1, ...(usage ? { usage } : {}) });
const o = { runId: "r", model: "m", price, maxTokens: 1000 };

let dir: string;
let ledger: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "yui-budget-"));
  ledger = join(dir, "ledger.jsonl");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("費用の上限", () => {
  it("キャッシュから読んだ入力は安い単価で数える", () => {
    expect(costOf(price, { promptTokens: 1000, cachedTokens: 400, completionTokens: 50 })).toBeCloseTo((600 + 40 + 500) / 1e6, 12);
  });

  it("最大額は、日本語でもトークン数が下回らないようにバイト数で見る", () => {
    expect(worstCase(price, { messages: [{ role: "user", content: "あ".repeat(1000) }] }, 0)).toBeGreaterThan(3000 / 1e6);
  });

  it("上限を超えうる呼び出しは送らない。並行に送っても超えない", async () => {
    const limit = MAX * 3.5;
    const b = new Budget(limit, ledger);
    let sent = 0;
    // 毎回、起こりうる最大額を使う提供元
    const call = b.wrap(async () => {
      sent++;
      await new Promise((r) => setTimeout(r, 2));
      return reply({ promptTokens: 0, completionTokens: 0, costUsd: MAX });
    }, o);
    const rs = await Promise.allSettled(Array.from({ length: 10 }, () => call(req)));
    expect(sent).toBe(3);
    expect(rs.filter((r) => r.status === "rejected" && r.reason instanceof StopRun)).toHaveLength(7);
    expect(b.spent).toBeLessThanOrEqual(limit);
    b.close();
  });

  it("取り置きが実額に縮めば、待っていた呼び出しを送る", async () => {
    const b = new Budget(MAX * 1.5, ledger);
    const call = b.wrap(async () => reply({ promptTokens: 1, completionTokens: 1 }), o);
    await Promise.all(Array.from({ length: 8 }, () => call(req)));
    expect(readLedger(ledger)).toHaveLength(8);
    expect(b.spent).toBeCloseTo((8 * 11) / 1e6, 12);
    b.close();
  });

  it("台帳は実行をまたいで積み上がる", async () => {
    const first = new Budget(MAX * 1.5, ledger);
    await first.wrap(async () => reply({ promptTokens: 0, completionTokens: 0, costUsd: MAX }), o)(req);
    first.close();
    const second = new Budget(MAX * 1.5, ledger);
    let sent = 0;
    await expect(second.wrap(async () => (sent++, reply()), { ...o, runId: "別の実行" })(req)).rejects.toThrow(StopRun);
    expect(sent).toBe(0);
    second.close();
  });

  it("同じ台帳を 2 つの実行で同時に使わせない。落ちた実行の印は消す", () => {
    const a = new Budget(1, ledger);
    expect(() => new Budget(1, ledger)).toThrow("別の実行");
    a.close();
    writeFileSync(`${ledger}.lock`, "999999999");
    const b = new Budget(1, ledger);
    b.close();
    expect(existsSync(`${ledger}.lock`)).toBe(false);
  });

  it("見込みの最大額を超えて課金されたら、次からは送らない", async () => {
    const b = new Budget(1, ledger);
    const call = b.wrap(async () => reply({ promptTokens: 0, completionTokens: 0, costUsd: MAX * 2 }), o);
    await call(req);
    await expect(call(req)).rejects.toThrow("単価を確かめて");
    expect(readLedger(ledger)).toHaveLength(1);
    b.close();
  });

  it("使用量が分からないとき・途中で切れたときは最大額、生成前に断られたら 0 円", async () => {
    const b = new Budget(1, ledger);
    const fail = (e: Error): ChatFn => async () => Promise.reject(e);
    await b.wrap(async () => reply(), o)(req);
    await expect(b.wrap(fail(new HttpError(500, "")), o)(req)).rejects.toThrow();
    await expect(b.wrap(fail(new HttpError(429, "", true)), o)(req)).rejects.toThrow();
    await expect(b.wrap(fail(new HttpError(429, "")), o)(req)).rejects.toThrow();
    expect(readLedger(ledger).map((e) => e.source)).toEqual(["assumed", "assumed", "assumed"]);
    expect(b.spent).toBeCloseTo(MAX * 3, 12);
    b.close();
  });

  it("提供元が返した金額を優先し、無ければ単価から計算する", async () => {
    const b = new Budget(1, ledger);
    await b.wrap(async () => reply({ promptTokens: 100, completionTokens: 0, costUsd: 0.0002 }), o)(req);
    await b.wrap(async () => reply({ promptTokens: 100, completionTokens: 0, costUsd: 0 }), o)(req);
    expect(readLedger(ledger).map((e) => [e.source, e.usd])).toEqual([["reported", 0.0002], ["computed", 0.0001]]);
    b.close();
  });
});

describe("実行（偽のサーバ）", () => {
  let server: Server;
  let bodies: Record<string, unknown>[] = [];
  let status = 200;
  const env = { ...process.env };
  beforeAll(async () => {
    server = createServer((q, res) => {
      let body = "";
      q.on("data", (c) => (body += c));
      q.on("end", () => {
        bodies.push(JSON.parse(body));
        if (status !== 200) return void res.writeHead(status).end("{}");
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (x: unknown) => res.write(`data: ${JSON.stringify(x)}\n\n`);
        send({ provider: "偽の提供元", choices: [{ delta: { content: "図は不要です。" }, finish_reason: "stop" }] });
        send({ choices: [], usage: { prompt_tokens: 3000, completion_tokens: 40, cost: 0.001, prompt_tokens_details: { cached_tokens: 1000 } } });
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    process.env.OPENROUTER_API_KEY = "dummy-for-test";
  });
  afterAll(async () => {
    process.env = env;
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => {
    bodies = [];
    status = 200;
  });

  const cfg = (extra: Partial<RunConfig> = {}): RunConfig => ({
    runId: "t",
    outDir: join(dir, "out"),
    models: ["or-luna", "or-mistral-nano"],
    efforts: ["low"],
    arms: ["I"],
    seeds: 1,
    tasks: loadTasks().filter((t) => t.category === "bar").slice(0, 6),
    concurrency: 2,
    shiki: FAKE_SHIKI,
    mock: false,
    budget: { limitUsd: 1, ledger },
    ...extra,
  });
  const quiet = () => {};

  it("単価のあるモデルは、上限を決めないと回せない", async () => {
    const { budget: _, ...rest } = cfg();
    await expect(run(rest, quiet)).rejects.toThrow("--budget-usd");
    expect(bodies).toHaveLength(0);
  });

  it("使用量・金額・提供元を記録し、鍵はどのファイルにも残さない", async () => {
    await run(cfg(), quiet);
    const recs = readResults(join(dir, "out"));
    expect(recs).toHaveLength(12);
    expect(recs[0]!.outcome).toMatchObject({ turns: 1, usage: { promptTokens: 3000, cachedTokens: 1000, completionTokens: 40 }, providers: ["偽の提供元"], history: { body: 7, latestLog: 0 } });
    expect(recs[0]!.failure).toEqual({ primary: "no_figure", all: ["no_figure"] });
    // 同じ課題が全モデルで揃う順に送る
    expect(bodies.slice(0, 2).map((b) => b.model).sort()).toEqual(["mistralai/mistral-5-nano", "openai/gpt-6-luna"]);
    expect(bodies[0]).toMatchObject({ provider: { allow_fallbacks: false, require_parameters: true }, reasoning: { effort: "low" }, max_tokens: 8192 });
    const mine = readLedger(join(dir, "out/ledger.jsonl"));
    expect(mine.reduce((s, e) => s + e.usd, 0)).toBeCloseTo(12 * 0.001, 10);
    for (const f of ["out/config.json", "out/results.jsonl", "out/ledger.jsonl", "ledger.jsonl"]) expect(readFileSync(join(dir, f), "utf8")).not.toContain("dummy-for-test");
  });

  it("上限に達したら止まり、上限を上げて同じ run-id で続きから再開できる", async () => {
    const logs: string[] = [];
    await run(cfg({ budget: { limitUsd: 0.007, ledger } }), (m) => logs.push(m));
    const sent = bodies.length;
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThan(12);
    expect(readLedger(ledger).reduce((s, e) => s + e.usd, 0)).toBeLessThanOrEqual(0.007);
    expect(logs.join("\n")).toContain("費用の上限");
    await run(cfg(), quiet);
    expect(bodies).toHaveLength(12);
    expect(readResults(join(dir, "out")).filter((r) => r.ok)).toHaveLength(12);
  });

  it("残高切れ（402）はすぐ止める", async () => {
    status = 402;
    await run(cfg({ concurrency: 1 }), quiet);
    expect(bodies).toHaveLength(1);
    expect(readResults(join(dir, "out"))).toHaveLength(0);
  });

  it("課題や説明が変わったら、同じ出力先には続けない", async () => {
    await run(cfg({ mock: true }), quiet);
    await expect(run(cfg({ mock: true, shiki: { ...FAKE_SHIKI, yuiGuide: "別の説明" } }), quiet)).rejects.toThrow("guide");
    await expect(run(cfg({ mock: true, tasks: loadTasks().slice(0, 2) }), quiet)).rejects.toThrow("tasks");
  });
});

describe("models.json", () => {
  it("OpenRouter のモデルは、提供元を 1 つに固定し、単価の上限が見積もりの単価と同じ", () => {
    const or = Object.entries(loadModels()).filter(([k]) => k.startsWith("or-"));
    expect(or).toHaveLength(6);
    for (const [name, m] of or) {
      const p = m.body!.provider as { only: string[]; allow_fallbacks: boolean; max_price: unknown };
      expect(p.only, name).toHaveLength(1);
      expect(p.allow_fallbacks, name).toBe(false);
      expect(p.max_price, name).toEqual({ prompt: m.price!.input, completion: m.price!.output });
    }
  });
});
