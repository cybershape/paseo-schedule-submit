import type { PluginClientContext, PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { createElement } from "react";
import { isFailed } from "../shared/contracts";
import { getI18n } from "../shared/i18n";
import { SchedulePopover } from "./popover";
import { useScheduledTasks } from "./ui";

export function contributeComposerPills(client: PluginClientContext) {
  const Popover = (props: PluginComposerPillPopoverProps) =>
    createElement(SchedulePopover, { ...props, dict: getI18n(client.i18n.locale) });

  return client.addComposerPillItem({
    id: "schedule-submit",
    title: getI18n(client.i18n.locale).pillTitle,
    Component({ agentId, openPopover }) {
      const dict = getI18n(client.i18n.locale);
      const { tasks, failed } = useScheduledTasks(agentId);
      const label = tasks?.length ? dict.pillLabelWithCount(tasks.length) : dict.pillLabel;
      return createElement(ComposerPill, {
        icon: failed || tasks?.some(isFailed) ? "TriangleAlert" : "Clock",
        title: failed ? dict.loadFail : dict.pillTitle,
        label,
        onPress: () => openPopover(Popover),
      });
    },
  });
}
