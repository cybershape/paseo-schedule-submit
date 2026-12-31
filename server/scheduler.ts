import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { isFailed, scheduledTaskSchema, timestamp, type ScheduledTask } from "../shared/contracts";
import { isDuration, MAX_TIMEOUT_MS, parseTargetTime } from "../shared/time";

type PaseoApi = PluginServerContext["paseo"];
type Job = { task: ScheduledTask; due: number; timer?: NodeJS.Timeout };
type Listener = (agentId: string) => void;
type Queue = Map<string, Promise<void>>;
const log = "[paseo-schedule-submit]";
const retryDelays = [5_000, 30_000];

interface Options {
  baseDir?: string;
  gracePeriodMs?: number;
  sweepIntervalMs?: number;
  onDispatchError?: (task: ScheduledTask, error: unknown) => Promise<void> | void;
}

// Keep independent agents/workspaces concurrent. A failed operation rejects only its own caller.
function serial<T>(queue: Queue, key: string, run: () => Promise<T>): Promise<T> {
  const result = (queue.get(key) ?? Promise.resolve()).then(run);
  const release = () => {
    if (queue.get(key) === tail) queue.delete(key);
  };
  const tail = result.then(release, release);
  queue.set(key, tail);
  return result;
}

export class TaskScheduler {
  private readonly jobs = new Map<string, Job>();
  private readonly inFlight = new Set<Job>();
  private readonly writes: Queue = new Map();
  private readonly labels: Queue = new Map();
  private readonly listeners = new Set<Listener>();
  private readonly dir: string;
  private ready?: Promise<void>;
  private sweepTimer?: NodeJS.Timeout;
  private disposed = false;

  constructor(private readonly paseo: PaseoApi, private readonly options: Options = {}) {
    // Preserve the existing installation's pending schedules.
    const home = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
    this.dir = options.baseDir ?? path.join(home, "plugins-data", "paseo-schedule-submit", "agents");
  }

  private file(agentId: string) {
    return path.join(this.dir, encodeURIComponent(agentId) + ".json");
  }

  init(): Promise<void> {
    return this.ready ??= this.load();
  }

  private async load() {
    await fs.mkdir(this.dir, { recursive: true });
    const tasks = new Map<string, ScheduledTask>();
    const workspaces = new Set<string>();
    // Validate the entire store before arming anything. All writes wait for this same promise.
    for (const name of await fs.readdir(this.dir)) {
      if (this.disposed) return;
      if (!name.endsWith(".json")) continue;
      const file = path.join(this.dir, name);
      const raw = await fs.readFile(file, "utf8");
      for (const task of scheduledTaskSchema.array().parse(JSON.parse(raw))) {
        if (this.file(task.agentId) !== file || tasks.has(task.id)) {
          throw new Error(`Inconsistent schedule in ${file}`);
        }
        tasks.set(task.id, task);
        if (task.workspaceId) workspaces.add(task.workspaceId);
      }
    }
    if (this.disposed) return;
    for (const task of tasks.values()) this.add(task);
    this.syncSweep();
    for (const id of workspaces) this.syncLabel(id);
  }

  list(agentId: string): ScheduledTask[] {
    return [...this.jobs.values()].filter(j => j.task.agentId === agentId).map(j => j.task);
  }

  subscribeTasksChange(listener: Listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async create(agentId: string, delayOrTime: string, content: string, workspaceId?: string, triggerAt?: string) {
    const now = Date.now();
    let target: number;
    if (isDuration(delayOrTime)) {
      const parsed = parseTargetTime(delayOrTime, new Date(now));
      if (!parsed.valid) throw new Error(parsed.error);
      target = parsed.targetDate.getTime();
    } else {
      if (!triggerAt) throw new Error("Clock times require an ISO timestamp with a time zone");
      target = Date.parse(timestamp.parse(triggerAt));
      if (!Number.isFinite(target) || target <= now || target - now > MAX_TIMEOUT_MS) {
        throw new Error("Scheduled time must be in the future and within the timer limit");
      }
    }

    const task: ScheduledTask = {
      id: "sched_" + randomUUID(), agentId, workspaceId, content,
      createdAt: new Date(now).toISOString(),
      triggerAt: new Date(target).toISOString(),
      rawTimeInput: delayOrTime,
    };
    await this.update(agentId, tasks => [...tasks, task]);
    return task;
  }

  async cancel(id: string): Promise<boolean> {
    await this.init();
    const job = this.jobs.get(id);
    if (!job || this.inFlight.has(job)) return false;
    return this.update(job.task.agentId, tasks =>
      tasks.includes(job.task) ? tasks.filter(t => t !== job.task) : null);
  }

  async archiveAgent(agentId: string) {
    // Revoke permission to send immediately, even while refresh() is pending.
    for (const job of this.inFlight) {
      if (job.task.agentId === agentId) this.inFlight.delete(job);
    }
    await this.update(agentId, () => []);
  }

  private update(agentId: string, change: (tasks: ScheduledTask[]) => ScheduledTask[] | null) {
    return serial(this.writes, agentId, async () => {
      await this.init();
      if (this.disposed) throw new Error("Scheduler stopped");
      const previous = this.list(agentId);
      const next = change(previous);
      if (!next) return false;

      // Commit to disk first. If it fails, the old jobs and their timers remain intact.
      await this.persist(agentId, next);
      if (this.disposed) return true;
      for (const task of previous) {
        if (next.includes(task)) continue;
        clearTimeout(this.jobs.get(task.id)?.timer);
        this.jobs.delete(task.id);
      }
      for (const task of next) {
        if (!previous.includes(task)) this.add(task);
      }
      this.syncSweep();
      const workspaces = new Set([...previous, ...next].map(t => t.workspaceId));
      for (const id of workspaces) if (id) this.syncLabel(id);
      for (const listener of this.listeners) {
        try { listener(agentId); }
        catch (err) { console.error(log, "Task listener failed", err); }
      }
      return true;
    });
  }

  private async persist(agentId: string, tasks: ScheduledTask[]) {
    const file = this.file(agentId);
    if (!tasks.length) return fs.rm(file, { force: true });

    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(tmp, JSON.stringify(tasks, null, 2), { mode: 0o600 });
      await fs.rename(tmp, file);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  private add(task: ScheduledTask) {
    const job: Job = { task, due: Date.parse(task.retryAt ?? task.triggerAt) };
    this.jobs.set(task.id, job);
    if (!isFailed(task)) this.arm(job);
  }

  private arm(job: Job) {
    clearTimeout(job.timer);
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, job.due - Date.now()));
    job.timer = setTimeout(() => void this.fireJob(job), delay);
  }

