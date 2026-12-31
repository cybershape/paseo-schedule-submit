import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const timestamp = z.iso.datetime({ offset: true });
const agentId = z.string().trim().min(1);

export const scheduledTaskSchema = z.object({
  id: z.string().min(1),
  agentId,
  workspaceId: z.string().optional(),
  content: z.string().min(1),
  createdAt: timestamp,
  triggerAt: timestamp,
  rawTimeInput: z.string(),
  attempts: z.number().int().positive().optional(),
  retryAt: timestamp.optional(),
});

export type ScheduledTask = z.infer<typeof scheduledTaskSchema>;

// A failed attempt without a next deadline is terminal, including after restart.
export function isFailed(task: ScheduledTask): boolean {
  return !!task.attempts && !task.retryAt;
}

export const createTaskRpc = defineRpc({
  name: "schedule.create",
  permissions: ["daemon.manage"],
  input: z.object({
    agentId,
    workspaceId: z.string().min(1).optional(),
    delayOrTime: z.string().trim().min(1),
    triggerAt: timestamp.optional(),
    content: z.string().trim().min(1),
  }),
  output: scheduledTaskSchema,
});

export const listTasksRpc = defineRpc({
  name: "schedule.list",
  permissions: ["daemon.manage"],
  input: z.object({ agentId }),
  output: z.array(scheduledTaskSchema),
});

export const cancelTaskRpc = defineRpc({
  name: "schedule.cancel",
  permissions: ["daemon.manage"],
  input: z.object({ taskId: z.string().min(1) }),
  output: z.object({ success: z.boolean() }),
});

export const tasksSubscription = defineSubscription({
  name: "schedule.tasks.subscribe",
  permissions: ["daemon.manage"],
  input: z.object({ agentId }),
  event: z.array(scheduledTaskSchema),
});
