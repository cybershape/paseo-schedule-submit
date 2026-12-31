# paseo-schedule-submit

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A Paseo plugin that adds a scheduled submission button (Composer Pill) above the agent conversation input box, supports an intuitive popover UI for scheduling time and content, and provides a `/schedule` slash command.

Requires Paseo 0.23.0 or later and the Owner permission `daemon.manage`.

---

## Features

1. **Composer Pill Button**:
   - Located directly above the agent composer input box (alongside `Prompts` and other action buttons).
   - Features a `Clock` icon; click to expand the scheduling popover.

2. **Intuitive Popover UI**:
   - **Quick Presets**: One-click delay options like `+1m`, `+5m`, `+15m`, `+30m`, `+1h`, `+2h`.
   - **Smart Time Parsing**:
     - The daemon measures relative delays such as `10s`, `5m` and `2h`.
     - Clock times such as `14:30` and `18:00:00` use the client time zone. If the time has already passed when entered, the preview shows tomorrow.
     - Full date-time: e.g. `2025-05-01 10:00`.
   - **Real-Time Preview**: Shows computed execution time dynamically while typing (e.g. `✓ Expected: Today 16:35:00 (5m later)`).
   - **Clean Form Layout**: Aligned Time and Message inputs with format hints strictly confined to the input area.
   - **Task Management**: Clear overview of pending scheduled tasks for the current agent, with one-click cancellation.

3. **Background Daemon Execution & Persistence**:
   - Tasks are managed by the Paseo backend daemon and persisted per-agent to local storage (`~/.paseo/plugins-data/paseo-schedule-submit/agents/`).
   - Daemon restarts automatically restore pending timers and resume scheduled dispatching.
   - Archiving an agent automatically cleans up its pending timers and removes its persisted task file.
   - Closing the popover, switching agents, or navigating away will not interrupt the timers.
   - After sleep or restart, a message that is at most five minutes late is submitted. Older unsent messages expire.
   - The daemon queues the message behind a running turn. Queue acceptance does not guarantee provider execution.
   - Failed submissions retry after 5 seconds and then 30 seconds with the original message ID. Failed records remain visible after the final attempt or an expired retry. Remove them with the trash button or the cancel command.

4. **Dynamic Workspace Labeling**:
   - Workspaces with pending scheduled tasks are automatically labeled with a blue `schedule` badge.
   - When the workspace has no active tasks, the `schedule` label is automatically cleared.

5. **Slash Command**:
   - Keyboard-friendly users can type commands directly in the composer box:
     - `/schedule in 5m Check the latest test suite results`
     - `/schedule at 18:00 Summarize the work completed today`
     - `/schedule list` (view active scheduled tasks for current agent)
     - `/schedule cancel <id>` (cancel a specific scheduled task)

---

## Installation

Run the installation commands in the plugin project directory:

```bash
# 1. Install development dependencies (for local typechecking and tests)
pnpm install

# 2. Install the plugin into Paseo
paseo plugin install .

# 3. Verify installation status
paseo plugin ls
```

If the plugin is already running and modifications have been made, reload it to apply changes:

```bash
paseo plugin reload paseo-schedule-submit
```

---

## Directory Structure

```text
paseo-schedule-submit/
├── paseo-plugin.json      # Paseo plugin manifest
├── package.json           # Project metadata and dependencies
├── tsconfig.json          # TypeScript compiler configuration
├── index.client.tsx       # Client entry point (registers Composer Pill & /schedule command)
├── index.server.ts        # Server entry point (registers backend scheduling RPCs)
├── client/
│   ├── pill.ts            # Composer Pill button binding and lifecycle subscriptions
│   ├── popover.tsx        # Popover interface (presets, preview, form layout, tasks list)
│   └── ui.ts              # Shared styles and UI utilities
├── server/
│   └── scheduler.ts       # Task scheduler (timer management & Paseo agent messaging)
├── shared/
│   ├── contracts.ts       # RPC communication contracts and Zod schemas
│   ├── i18n.ts            # Internationalization dictionary (English & Chinese)
│   └── time.ts            # Time parsing algorithms and countdown formatters
└── test/
    ├── time.test.ts       # Time parsing unit tests
    └── scheduler.test.ts  # Scheduler logic unit tests
```

---

## License

[MIT](LICENSE)