  private syncSweep() {
    if (![...this.jobs.values()].some(j => j.timer)) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    } else if (!this.sweepTimer) {
      this.sweepTimer = setInterval(() => {
        const now = Date.now();
        for (const job of this.jobs.values()) {
          if (job.timer && job.due <= now) void this.fireJob(job);
        }
      }, this.options.sweepIntervalMs ?? 15_000);
      this.sweepTimer.unref?.();
    }
  }

  private async fireJob(job: Job) {
    const { task } = job;
    const { agentId, id } = task;
    if (this.disposed || !job.timer || this.jobs.get(id) !== job || this.inFlight.has(job)) return;
    if (Date.now() < job.due) return this.arm(job);
    clearTimeout(job.timer);
    job.timer = undefined;
    this.inFlight.add(job);
    const current = () => this.inFlight.has(job) && this.jobs.get(id) === job && !this.disposed;

    try {
      // Let an earlier cancel/archive commit first. No disk lock is held during network I/O.
      await this.writes.get(agentId);
      if (!current()) return;
      const failure = await this.attempt(job);
      if (!current() || job.timer) return; // Archived, disposed, or rearmed after a clock change.
      const committed = await this.update(agentId, tasks => {
        if (!current()) return null;
        return failure
          ? tasks.map(t => t === task ? failure.replacement : t)
          : tasks.filter(t => t !== task);
      });
      if (committed && failure && isFailed(failure.replacement)) this.reportFailure(task, failure.error);
    } catch (err) {
      // A failed disk commit leaves the original durable record. Do not send again in a loop.
      console.error(log, "Could not commit delivery result", id, err);
      if (current()) this.reportFailure(task, err);
    } finally {
      this.inFlight.delete(job);
      this.syncSweep();
    }
  }

  private async attempt(job: Job) {
    const { task, due } = job;
    const { id, agentId } = task;
    const expired = () => Date.now() - due > (this.options.gracePeriodMs ?? 300_000);

    if (!expired()) {
      try {
        const agent = this.paseo.agents.ref(agentId);
        const snapshot = await agent.refresh();
        if (!this.inFlight.has(job)) return;
        if (!snapshot || snapshot.agent.id !== agentId) throw new Error("Agent unavailable");
        if (snapshot.agent.archivedAt) {
          await this.archiveAgent(agentId).catch(err => console.error(log, "Archive cleanup failed", agentId, err));
          return;
        }
        if (Date.now() < due) return this.arm(job);
        if (!expired()) {
          await agent.send(task.content, { activeTurnBehavior: "queue", messageId: id });
          console.log(log, "Accepted by daemon", id);
          return;
        }
      } catch (error) {
        if (!this.inFlight.has(job)) return;
        const attempts = (task.attempts ?? 0) + 1;
        const delay = retryDelays[attempts - 1];
        const retryAt = delay === undefined ? undefined : new Date(Date.now() + delay).toISOString();
        console.error(log, "Delivery attempt failed", id, attempts, error);
        return { replacement: { ...task, attempts, retryAt }, error };
      }
    }

    console.warn(log, "Skipped expired task", id);
    if (task.attempts) {
      return {
        replacement: { ...task, retryAt: undefined },
        error: new Error("Delivery retry expired during downtime"),
      };
    }
  }

  private reportFailure(task: ScheduledTask, error: unknown) {
    if (this.disposed) return;
    void Promise.resolve().then(() => this.options.onDispatchError?.(task, error))
      .catch(err => console.error(log, "Failure notification failed", err));
  }

  private syncLabel(workspaceId: string) {
    void serial(this.labels, workspaceId, async () => {
      if (this.disposed) return;
      const assigned = [...this.jobs.values()].some(j =>
        j.task.workspaceId === workspaceId && !isFailed(j.task));
      await this.paseo.workspaces.ref(workspaceId).setLabel("schedule", { assigned, color: "blue" });
    }).catch(err => console.error(log, "Workspace label update failed", workspaceId, err));
  }

  async dispose() {
    this.disposed = true;
    clearInterval(this.sweepTimer);
    for (const job of this.jobs.values()) clearTimeout(job.timer);
    this.jobs.clear();
    this.inFlight.clear();
    this.listeners.clear();
    await Promise.all(this.writes.values());
  }
}
