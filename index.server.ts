import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cancelTaskRpc, createTaskRpc, listTasksRpc, tasksSubscription } from "./shared/contracts";
import { TaskScheduler } from "./server/scheduler";

export default function contribute(server: PluginServerContext) {
  const scheduler = new TaskScheduler();

  // 1. Initialize and auto-recover unfinished scheduled tasks.
  const ready = scheduler.init().catch((err) => {
    console.error("[paseo-schedule-submit] Error during scheduler initialization:", err);
  });

  // 2. Capture the Paseo client as early as possible via lifecycle hooks
  // (the renamed replacements for the deprecated server.on aliases), and clean
  // up timers plus persisted data when an agent is archived.
  const unsubArchived = server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
    scheduler.setPaseoClient(paseo);
    await scheduler.archiveAgent(agent.id);
  });

  const unsubCreated = server.addHook("agent.create.after", async (_payload, { paseo }) => {
    scheduler.setPaseoClient(paseo);
  });

  const unsubTurnStarted = server.addHook("agent.turn.before", async (_payload, { paseo }) => {
    scheduler.setPaseoClient(paseo);
  });

  // 3. Push the task list to clients instead of letting them poll every few
  // seconds: emit the current list on subscribe, then on every change.
  server.handle(tasksSubscription, async ({ agentId }, { push, signal }) => {
    const emit = async () => {
      try {
        await push(scheduler.list(agentId));
      } catch {
        // Events pushed after the subscriber released are dropped by Paseo.
      }
    };
    await ready; // Recover persisted tasks before the first emit, if init is still in flight.
    await emit();
    const unsubscribe = scheduler.subscribeTasksChange((changedAgentId) => {
      if (!agentId || changedAgentId === undefined || changedAgentId === agentId) {
        void emit();
      }
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
    return unsubscribe;
  });

  // 4. RPC routes
  server.handle(createTaskRpc, async ({ agentId, workspaceId, delayOrTime, content }, context) => {
    console.log(`[paseo-schedule-submit] RPC createTask received: agentId=${agentId}, workspaceId=${workspaceId}, delayOrTime=${delayOrTime}`);
    scheduler.setPaseoClient(context.paseo);
    return await scheduler.create(agentId, delayOrTime, content, workspaceId, context.paseo);
  });

  server.handle(listTasksRpc, async ({ agentId }, context) => {
    scheduler.setPaseoClient(context.paseo);
    return scheduler.list(agentId);
  });

  server.handle(cancelTaskRpc, async ({ taskId }, context) => {
    scheduler.setPaseoClient(context.paseo);
    const success = await scheduler.cancel(taskId);
    return { success };
  });

  return () => {
    unsubArchived();
    unsubCreated();
    unsubTurnStarted();
    scheduler.dispose();
  };
}