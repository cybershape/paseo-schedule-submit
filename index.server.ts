import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cancelTaskRpc, createTaskRpc, listTasksRpc, tasksSubscription } from "./shared/contracts";
import { TaskScheduler } from "./server/scheduler";

const log = "[paseo-schedule-submit]";

export default function contribute(server: PluginServerContext) {
  const scheduler = new TaskScheduler(server.paseo, {
    async onDispatchError(task, err) {
      const result = await server.notifications.send({
        title: "Scheduled message needs attention",
        body: err instanceof Error ? err.message : String(err),
        key: `schedule-failed-${task.id}`,
        open: { type: "agent", agentId: task.agentId },
      });
      if (result.status !== "sent") console.warn(log, "Notification not sent", task.id, result);
    },
  });
  const ready = scheduler.init();
  // Keep the original rejection for every handler. Never overwrite an unreadable store.
  void ready.catch(err => console.error(log, "Schedule recovery failed", err));

  // An archive can arrive while a create RPC is checking its target.
  const lookups = new Set<{ agentId: string }>();
  const unsubscribeArchive = server.addHook("agent.archive.after", async ({ agent }) => {
    for (const lookup of lookups) {
      if (lookup.agentId === agent.id) lookups.delete(lookup);
    }
    await scheduler.archiveAgent(agent.id);
  });

  server.handle(tasksSubscription, async ({ agentId }, { push, signal }) => {
    await ready;
    if (signal.aborted) return;
    const emit = async () => {
      if (signal.aborted) return;
      try {
        await push(scheduler.list(agentId));
      } catch (err) {
        if (!signal.aborted) throw err;
      }
    };
    const unsubscribe = scheduler.subscribeTasksChange(changed => {
      if (changed === agentId) void emit().catch(err => console.error(log, "Task push failed", err));
    });
    try {
      await emit();
      return unsubscribe;
    } catch (err) {
      unsubscribe();
      throw err;
    }
  });

  server.handle(createTaskRpc, async (input, { paseo }) => {
    const { agentId, workspaceId, delayOrTime, content, triggerAt } = input;
    lookups.add(input);
    try {
      await ready;
      const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
      if (!lookups.has(input) || !agent || agent.id !== agentId || agent.archivedAt) {
        throw new Error("Agent unavailable or archived");
      }
      if (workspaceId && workspaceId !== agent.workspaceId) throw new Error("Agent workspace changed");
      return scheduler.create(agentId, delayOrTime, content, agent.workspaceId ?? undefined, triggerAt);
    } finally {
      lookups.delete(input);
    }
  });

  server.handle(listTasksRpc, async ({ agentId }) => {
    await ready;
    return scheduler.list(agentId);
  });

  server.handle(cancelTaskRpc, async ({ taskId }) => {
    return { success: await scheduler.cancel(taskId) };
  });

  return () => {
    unsubscribeArchive();
    lookups.clear();
    return scheduler.dispose();
  };
}
