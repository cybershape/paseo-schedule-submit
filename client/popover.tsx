import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { cancelTaskRpc, createTaskRpc, tasksSubscription, type ScheduledTask } from "../shared/contracts";
import { getI18n, type I18nDictionary } from "../shared/i18n";
import { formatDisplayCountdown, parseTargetTime } from "../shared/time";
import { inputStyle, radius, type ThemeColors } from "./ui";

const PRESETS = ["1m", "5m", "15m", "30m", "1h", "2h"];

/**
 * Countdown tick granularity by remaining time. A row only needs second-level
 * precision in its final minute, so most rows re-render at most once a minute
 * instead of dragging the whole popover through a 1 Hz re-render.
 */
function tickBucket(remainingMs: number): 0 | 1 | 2 | 3 {
  if (remainingMs <= 0) return 0;
  if (remainingMs < 60_000) return 1;
  if (remainingMs < 3_600_000) return 2;
  return 3;
}

const TICK_MS: Record<1 | 2 | 3, number> = { 1: 1000, 2: 15_000, 3: 60_000 };

interface TaskRowProps {
  task: ScheduledTask;
  dict: I18nDictionary;
  colors: ThemeColors;
  cancelling: boolean;
  onCancel(taskId: string): void;
}

/**
 * One scheduled-task row. Memoized and self-ticking: countdown updates re-render
 * only this row, never the form, inputs, or keyboard area above it.
 */
const TaskRow = memo(function TaskRow({ task, dict, colors, cancelling, onCancel }: TaskRowProps) {
  const triggerMs = new Date(task.triggerAt).getTime();
  const [now, setNow] = useState(() => Date.now());
  const bucket = tickBucket(triggerMs - now);

  useEffect(() => {
    if (bucket === 0) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS[bucket]);
    return () => clearInterval(timer);
  }, [bucket]);

  const remainingMs = triggerMs - now;
  const timeDisplay = formatDisplayCountdown(new Date(triggerMs), remainingMs, dict);

  return (
    <View
      style={{
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: radius - 2,
        padding: 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
          ⏰ {timeDisplay}
        </Text>
        <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 12 }}>
          {task.content}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel task"
        onPress={() => onCancel(task.id)}
        disabled={cancelling}
        style={({ pressed }) => ({
          padding: 4,
          borderRadius: 4,
          backgroundColor: pressed ? colors.surface2 : "transparent",
        })}
      >
        <Icon name="Trash2" size={13} color={colors.statusDanger} />
      </Pressable>
    </View>
  );
});

