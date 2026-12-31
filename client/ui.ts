import { useSubscription } from "@getpaseo/plugin/client";
import { useState } from "react";
import { tasksSubscription, type ScheduledTask } from "../shared/contracts";
import type { PluginTheme } from "@getpaseo/plugin";
import type { TextStyle } from "react-native";

export type ThemeColors = PluginTheme["colors"];
export const radius = 8;

export function inputStyle(colors: ThemeColors): TextStyle {
  return {
    color: colors.foreground,
    backgroundColor: colors.surface1,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius,
    paddingVertical: 8,
    paddingHorizontal: 10,
    fontSize: 13,
  };
}

export function useScheduledTasks(agentId: string) {
  const [snapshot, setSnapshot] = useState<{ agentId: string; tasks: ScheduledTask[] }>();
  const { status } = useSubscription(tasksSubscription, { agentId }, (tasks) => {
    setSnapshot({ agentId, tasks });
  });
  const failed = status === "error" || status === "closed";
  const tasks = status === "live" && snapshot?.agentId === agentId ? snapshot.tasks : undefined;
  return { tasks, failed };
}
