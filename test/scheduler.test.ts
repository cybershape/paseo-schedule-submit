import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { TaskScheduler } from "../server/scheduler";
import { cancelTaskRpc, createTaskRpc, isFailed, listTasksRpc, tasksSubscription, type ScheduledTask } from "../shared/contracts";
import { MAX_TIMEOUT_MS } from "../shared/time";

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await sleep(5);
  }
  assert.fail("Timed out waiting for " + check);
}

function fixture(dir: string) {
  const sent: { text: string; messageId: string; activeTurnBehavior: string }[] = [];
  const labels: [string, boolean][] = [];
  const failures: string[] = [];
  const hooks = {
    refresh: async () => false,
    send: async () => {},
    label: async () => {},
  };
  const api = {
    agents: {
      ref: (id: string) => ({
        refresh: async () => ({
          agent: { id, workspaceId: "ws", archivedAt: await hooks.refresh() ? "archived" : null },
        }),
        send: async (text: string, options: { messageId: string; activeTurnBehavior: string }) => {
          sent.push({ text, ...options });
          await hooks.send();
        },
      }),
    },
    workspaces: {
      ref: (id: string) => ({
        setLabel: async (name: string, options: { assigned: boolean; color: string }) => {
          assert.equal(name, "schedule");
          assert.equal(options.color, "blue");
          labels.push([id, options.assigned]);
          await hooks.label();
        },
      }),
    },
  } as unknown as PluginServerContext["paseo"];

  const schedulers: TaskScheduler[] = [];
  const make = (sweepIntervalMs = 5) => {
    const scheduler = new TaskScheduler(api, {
      baseDir: dir,
      sweepIntervalMs,
      onDispatchError(task) { failures.push(task.id); },
    });
    schedulers.push(scheduler);
    return scheduler;
  };
  const file = path.join(dir, "a.json");
  const disk = async (): Promise<ScheduledTask[]> => JSON.parse(await fs.readFile(file, "utf8"));
  const missing = async () => assert.rejects(fs.access(file), { code: "ENOENT" });
  return { dir, make, file, disk, missing, api, hooks, sent, labels, failures,
    dispose: () => Promise.all(schedulers.map(scheduler => scheduler.dispose())) };
}

