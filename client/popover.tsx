import type { PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  cancelTaskRpc,
  createTaskRpc,
  isFailed,
} from "../shared/contracts";
import type { I18nDictionary } from "../shared/i18n";
import { formatDisplayCountdown, parseTargetTime } from "../shared/time";
import { inputStyle, radius, useScheduledTasks } from "./ui";

const PRESETS = ["1m", "5m", "15m", "30m", "1h", "2h"];

type Props = PluginComposerPillPopoverProps & { dict: I18nDictionary };

export function SchedulePopover(props: Props) {
  if (!props.agentId) {
    return <Text style={{ color: props.theme.colors.statusDanger }}>{props.dict.agentContextError}</Text>;
  }
  return <AgentSchedulePopover key={props.agentId} {...props} />;
}

function AgentSchedulePopover({ theme, layout, close, agentId, workspaceId, dict }: Props) {
  const colors = theme.colors;
  const toast = useToast();
  const { tasks, failed } = useScheduledTasks(agentId);
  const createTask = useRpc(createTaskRpc);
  const cancelTask = useRpc(cancelTaskRpc);

  const [delayInput, setDelayInput] = useState("");
  const [content, setContent] = useState("");

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Keep the chosen clock occurrence fixed. Crossing it must never silently add a day.
  const timePreview = useMemo(() => delayInput.trim()
    ? parseTargetTime(delayInput, new Date(), dict) : null, [delayInput, dict]);
  const expired = timePreview?.valid && !timePreview.relative && timePreview.targetDate.getTime() <= now;

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!content.trim()) throw new Error(dict.emptyContentError);
      if (!timePreview?.valid) throw new Error(dict.timeRequiredError);
      if (!timePreview.relative && timePreview.targetDate.getTime() <= Date.now()) {
        throw new Error(dict.expired);
      }
      return createTask({
        agentId,
        workspaceId,
        delayOrTime: delayInput.trim(),
        ...(!timePreview.relative && { triggerAt: timePreview.targetDate.toISOString() }),
        content: content.trim(),
      });
    },
    onSuccess: () => {
      toast.show(dict.createdSuccess, { variant: "success" });
      setContent("");
    },
    onError: err => toast.error(err.message || dict.createFail),
  });

  const cancelMutation = useMutation({
    mutationFn: async (taskId: string) => {
      const result = await cancelTask({ taskId });
      if (!result.success) throw new Error(dict.cancelFail);
    },
    onSuccess: () => toast.show(dict.cancelledSuccess, { variant: "info" }),
    onError: err => toast.error(err.message || dict.cancelFail),
  });
  const disabled = createMutation.isPending || !timePreview?.valid || expired || !content.trim();

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={{ width: layout.compact ? "100%" : 320, maxHeight: 440, flexShrink: 1 }}
      contentContainerStyle={{ gap: 10, padding: 4 }}
    >
      {/* Header title and close button */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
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
              timePreview.valid && !expired ? (
                <Text style={{ color: colors.statusSuccess, fontSize: 11, paddingHorizontal: 2 }}>
                  ✓ {dict.expectedPrefix}{timePreview.relative
                    ? formatDisplayCountdown(new Date(now + timePreview.delayMs), timePreview.delayMs, dict)
                    : formatDisplayCountdown(timePreview.targetDate, timePreview.targetDate.getTime() - now, dict)}
                </Text>
              ) : (
                <Text style={{ color: colors.statusDanger, fontSize: 11, paddingHorizontal: 2 }}>
                  ⚠ {timePreview.valid ? dict.expired : timePreview.error}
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
        disabled={disabled}
        onPress={() => createMutation.mutate()}
        style={({ pressed }) => ({
          backgroundColor: colors.accent,
          borderRadius: radius - 2,
          paddingVertical: 7,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 6,
          opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
        })}
      >
        <Icon name="Send" size={13} color={colors.accentForeground} />
        <Text style={{ color: colors.accentForeground, fontWeight: "600", fontSize: 12 }}>
          {createMutation.isPending ? dict.submitting : dict.submitBtn}
        </Text>
      </Pressable>

      {/* Scheduled tasks list for current agent */}
      {!tasks && (
        <Text style={{ color: failed ? colors.statusDanger : colors.foregroundMuted }}>
          {failed ? dict.loadFail : dict.loading}
        </Text>
      )}
      {tasks && tasks.length > 0 && (
        <View style={{ marginTop: 4, gap: 6, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            {dict.scheduledTasksHeader(tasks.length)}
          </Text>
          {tasks.map((task) => {
            const targetDate = new Date(task.retryAt ?? task.triggerAt);
            const remainingMs = targetDate.getTime() - now;
            const timeDisplay = formatDisplayCountdown(targetDate, remainingMs, dict);

            return (
              <View
                key={task.id}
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
                  <Text numberOfLines={1} style={{ color: isFailed(task) ? colors.statusDanger : colors.accent, fontSize: 11, fontWeight: "600" }}>
                    {isFailed(task) ? dict.failed : (task.retryAt ? dict.retry : "⏰ ") + timeDisplay}
                  </Text>
                  <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 12 }}>
                    {task.content}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Cancel task"
                  onPress={() => cancelMutation.mutate(task.id)}
                  disabled={cancelMutation.isPending}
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
          })}
        </View>
      )}
    </ScrollView>
  );
}
