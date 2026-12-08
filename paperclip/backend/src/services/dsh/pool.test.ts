import { describe, expect, it, vi } from "vitest";
import { DshPool } from "./pool.js";
import type { DshAcpWorker, SpawnWorkerOptions } from "./acp-client.js";

/** A controllable fake worker. `run` resolves when `release()` is called (or immediately). */
function makeFakeWorker(spy: {
  spawns: SpawnWorkerOptions[];
  runs: { text: string; cwd: string; aborted: boolean }[];
}) {
  let alive = true;
  let manualRelease: (() => void) | undefined;
  const worker: DshAcpWorker & { kill: () => void; releaseRun: () => void } = {
    conn: {
      initialize: () => Promise.resolve(),
      async run({ text, cwd, signal }) {
        spy.runs.push({ text, cwd, aborted: !!signal?.aborted });
        if (manualRelease) await new Promise<void>(resolve => { manualRelease = resolve; });
        return { content: `echo:${text}`, stopReason: "end_turn" };
      },
      dispose: () => Promise.resolve(),
    },
    alive: () => alive,
    dispose: vi.fn(async () => { alive = false; }),
    kill: () => { alive = false; },
    releaseRun: () => manualRelease?.(),
  };
  return worker;
}

function poolWith(opts: {
  spawns: SpawnWorkerOptions[];
  runs: { text: string; cwd: string; aborted: boolean }[];
  workers?: ReturnType<typeof makeFakeWorker>[];
  now?: () => number;
  maxPerKey?: number;
  maxAgeMs?: number;
  idleMs?: number;
}) {
  const created: ReturnType<typeof makeFakeWorker>[] = [];
  const pool = new DshPool({
    maxPerKey: opts.maxPerKey ?? 2,
    maxAgeMs: opts.maxAgeMs ?? 30 * 60_000,
    idleMs: opts.idleMs ?? 5 * 60_000,
    now: opts.now,
    spawn: (options: SpawnWorkerOptions) => {
      opts.spawns.push(options);
      const w = opts.workers?.[created.length] ?? makeFakeWorker(opts);
      created.push(w);
      return Promise.resolve(w);
    },
  });
  return { pool, created };
}

const baseArgs = {
  key: "user1:model-a",
  model: "model-a",
  gatewayUrl: "https://gw.example",
  gatewayKey: "token-user1",
  text: "hello",
  cwd: "C:/work",
};

describe("DshPool", () => {
  it("reuses one worker across sequential runs on the same key", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    const { pool } = poolWith({ spawns, runs });
    const a = await pool.run(baseArgs);
    const b = await pool.run({ ...baseArgs, text: "again" });
    expect(a.content).toBe("echo:hello");
    expect(b.content).toBe("echo:again");
    expect(spawns).toHaveLength(1); // worker reused
  });

  it("passes model, gateway, cwd and text through to the worker", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    const { pool } = poolWith({ spawns, runs });
    await pool.run(baseArgs);
    expect(spawns[0]).toMatchObject({ model: "model-a", gatewayUrl: "https://gw.example", gatewayKey: "token-user1" });
    expect(runs[0]).toMatchObject({ text: "hello", cwd: "C:/work" });
  });

  it("keeps different keys on separate workers", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    const { pool } = poolWith({ spawns, runs });
    await pool.run(baseArgs);
    await pool.run({ ...baseArgs, key: "user2:model-a", gatewayKey: "token-user2" });
    expect(spawns).toHaveLength(2);
  });

  it("queues at the per-key cap and serves the waiter when a worker frees", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    const w1 = makeFakeWorker({ spawns, runs });
    w1.conn.run = async ({ text, cwd, signal }) => {
      runs.push({ text, cwd, aborted: !!signal?.aborted });
      await gate1; // hold the single worker busy
      return { content: `echo:${text}`, stopReason: "end_turn" };
    };
    let open1!: () => void;
    const gate1 = new Promise<void>(resolve => { open1 = resolve; });
    const { pool } = poolWith({ spawns, runs, workers: [w1], maxPerKey: 1 });

    const first = pool.run(baseArgs);
    const second = pool.run({ ...baseArgs, text: "second" });
    // Let microtasks settle: only the first run may have started.
    await Promise.resolve();
    await Promise.resolve();
    expect(runs).toHaveLength(1);
    expect(spawns).toHaveLength(1);

    open1();
    await first;
    const r2 = await second;
    expect(r2.content).toBe("echo:second");
    expect(spawns).toHaveLength(1); // the freed worker was reused, not a 2nd spawn
  });

  it("respawns after a worker dies", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    const dead = makeFakeWorker({ spawns, runs });
    const fresh = makeFakeWorker({ spawns, runs });
    const { pool } = poolWith({ spawns, runs, workers: [dead, fresh] });
    await pool.run(baseArgs);
    dead.kill(); // worker becomes not-alive after its run
    await pool.run(baseArgs);
    expect(spawns).toHaveLength(2);
    expect(dead.dispose).toHaveBeenCalled();
  });

  it("recycles a worker older than maxAgeMs", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    let clock = 1_000;
    const { pool } = poolWith({ spawns, runs, now: () => clock, maxAgeMs: 10_000 });
    await pool.run(baseArgs);
    clock += 20_000; // age past the cap
    await pool.run(baseArgs);
    expect(spawns).toHaveLength(2);
  });

  it("falls back to an absolute scratch cwd when cwd is empty", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    const { pool } = poolWith({ spawns, runs });
    await pool.run({ ...baseArgs, cwd: "" });
    expect(runs[0]!.cwd).not.toBe("");
    expect(runs[0]!.cwd.length).toBeGreaterThan(0);
  });

  it("drain disposes idle workers; the pool is reusable afterwards", async () => {
    const spawns: SpawnWorkerOptions[] = [];
    const runs: { text: string; cwd: string; aborted: boolean }[] = [];
    const w = makeFakeWorker({ spawns, runs });
    const { pool } = poolWith({ spawns, runs, workers: [w] });
    await pool.run(baseArgs);
    await pool.drain();
    expect(w.dispose).toHaveBeenCalled();
    // A run after drain spawns a fresh worker (idle set was cleared).
    await pool.run(baseArgs);
    expect(spawns).toHaveLength(2);
  });
});
