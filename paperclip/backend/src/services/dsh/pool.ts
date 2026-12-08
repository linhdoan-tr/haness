/**
 * Warm pool of persistent `dsh --profile acp` workers.
 *
 * Instead of spawning (and tsx-transpiling) a fresh dsh process for every model
 * call, the pool keeps a small set of booted ACP workers and leases one per call.
 * Each lease is single-tenant: a worker serves exactly one turn at a time, so the
 * isolation, per-session cwd and cancel semantics of the one-shot path are kept —
 * only the process is reused. Workers are keyed so a worker only ever serves one
 * user (the per-user gateway token lives in its env), and are recycled before that
 * token's TTL. The pool is strictly opt-in (`PAPERCLIP_DSH_POOL`); when disabled the
 * old spawn-per-call path runs unchanged.
 */

import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnDshAcpWorker, type AcpRunResult, type DshAcpWorker, type SpawnWorkerOptions } from "./acp-client.js";

export interface DshPoolRunArgs {
  /** Pooling key — workers are never shared across keys. Typically `${userId}:${model}`. */
  key: string;
  model: string;
  gatewayUrl: string;
  /** Per-user minted gateway token for this call's user. */
  gatewayKey: string;
  gatewayApiKeyEnv?: string;
  /** Combined system + user text (ACP carries one prompt list). */
  text: string;
  /** Absolute workspace dir; empty → the pool's shared scratch dir. */
  cwd: string;
  signal?: AbortSignal;
}

export interface DshPoolOptions {
  /** Max concurrent workers per key (default 2). */
  maxPerKey?: number;
  /** Idle worker is disposed after this long unused (default 5 min). */
  idleMs?: number;
  /** Worker is recycled once older than this; keep below the gateway token TTL (default 30 min). */
  maxAgeMs?: number;
  /** Injectable worker spawner (tests supply a fake). */
  spawn?: (options: SpawnWorkerOptions) => Promise<DshAcpWorker>;
  /** Injectable clock (tests). */
  now?: () => number;
}

interface WorkerRecord {
  worker: DshAcpWorker;
  createdAt: number;
  idleTimer?: ReturnType<typeof setTimeout>;
}

interface KeyState {
  idle: WorkerRecord[];
  total: number;
  // A waiter is resolved either with a reusable worker (direct hand-over) or with
  // null (a freed slot — the waiter retries lease and spawns its own worker).
  waiters: Array<(record: WorkerRecord | null) => void>;
}

