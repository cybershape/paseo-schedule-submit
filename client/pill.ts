import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { tasksSubscription, type ScheduledTask } from "../shared/contracts";
import { getI18n } from "../shared/i18n";
import { SchedulePopover } from "./popover";

type Agent = Awaited<ReturnType<PluginClientContext["paseo"]["agents"]["list"]>>["entries"][number]["agent"];

interface PillEntry {
  registration: PluginButtonRegistration;
  /** Last label drawn on the pill; only push an update when it changes. */
  label: string;
}

export function contributeComposerPills(client: PluginClientContext) {
  const pills = new Map<string, PillEntry>();
  const lifetime = new AbortController();

  const register = (agent: Agent) => {
    if (lifetime.signal.aborted || !agent.workspaceId || pills.has(agent.id)) return;
    const dict = getI18n();

    const pill = client.addComposerPill({
      id: "schedule-submit",
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      button: {
        title: dict.pillTitle,
        icon: "Clock",
        label: dict.pillLabel,
        behavior: {
          kind: "popover",
          Content: SchedulePopover,
        },
      },
    });

    pills.set(agent.id, { registration: pill, label: dict.pillLabel });
    applyCounts(lastTasks);
  };

  const remove = (agentId: string) => {
    const entry = pills.get(agentId);
    if (!entry) return;
    pills.delete(agentId);
    entry.registration.remove();
  };

  const removeAll = () => {
    for (const entry of pills.values()) entry.registration.remove();
    pills.clear();
  };

  // One shared update drives every pill label: "Schedule" -> "Schedule(n)" when n > 0.
  let lastTasks: ScheduledTask[] = [];
  const applyCounts = (tasks: ScheduledTask[]) => {
    lastTasks = tasks;
    if (lifetime.signal.aborted || pills.size === 0) return;
    const dict = getI18n();
    const counts = new Map<string, number>();
    for (const task of tasks) {
      counts.set(task.agentId, (counts.get(task.agentId) ?? 0) + 1);
    }
    for (const [agentId, entry] of pills) {
      const count = counts.get(agentId) ?? 0;
      const label = count > 0 ? dict.pillLabelWithCount(count) : dict.pillLabel;
      if (label !== entry.label) {
        entry.label = label;
        entry.registration.update({ label });
      }
    }
  };

  // One shared push subscription for ALL agents.
  client.subscribe(tasksSubscription, {}, applyCounts, {
    signal: lifetime.signal,
  });

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        // Diff instead of tear-down: keep existing pills, add new agents, drop gone ones.
        snapshot: ({ entries }) => {
          const seen = new Set<string>();
          for (const { agent } of entries) {
            seen.add(agent.id);
            register(agent);
          }
          for (const agentId of [...pills.keys()]) {
            if (!seen.has(agentId)) remove(agentId);
          }
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "remove") {
            remove(update.agentId);
          } else {
            register(update.agent);
          }
        },
      });
      return undefined;
    })
    .catch((error: unknown) => {
      if (!lifetime.signal.aborted) {
        console.error("[paseo-schedule-submit] Failed to watch agents", error);
      }
    });

  return () => {
    lifetime.abort();
    removeAll();
  };
}