export function SchedulePopover({ theme, layout, close, ...target }: PluginButtonContentProps) {
  const colors = theme.colors;
  const toast = useToast();
  const dict = useMemo(() => getI18n(), []);

  if (target.context !== "agent") {
    return (
      <View style={{ padding: 12 }}>
        <Text style={{ color: colors.statusDanger, fontSize: 13 }}>
          {dict.agentContextError}
        </Text>
      </View>
    );
  }

  const agentId = target.agentId;

  const createTask = useRpc(createTaskRpc);
  const cancelTask = useRpc(cancelTaskRpc);

  // 1. Initially no preset selected, input empty
  const [delayInput, setDelayInput] = useState("");
  const [content, setContent] = useState("");

  // 2. The daemon pushes the task list on subscribe and on every change
  // (create, cancel, trigger, archive) — no polling, no refetch timers.
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  useSubscription(tasksSubscription, { agentId }, setTasks);

  // Parse time input in real-time and provide preview. Recomputed only as the
  // input changes; countdown drift lives in the rows, not here.
  const timePreview = useMemo(() => {
    if (!delayInput.trim()) return null;
    return parseTargetTime(delayInput, new Date(), dict);
  }, [delayInput, dict]);

  // Create scheduled task
  const createMutation = useMutation({
    mutationFn: async () => {
      if (!content.trim()) throw new Error(dict.emptyContentError);
      if (!timePreview || !timePreview.valid) {
        throw new Error(timePreview ? timePreview.error : dict.timeRequiredError);
      }
      return await createTask({
        agentId,
        workspaceId: target.workspaceId,
        delayOrTime: delayInput.trim(),
        content: content.trim(),
      });
    },
    onSuccess: () => {
      toast.show(dict.createdSuccess, { variant: "success" });
      setContent("");
    },
    onError: (err) => {
      toast.show((err as Error).message || dict.cancelFail, { variant: "error" });
    },
  });

  // Cancel task
  const { mutate: cancelTaskMutate, isPending: cancelling } = useMutation({
    mutationFn: async (taskId: string) => {
      return await cancelTask({ taskId });
    },
    onSuccess: () => {
      toast.show(dict.cancelledSuccess, { variant: "info" });
    },
    onError: (err) => {
      toast.show((err as Error).message || dict.cancelFail, { variant: "error" });
    },
  });

  const handleCancel = useCallback((taskId: string) => cancelTaskMutate(taskId), [cancelTaskMutate]);

  return (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        width: layout.compact ? "100%" : 320,
        maxHeight: layout.compact ? undefined : 480,
        padding: 4,
      }}
    >
      {/* Header title and close button */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingBottom: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Clock" size={15} color={colors.accent} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {dict.dialogTitle}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={dict.close}
          onPress={close}
          style={({ pressed }) => ({
            paddingVertical: 2,
            paddingHorizontal: 6,
            borderRadius: 4,
            backgroundColor: pressed ? colors.surface2 : "transparent",
          })}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{dict.close}</Text>
        </Pressable>
      </View>

      {/* One scroll layout works identically in desktop popovers and mobile
          bottom sheets; the task list renders inline so nothing nests a second
          scroll view inside the sheet. */}
      <ScrollView
        style={{ flex: 1, minHeight: 0 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 10 }}
      >
        {/* Quick presets (no preset selected by default on open) */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {PRESETS.map((p) => {
            const selected = delayInput.trim() === p;
            return (
              <Pressable
                key={p}
                accessibilityRole="button"
                accessibilityLabel={`+${p}`}
                onPress={() => setDelayInput(p)}
                style={({ pressed }) => ({
                  paddingVertical: 4,
                  paddingHorizontal: 8,
                  borderRadius: radius - 2,
                  backgroundColor: selected ? colors.accent : pressed ? colors.surface2 : colors.surface1,
                  borderWidth: 1,
                  borderColor: selected ? colors.accent : colors.border,
                })}
              >
                <Text
                  style={{
                    color: selected ? colors.accentForeground : colors.foreground,
                    fontSize: 12,
                    fontWeight: selected ? "600" : "400",
                  }}
                >
                  +{p}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Form input section: Time and Message */}
        <View style={{ gap: 8 }}>
          {/* Time input row */}
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <View style={{ width: 50, height: 32, justifyContent: "center" }}>
              <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600" }}>
                {dict.timeLabel}
              </Text>
            </View>
            <View style={{ flex: 1, gap: 3 }}>
              <TextInput
                accessibilityLabel="Schedule time"
                value={delayInput}
                onChangeText={setDelayInput}
                placeholder={dict.timePlaceholder}
                placeholderTextColor={colors.foregroundMuted}
                style={{ ...inputStyle(colors), height: 32, paddingVertical: 6, fontSize: 12 }}
              />

              {/* Input format hint: confined to input width without wrapping */}
              <Text
                numberOfLines={1}
                style={{ color: colors.foregroundMuted, fontSize: 9.5, paddingHorizontal: 2 }}
              >
                {dict.timeHint}
              </Text>

              {/* Expected trigger time or error preview */}
              {timePreview && (
                timePreview.valid ? (
                  <Text style={{ color: colors.statusSuccess, fontSize: 11, paddingHorizontal: 2 }}>
                    ✓ {dict.expectedPrefix}{timePreview.displayText}
                  </Text>
                ) : (
                  <Text style={{ color: colors.statusDanger, fontSize: 11, paddingHorizontal: 2 }}>
                    ⚠ {timePreview.error}
                  </Text>
                )
              )}
            </View>
          </View>

          {/* Message content input row */}
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <View style={{ width: 50, paddingTop: 7, justifyContent: "flex-start" }}>
              <Text style={{ color: colors.foreground, fontSize: 11, fontWeight: "600" }}>
                {dict.messageLabel}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <TextInput
                accessibilityLabel="Schedule content"
                value={content}
                onChangeText={setContent}
                multiline
                numberOfLines={3}
                placeholder={dict.contentPlaceholder}
                placeholderTextColor={colors.foregroundMuted}
                style={{
                  ...inputStyle(colors),
                  minHeight: 70,
                  paddingVertical: 6,
                  fontSize: 12,
                  textAlignVertical: "top",
                }}
              />
            </View>
          </View>
        </View>

        {/* Submit button */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={dict.submitBtn}
          disabled={createMutation.isPending || !timePreview?.valid || !content.trim()}
          onPress={() => createMutation.mutate()}
          style={({ pressed }) => ({
            backgroundColor: colors.accent,
            borderRadius: radius - 2,
            paddingVertical: 7,
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "row",
            gap: 6,
            opacity: createMutation.isPending || !timePreview?.valid || !content.trim() ? 0.45 : pressed ? 0.8 : 1,
          })}
        >
          <Icon name="Send" size={13} color={colors.accentForeground} />
          <Text style={{ color: colors.accentForeground, fontWeight: "600", fontSize: 12 }}>
            {createMutation.isPending ? dict.submitting : dict.submitBtn}
          </Text>
        </Pressable>

        {/* Scheduled tasks list for current agent */}
        {tasks.length > 0 && (
          <View style={{ marginTop: 4, gap: 6, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              {dict.scheduledTasksHeader(tasks.length)}
            </Text>
            {tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                dict={dict}
                colors={colors}
                cancelling={cancelling}
                onCancel={handleCancel}
              />
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}