function envInt(name: string, fallback: number): number {
  const v = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Is the warm pool enabled? Opt-in via PAPERCLIP_DSH_POOL (1/true/yes/on). */
export function dshPoolEnabled(): boolean {
  const v = (process.env.PAPERCLIP_DSH_POOL ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

export class DshPool {
  private readonly keys = new Map<string, KeyState>();
  private readonly maxPerKey: number;
  private readonly idleMs: number;
  private readonly maxAgeMs: number;
  private readonly spawn: (options: SpawnWorkerOptions) => Promise<DshAcpWorker>;
  private readonly now: () => number;
  private scratchDir: string | undefined;
  private draining = false;

  constructor(options: DshPoolOptions = {}) {
    this.maxPerKey = options.maxPerKey ?? envInt("PAPERCLIP_DSH_POOL_MAX_PER_KEY", 2);
    this.idleMs = options.idleMs ?? envInt("PAPERCLIP_DSH_POOL_IDLE_MS", 5 * 60_000);
    this.maxAgeMs = options.maxAgeMs ?? envInt("PAPERCLIP_DSH_POOL_MAX_AGE_MS", 30 * 60_000);
    this.spawn = options.spawn ?? spawnDshAcpWorker;
    this.now = options.now ?? Date.now;
  }

  private state(key: string): KeyState {
    let s = this.keys.get(key);
    if (!s) {
      s = { idle: [], total: 0, waiters: [] };
      this.keys.set(key, s);
    }
    return s;
  }

  private fresh(record: WorkerRecord): boolean {
    return record.worker.alive() && this.now() - record.createdAt < this.maxAgeMs;
  }

  /** Run one turn on a leased worker, returning the assistant text + stop reason. */
  async run(args: DshPoolRunArgs): Promise<AcpRunResult> {
    if (this.draining) throw new Error("DSH pool is draining");
    const cwd = args.cwd || (await this.scratch());
    const record = await this.lease(args);
    let ok = false;
    try {
      const result = await record.worker.conn.run({ text: args.text, cwd, signal: args.signal });
      ok = true;
      return result;
    } finally {
      await this.release(args.key, record, ok);
    }
  }

  private async lease(args: DshPoolRunArgs): Promise<WorkerRecord> {
    const s = this.state(args.key);
    for (;;) {
      // Reuse a fresh idle worker.
      while (s.idle.length > 0) {
        const record = s.idle.pop()!;
        if (record.idleTimer) clearTimeout(record.idleTimer);
        if (this.fresh(record)) return record;
        s.total--; // stale/dead
        void record.worker.dispose();
      }
      // Spawn a new worker if under the per-key cap.
      if (s.total < this.maxPerKey) {
        s.total++;
        try {
          const worker = await this.spawn({
            model: args.model,
            gatewayUrl: args.gatewayUrl,
            gatewayKey: args.gatewayKey,
            gatewayApiKeyEnv: args.gatewayApiKeyEnv,
          });
          return { worker, createdAt: this.now() };
        } catch (error) {
          s.total--;
          this.wakeOneWaiter(s);
          throw error;
        }
      }
      // At capacity: wait for a release (a reusable worker or a freed slot).
      const handed = await new Promise<WorkerRecord | null>(resolve => s.waiters.push(resolve));
      if (handed) {
        if (handed.idleTimer) clearTimeout(handed.idleTimer);
        if (this.fresh(handed)) return handed;
        s.total--;
        void handed.worker.dispose();
      }
      // null, or a stale hand-over: loop and spawn into the freed slot.
    }
  }

  private async release(key: string, record: WorkerRecord, ok: boolean): Promise<void> {
    const s = this.state(key);
    if (!ok || !this.fresh(record) || this.draining) {
      s.total--;
      await record.worker.dispose();
      this.wakeOneWaiter(s); // freed a slot
      return;
    }
    const waiter = s.waiters.shift();
    if (waiter) {
      waiter(record); // hand the live worker over; it stays counted in total
      return;
    }
    record.idleTimer = setTimeout(() => {
      const index = s.idle.indexOf(record);
      if (index >= 0) {
        s.idle.splice(index, 1);
        s.total--;
        void record.worker.dispose();
      }
    }, this.idleMs);
    record.idleTimer.unref?.();
    s.idle.push(record);
  }

  /** A worker slot opened up: let one waiter retry lease (it will spawn). */
  private wakeOneWaiter(s: KeyState): void {
    const waiter = s.waiters.shift();
    if (waiter) waiter(null);
  }

  /** Dispose every worker and reject outstanding waiters. For shutdown. */
  async drain(): Promise<void> {
    this.draining = true;
    const disposals: Promise<void>[] = [];
    for (const s of this.keys.values()) {
      for (const record of s.idle) {
        if (record.idleTimer) clearTimeout(record.idleTimer);
        disposals.push(record.worker.dispose());
      }
      s.idle = [];
      s.total = 0;
      s.waiters = [];
    }
    this.keys.clear();
    await Promise.allSettled(disposals);
    this.draining = false;
  }

  private async scratch(): Promise<string> {
    if (!this.scratchDir) this.scratchDir = await mkdtemp(path.join(os.tmpdir(), "paperclip-dsh-acp-scratch-"));
    return this.scratchDir;
  }
}

/** Process-wide warm pool, created lazily on first use. */
let singleton: DshPool | undefined;
export function dshPool(): DshPool {
  if (!singleton) singleton = new DshPool();
  return singleton;
}

/** Dispose the process-wide pool, if any (hook for execution shutdown). */
export async function drainDshPool(): Promise<void> {
  if (singleton) await singleton.drain();
}
