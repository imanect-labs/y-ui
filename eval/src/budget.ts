/**
 * 費用の上限。使った金額を台帳（JSONL）に 1 リクエスト 1 行で残し、上限を超えうる呼び出しは送らない。
 *
 * 送る前に「そのリクエストで起こりうる最大の金額」を取り置き、使った額 + 取り置き + 今回分が上限を
 * 超えるなら送らない。台帳は実行をまたいで積み上がるので、再開しても別の run-id にしても上限は 1 つ。
 */

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { ChatFn } from "./arms.js";
import { HttpError, type ChatRequest, type ChatResult } from "./client.js";

/** 単価（USD / 100 万トークン）。 */
export interface Price {
  input: number;
  cachedInput: number;
  output: number;
  /** 単価を確かめた日。 */
  asOf: string;
}

/** 予算・割り当て・上限で実行を止める（結果に残さず、再開時にやり直す）。 */
export class StopRun extends Error {}

export interface LedgerEntry {
  at: string;
  runId: string;
  model: string;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  usd: number;
  /** reported: 提供元が返した金額、computed: トークン × 単価、assumed: 使用量が分からず最大額で数えた。 */
  source: "reported" | "computed" | "assumed";
}

export function costOf(price: Price, u: NonNullable<ChatResult["usage"]>): number {
  const cached = Math.min(u.cachedTokens ?? 0, u.promptTokens);
  return ((u.promptTokens - cached) * price.input + cached * price.cachedInput + u.completionTokens * price.output) / 1e6;
}

/**
 * 1 リクエストで起こりうる最大の金額。入力は UTF-8 のバイト数で見積もる（1 トークンは 1 バイト以上なので、
 * どのトークナイザーでも下回らない）。会話の枠の分として 1,000 トークンを足す。
 */
export function worstCase(price: Price, req: ChatRequest, maxTokens: number): number {
  const bytes = Buffer.byteLength(JSON.stringify({ m: req.messages, t: req.tools ?? [] }), "utf8");
  return ((bytes + 1000) * Math.max(price.input, price.cachedInput) + maxTokens * price.output) / 1e6;
}

export function readLedger(path: string): LedgerEntry[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as LedgerEntry);
}

export class Budget {
  spent: number;
  private reserved = 0;
  /** 見込みの最大額を超えて課金された（単価か提供元が、思っていたものと違う）。 */
  private overcharged: string | null = null;
  private waiters: (() => void)[] = [];
  private readonly lockPath: string;

  constructor(
    readonly limitUsd: number,
    readonly path: string,
  ) {
    if (!(limitUsd > 0)) throw new Error("--budget-usd には 0 より大きい金額を指定してください");
    mkdirSync(dirname(path), { recursive: true });
    this.lockPath = `${path}.lock`;
    this.lock();
    this.spent = readLedger(path).reduce((s, e) => s + e.usd, 0);
  }

  /** 同じ台帳を 2 つの実行が同時に使うと、互いの取り置きが見えずに上限を超えうるので、1 つに限る。 */
  private lock(): void {
    if (existsSync(this.lockPath)) {
      const pid = Number(readFileSync(this.lockPath, "utf8"));
      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch {
        // 落ちた実行が残した印は消してよい
      }
      if (alive) throw new Error(`台帳 ${this.path} は別の実行（pid ${pid}）が使っています`);
      rmSync(this.lockPath, { force: true });
    }
    const fd = openSync(this.lockPath, "wx");
    writeSync(fd, String(process.pid));
    closeSync(fd);
  }

  close(): void {
    rmSync(this.lockPath, { force: true });
  }

  private async reserve(usd: number): Promise<void> {
    if (this.overcharged) throw new StopRun(this.overcharged);
    while (this.spent + this.reserved + usd > this.limitUsd) {
      // 送信中のものが終われば取り置きが実額に縮むので、それを待つ。何も無ければ上限。
      if (this.reserved <= 1e-12) {
        throw new StopRun(`費用の上限 $${this.limitUsd} に達しました（使った額 $${this.spent.toFixed(4)}、次の 1 件は最大 $${usd.toFixed(4)}）`);
      }
      await new Promise<void>((r) => this.waiters.push(r));
      if (this.overcharged) throw new StopRun(this.overcharged);
    }
    this.reserved += usd;
  }

  private settle(reservedUsd: number, entry: LedgerEntry | null): void {
    this.reserved = Math.max(0, this.reserved - reservedUsd);
    if (entry) {
      this.spent += entry.usd;
      if (entry.usd > reservedUsd * 1.0001) this.overcharged = `${entry.model} の 1 件が $${entry.usd.toFixed(4)} で、見込みの最大額 $${reservedUsd.toFixed(4)} を超えました。models.json の単価を確かめてください`;
      appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    }
    for (const w of this.waiters.splice(0)) w();
  }

  /** 呼び出しを、取り置き → 送信 → 実額の記録 で包む。 */
  wrap(fn: ChatFn, o: { runId: string; model: string; price: Price; maxTokens: number }): ChatFn {
    return async (req, figureReady) => {
      const max = worstCase(o.price, req, o.maxTokens);
      await this.reserve(max);
      const base = { at: new Date().toISOString(), runId: o.runId, model: o.model };
      const assumed: LedgerEntry = { ...base, promptTokens: 0, cachedTokens: 0, completionTokens: 0, reasoningTokens: 0, usd: max, source: "assumed" };
      let r: ChatResult;
      try {
        r = await fn(req, figureReady);
      } catch (e) {
        // 4xx は生成の前に断られたもの。それ以外（途中で切れた・時間切れ）は課金されたかもしれないので最大額で数える。
        const refused = e instanceof HttpError && e.status >= 400 && e.status < 500 && !e.midStream;
        this.settle(max, refused || e instanceof StopRun ? null : assumed);
        throw e;
      }
      const u = r.usage;
      this.settle(
        max,
        u
          ? {
              ...base,
              promptTokens: u.promptTokens,
              cachedTokens: u.cachedTokens ?? 0,
              completionTokens: u.completionTokens,
              reasoningTokens: u.reasoningTokens ?? 0,
              usd: u.costUsd ? u.costUsd : costOf(o.price, u),
              source: u.costUsd ? "reported" : "computed",
            }
          : assumed,
      );
      return r;
    };
  }
}