let now = Date.parse("2026-12-31T12:00:00Z");
async function test(name: string, run: (f: ReturnType<typeof fixture>) => Promise<void>) {
  const dir = await fs.mkdtemp(path.resolve("test/.schedules-"));
  const f = fixture(dir);
  const realNow = Date.now;
  Date.now = () => now;
  try {
    await run(f);
    console.log("PASS", name);
  } finally {
    Date.now = realNow;
    await f.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  await test("concurrent creation, same deadline, subscriber cleanup", async f => {
    const scheduler = f.make();
    const counts: number[] = [];
    const stop = scheduler.subscribeTasksChange(id => counts.push(scheduler.list(id).length));
    const tasks = await Promise.all(["A", "B", "C"].map(msg => scheduler.create("a", "1h", msg, "ws")));
    assert.deepEqual(await f.disk(), tasks);
    assert.deepEqual(counts, [1, 2, 3]);
    stop();
    now += 3600000;
    await until(() => scheduler.list("a").length === 0);
    await f.missing();
    assert.deepEqual(counts, [1, 2, 3]);
    assert.deepEqual(f.sent.map(s => s.messageId).sort(), tasks.map(t => t.id).sort());
    assert(f.sent.every(s => s.activeTurnBehavior === "queue"));
    assert.equal(await scheduler.cancel(tasks[0].id), false);
    await until(() => f.labels.at(-1)?.[1] === false);
  });

  await test("archive follows pending writes, workspace label spans multiple agents", async f => {
    const scheduler = f.make();
    const b = await scheduler.create("b", "2h", "B", "ws");
    await Promise.all([scheduler.create("a", "1h", "A", "ws"), scheduler.archiveAgent("a")]);
    await f.missing();
    assert.equal(scheduler.list("a").length, 0);
    assert.equal(f.labels.at(-1)?.[1], true);
    assert.equal(await scheduler.cancel(b.id), true);
    await until(() => f.labels.at(-1)?.[1] === false);
  });

  await test("acceptance precedes deletion, label does not block, timer and sweep fire once", async f => {
    const send = gate(), label = gate();
    f.hooks.send = () => send.wait;
    f.hooks.label = () => label.wait;
    const scheduler = f.make();
    const task = await scheduler.create("a", "0.02s", "once", "ws");
    now += 20;
    await until(() => f.sent.length === 1);
    await sleep(40);
    assert.equal(await scheduler.cancel(task.id), false);
    assert.deepEqual(await f.disk(), [task]);
    assert.deepEqual(scheduler.list("a"), [task]);
    send.open();
    await until(() => !scheduler.list("a").length);
    await f.missing();
    assert.equal(f.sent.length, 1);
    label.open();
    await until(() => f.labels.at(-1)?.[1] === false);
  });

  await test("bounded retries, stable ID across restart, terminal failure retained", async f => {
    f.hooks.send = async () => { throw new Error("simulated rejection"); };
    let scheduler = f.make();
    const task = await scheduler.create("a", "1s", "retry", "ws");
    now += 1000;
    await until(() => scheduler.list("a")[0]?.attempts === 1);
    assert.equal((await f.disk())[0].id, task.id);
    scheduler.dispose();
    scheduler = f.make();
    await scheduler.init();
    now += 5000;
    await until(() => scheduler.list("a")[0]?.attempts === 2);
    now += 30000;
    await until(() => f.failures.length === 1);
    assert.deepEqual(f.sent.map(x => x.messageId), [task.id, task.id, task.id]);
    assert(isFailed((await f.disk())[0]));
    assert.deepEqual(f.failures, [task.id]);
    scheduler.dispose();
    scheduler = f.make();
    await scheduler.init();
    now += 600000;
    await sleep(30);
    assert.equal(f.sent.length, 3);
    assert(isFailed(scheduler.list("a")[0]));
    assert.equal(await scheduler.cancel(task.id), true);
    await f.missing();
  });

  await test("overdue retry becomes a retained failure after sleep", async f => {
    const scheduler = f.make();
    f.hooks.send = async () => { throw new Error("offline before sleep"); };
    const task = await scheduler.create("a", "1s", "retry expired", "ws");
    now += 1000;
    await until(() => scheduler.list("a")[0]?.attempts === 1);
    now += 305001;
    await until(() => f.failures.length === 1);
    assert.deepEqual(f.failures, [task.id]);
    assert.equal(f.sent.length, 1);
    assert(isFailed((await f.disk())[0]));
  });

  await test("transient failure recovers without early retry", async f => {
    f.hooks.send = async () => { if (f.sent.length === 1) throw new Error("offline"); };
    const scheduler = f.make();
    const task = await scheduler.create("a", "1s", "recover");
    now += 1000;
    await until(() => scheduler.list("a")[0]?.attempts === 1);
    now += 4999;
    await sleep(20);
    assert.equal(f.sent.length, 1);
    now++;
    await until(() => scheduler.list("a").length === 0);
    assert.deepEqual(f.sent.map(m => m.messageId), [task.id, task.id]);
    assert.equal(f.failures.length, 0);
    await f.missing();
  });

  await test("archive during refresh and already archived snapshot both prevent send", async f => {
    const refresh = gate(), started = gate();
    f.hooks.refresh = async () => { started.open(); await refresh.wait; return false; };
    const scheduler = f.make();
    await scheduler.create("a", "1s", "blocked");
    now += 1000;
    await started.wait;
    await scheduler.archiveAgent("a");
    refresh.open();
    await f.missing();
    f.hooks.refresh = async () => true;
    await scheduler.create("a", "1s", "archived");
    now += 1000;
    await until(() => !scheduler.list("a").length);
    assert.equal(f.sent.length, 0);
    await f.missing();
  });

  await test("archive after send starts prevents retry or resurrection", async f => {
    const send = gate();
    f.hooks.send = async () => { await send.wait; throw new Error("late rejection"); };
    const scheduler = f.make();
    await scheduler.create("a", "1s", "pending");
    now += 1000;
    await until(() => f.sent.length === 1);
    await scheduler.archiveAgent("a");
    send.open();
    now += 60000;
    await sleep(25);
    assert.equal(f.sent.length, 1);
    assert.equal(scheduler.list("a").length, 0);
    await f.missing();
  });

  await test("wall clock rollback rearms timeout", async f => {
    const scheduler = f.make(60000);
    await scheduler.create("a", "0.02s", "clock");
    now -= 20;
    await sleep(45);
    assert.equal(f.sent.length, 0);
    now += 40;
    await until(() => !scheduler.list("a").length);
    assert.equal(f.sent.length, 1);
  });

  await test("startup does not wait on delivery, last label clears after catch-up", async f => {
    const first = f.make();
    await first.create("a", "1s", "due", "ws");
    first.dispose();
    now += 301000;
    const send = gate();
    f.hooks.send = () => send.wait;
    const scheduler = f.make();
    await scheduler.init();
    await until(() => f.sent.length === 1);
    assert.equal((await f.disk()).length, 1);
    send.open();
    await until(() => f.labels.at(-1)?.[1] === false);
    await f.missing();
  });

  for (const restart of [false, true]) {
    await test("past grace period after " + (restart ? "restart" : "sleep"), async f => {
      let scheduler = f.make();
      await scheduler.create("a", "1s", "expired", "ws");
      if (restart) {
        scheduler.dispose();
        scheduler = f.make();
        f.labels.length = 0;
      }
      now += 301001;
      await scheduler.init();
      await until(() => f.labels.at(-1)?.[1] === false);
      assert.equal(f.sent.length, 0);
      await f.missing();
    });
  }

  await test("dispose interrupts recovery and in-flight refresh", async f => {
    const first = f.make();
    await first.create("a", "1s", "old", "ws");
    first.dispose();
    now += 1000;
    const scheduler = f.make();
    const loading = scheduler.init();
    scheduler.dispose();
    await loading;
    assert.equal(scheduler.list("a").length, 0);
    const next = f.make(), refresh = gate(), started = gate();
    f.hooks.refresh = async () => { started.open(); await refresh.wait; return false; };
    await next.init();
    await started.wait;
    next.dispose();
    refresh.open();
    await sleep(25);
    assert.equal(f.sent.length, 0);
    assert.equal((await f.disk()).length, 1);
  });

  await test("invalid store blocks all writes and partial recovery", async f => {
    await fs.writeFile(f.file, "{");
    const scheduler = f.make();
    await assert.rejects(scheduler.init());
    await assert.rejects(scheduler.create("a", "1s", "must not overwrite"));
    await assert.rejects(scheduler.archiveAgent("a"));
    assert.equal(await fs.readFile(f.file, "utf8"), "{");
  });

  await test("disk errors roll back create, cancel and archive", async f => {
    const scheduler = f.make();
    await scheduler.init();
    await fs.mkdir(f.file);
    await assert.rejects(scheduler.create("a", "1h", "not committed"));
    assert.equal(scheduler.list("a").length, 0);
    assert.deepEqual(await fs.readdir(f.dir), ["a.json"]);
    await fs.rmdir(f.file);
    const task = await scheduler.create("a", "1h", "committed");
    await fs.rename(f.file, f.file + ".bak");
    await fs.mkdir(f.file);
    await assert.rejects(scheduler.cancel(task.id));
    await assert.rejects(scheduler.archiveAgent("a"));
    assert.deepEqual(scheduler.list("a"), [task]);
    await fs.rmdir(f.file);
    await fs.rename(f.file + ".bak", f.file);
    assert.equal(await scheduler.cancel(task.id), true);
  });

  await test("accepted task survives failed cleanup with the same daemon deduplication ID", async f => {
    const scheduler = f.make();
    const send = gate();
    f.hooks.send = () => send.wait;
    const task = await scheduler.create("a", "1s", "durable", "ws");
    now += 1000;
    await until(() => f.sent.length === 1);
    await fs.rename(f.file, f.file + ".bak");
    await fs.mkdir(f.file);
    send.open();
    await until(() => f.failures.length === 1);
    await fs.rmdir(f.file);
    await fs.rename(f.file + ".bak", f.file);
    assert.deepEqual(scheduler.list("a"), [task]);
    assert.deepEqual(await f.disk(), [task]);
    await sleep(20);
    assert.equal(f.sent.length, 1);
    scheduler.dispose();
    const restored = f.make();
    await restored.init();
    await until(() => !restored.list("a").length);
    assert.deepEqual(f.sent.map(x => x.messageId), [task.id, task.id]);
    await f.missing();
  });

  await test("daemon duration and strict absolute boundaries", async f => {
    const scheduler = f.make();
    const absolute = new Date(now + 60000).toISOString();
    const relative = await scheduler.create("a", "10s", "duration", "ws", absolute);
    assert.equal(Date.parse(relative.triggerAt), now + 10000);
    const at = (iso?: string) => scheduler.create("a", "19:30", "absolute", "ws", iso);
    assert.equal((await at(absolute)).triggerAt, absolute);
    await assert.rejects(at());
    await assert.rejects(at(absolute.slice(0, -1)));
    await assert.rejects(at(new Date(now).toISOString()));
    await assert.rejects(at(new Date(now - 1).toISOString()));
    await assert.rejects(at(new Date(now + MAX_TIMEOUT_MS + 1).toISOString()));
    await at(new Date(now + MAX_TIMEOUT_MS).toISOString());
  });

  await test("Owner-only contracts, scoped RPC, initial push, unsubscribe and late errors", async f => {
    for (const contract of [createTaskRpc, cancelTaskRpc, listTasksRpc, tasksSubscription]) {
      assert.deepEqual(contract.permissions, ["daemon.manage"]);
    }
    const previousHome = process.env.PASEO_HOME;
    process.env.PASEO_HOME = f.dir;
    type Handler = (input: unknown, context: unknown) => Promise<unknown>;
    const handlers = new Map<string, Handler>();
    let archive!: (event: { agent: { id: string } }) => Promise<void>;
    const cleanup = contribute({
      paseo: f.api,
      handle: (contract: { name: string }, callback: Handler) => handlers.set(contract.name, callback),
      addHook: (name: string, callback: typeof archive) => {
        assert.equal(name, "agent.archive.after");
        archive = callback;
        return () => {};
      },
    } as unknown as PluginServerContext);
    try {
      const subscribe = handlers.get(tasksSubscription.name)!;
      const snapshots: number[] = [];
      const controller = new AbortController();
      const input = { agentId: "a" };
      const ctx = { signal: controller.signal, push: async (tasks: ScheduledTask[]) => { snapshots.push(tasks.length); } };
      await assert.rejects(subscribe(input, { ...ctx, push: async () => { throw new Error("push failed"); } }));
      const unsubscribe = await subscribe(input, ctx);
      const start = gate(), finish = gate();
      const scoped = { agents: { ref: () => ({ refresh: async () => {
        start.open();
        await finish.wait;
        return { agent: { id: "a", workspaceId: "ws" } };
      } }) } };
      const create = () => handlers.get(createTaskRpc.name)!(
        { ...input, delayOrTime: "0.05s", content: "scoped" }, { paseo: scoped });
      const pending = create();
      await start.wait;
      await archive({ agent: { id: "a" } });
      finish.open();
      await assert.rejects(pending, /archived/);
      assert.deepEqual(snapshots, [0, 0]);
      snapshots.pop();
      await create();
      assert.deepEqual(snapshots, [0, 1]);
      controller.abort();
      assert(typeof unsubscribe === "function");
      unsubscribe();
      now += 1000;
      await until(() => f.sent.length === 1);
      await until(() => f.labels.at(-1)?.[1] === false);
      assert.deepEqual(snapshots, [0, 1]);
    } finally {
      await cleanup();
      if (previousHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previousHome;
    }
  });
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
