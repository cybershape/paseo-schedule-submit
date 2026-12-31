# Schedule Submit

Schedule user messages to agents in Paseo with a composer pill button, an intuitive popover UI, and a slash command.

## How it works

The plugin runs timers on the daemon host. You can close the app or switch workspaces after scheduling. The host measures relative delays. Clock times use the time zone of the device where you scheduled the message.

When a message is due, the plugin submits it to the daemon queue. A busy agent can receive it after the current turn. Acknowledgement means the daemon accepted the message. The provider may still fail to run it.

## Features

- **Composer Pill**: A dedicated Clock button located directly above the agent composer input box.
- **Quick Presets**: Fast-delay shortcuts including `+1m`, `+5m`, `+15m`, `+30m`, `+1h`, and `+2h`.
- **Flexible Time Parsing**: Supports relative durations (such as `10s`, `5m`, `2h`) and specific clock times (such as `14:30` or `18:00`, rolling over to tomorrow if today's time has already passed).
- **Live Preview**: Dynamically computes and displays the expected trigger date and time as you type.
- **Task Management**: Lists pending scheduled jobs for the current agent with one-click cancellation.
- **Workspace Label**: Automatically attaches a blue `schedule` label to workspaces containing active scheduled tasks, and clears it when active tasks reach zero.
- **Slash Command**: Directly schedule from the chat box with `/schedule in 5m <message>`, `/schedule at 18:00 <message>`, or view active tasks with `/schedule list`.

## Requirements and privacy

- Requires Paseo 0.23.0 or later and the Owner permission `daemon.manage`.
- Pending schedules are persisted per-agent to local storage (`~/.paseo/plugins-data/paseo-schedule-submit/agents/<agentId>.json`).
- After sleep or restart, messages up to five minutes late are submitted. Older unsent messages expire.
- Failed submissions are retried after 5 seconds and then 30 seconds using the same message ID. If retries fail or a retry expires, the failed record remains visible until you remove it or archive the agent.
- Archiving an agent automatically cleans up its pending timers and deletes its persisted task file.
- When a schedule fires, its message is sent to the target agent provider.
