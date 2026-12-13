# Codex Chime

[中文](README.md) · [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) · [Download the Windows VSIX](https://github.com/xxvcc/codex-chime/releases/download/v1.1.0/codex-chime-1.1.0.vsix) · [Privacy](PRIVACY.md)

**One chime means Codex finished a turn. Two mean it needs your reply.** When several projects are running in VS Code, open **Tasks** to see which conversation needs attention. Click its name to return to it. Each project can have its own sounds, spoken alerts and desktop cards.

## 1.3.0 preview · Local and remote approval status

Choose **Tasks → Possible approval** to find conversations worth checking. With session monitoring enabled, Chime can flag explicit permission requests, commands requesting additional access and some calls under stricter policies after about 1.5 seconds without a result. Click the task to check Codex. A command may already be running.

These visual hints appear in Tasks, the status bar and the floating panel without hooks. They are silent and separate from the pending count. Approval sounds, speech and desktop cards still require the optional `PermissionRequest` integration.

This preview also improves ordering across SSH windows, retries after reconnect and duplicate question handling. When a large log prevents Chime from determining whether a question is still open, it suppresses the completion alert for that turn.

### Remote-SSH

Use the main extension on Windows and add the companion to each Linux host you connect to over Remote-SSH. Linux detects questions from session logs. The optional `PreToolUse` hook listed under Windows applies to local tasks. Both VSIX files are also available in the [GitHub preview](https://github.com/xxvcc/codex-chime/releases/tag/v1.3.0-preview.1).

1. On Windows, search for `@id:Longlan.codex-chime` in the Extensions view, select **Switch to Pre-Release Version** or **Install Pre-Release Version**, then reload the window.
2. Connect to Linux using Remote-SSH, open a trusted project and search for `@id:Longlan.codex-chime-remote`. Install the [Codex Chime Remote](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime-remote) preview on **SSH: hostname**. For offline setup, use **Install from VSIX** on each side.
3. In **Chime → Setup**, check the host, collector version and latest heartbeat. Use **Test remote connection** to check communication and **Test all channels** for Windows output. Run a Codex task in this project to verify log detection and alerts.
4. The remote default is `$CODEX_HOME/sessions` or `~/.codex/sessions`. For another location, set `codexChimeRemote.codexHome` in VS Code remote user settings to the absolute parent directory of `sessions`, then choose **Check again**.

The collector parses logs on Linux and sends events for projects inside the current window’s workspace roots. Monitoring covers completion, structured questions and terminal failures recorded by Codex. Windows handles chimes, speech and cards. In **Tasks**, filter by host or group by project to distinguish projects with the same name on different hosts. Opening a remote task targets the matching SSH window and requires a compatible Codex editor.

**Optional remote approval alerts** require Python 3 on the host. Choose **Setup → Add remote approval hook** and confirm. The collector backs up any existing configuration before editing it. Open `/hooks` in remote Codex under the same Linux user and Codex home, then review and trust Chime’s `PermissionRequest` hook. Automatic review can also trigger an alert. Before uninstalling the collector, choose **Remove remote approval hook** in that SSH window.

**Hook trust checks** use Codex’s `hooks/list` separately on Windows and Linux. The collector returns only the status for this check. **Awaiting trust** means Codex needs you to review the command. If the check fails, trust is unknown. Verify it in `/hooks` on the corresponding host. **Approval event received** records a past request only. Remote trust checks require version 1.2.1 or newer on both sides. The 1.2.0 collector still sends completion, question and failure alerts.

Keep the SSH window connected for live alerts. During a disconnect, task state can become stale. Recovery uses available logs and a short retry queue. Some approval prompts and errors only exist while Codex is running. See [Privacy](PRIVACY.md) for data handling and cleanup.

The conversation menu can mute completions for this turn or for 30 minutes. When an approval recheck delay is active, requests under review wait before joining the pending count. Open **Tasks → Latest alert outcome** to check queued alerts, delivery and reasons for silence.

## First stable release · 1.1.0

- Pending approvals and questions stay in **Live tasks** when you clear history or history reaches its 100-entry limit.
- If another window resets a project while you adjust its volume, the pending edit can no longer overwrite your global settings.
- New tasks appear even while you hover over a group. If a voice phrase fails to save, you can correct it and retry immediately.

**Upgrading? Uninstall `codex-chime-local.codex-chime` before installing `Longlan.codex-chime`.** The two extensions register conflicting commands. Keep your Chime data directory and existing integrations so the new version can reuse your project names, sounds and preferences.

![Sounds with approval chime, volume, voice and card settings in the Chinese interface](docs/sounds.png)

## Get started

Use Windows 10 or 11, Windows PowerShell 5.1, VS Code 1.95 or later and a version of Codex that writes local session logs. Speech uses an installed Windows voice.

1. Search for `@id:Longlan.codex-chime` in Extensions and install Codex Chime by **Longlan**. Alternatively, download `codex-chime-1.1.0.vsix` and select **Install from VSIX** in the Extensions menu. Reload each project window.
2. Open a trusted local project, click **Chime** in the status bar and select **English**. **Setup → Monitor session logs** is on by default. Completion and question alerts work without editing `config.toml` or trusting hooks.
3. Use **Setup → Runtime → Test all channels** to check the chime, voice and desktop card. Start a new Codex conversation to check live alerts.

To hear two chimes for approval requests, choose **Setup → Add approval alerts** and confirm. Chime backs up any existing `config.toml` and adds `PermissionRequest`. Review and trust the command in **Codex Settings → Hooks** or the CLI’s `/hooks`. Automatic review can also trigger this alert. Check the decision in Codex. Your permission and approval policies still apply.

Existing `notify`, `PermissionRequest` and `PreToolUse` integrations continue to work. Chime deduplicates events received through both logs and integrations. Choose **Update runtime** or **Repair integration** when prompted under **Setup** and check hook trust. If an older `codex-sound.ps1` forwards to another directory, update the complete set of scripts and audio files there too.

## Shortcuts

| VS Code shortcut | Action |
|---|---|
| `Ctrl+Alt+]` | Go to the next pending conversation, oldest requests first |
| `Ctrl+Alt+[` | Return to the previous conversation |
| `Ctrl+Alt+Shift+M` | Snooze or resume alerts |
| `Ctrl+Alt+Shift+J` | Toggle the floating panel |

Search for `Codex Chime` in VS Code Keyboard Shortcuts to change these bindings. Before sharing your screen, turn on **Presentation mode** from the Command Palette or Chime panel. It pauses alerts and hides the floating panel and conversation details while keeping counts visible. Exit to restore your preferences.

## Project names and sounds

Under **Sounds → Scope**, add a project and set separate display and spoken names. Two folders named `api` can become “Store API” and “Billing API”. Use **Test name** to hear the result.

- **Tasks** shows how Chime identified the project. Chime checks Codex conversation tabs and sidebar activity markers in the current window. It can fall back to the longest workspace root matching the session directory. Sidebar markers may be missing or stale on some versions. Existing integrations can also use the process tree.
- If a resumed conversation shows the wrong project, choose **Bind to a window** in its menu. Check the binding again after closing or reloading the original window. Set a project color and give each conversation a local alias to distinguish tasks in the same folder.
- Project profiles start with a copy of the global sounds. The most specific matching folder wins. Set each event’s switch, volume and sound independently. You can pause a project’s completion alerts for 30 minutes. **Use defaults** removes that project’s overrides.
- Choose Classic, Marimba or Glass chimes or a local 16-bit mono or stereo PCM WAV up to 3 seconds and 4 MB. Previews bypass snooze. Exported JSON sound packs include custom audio.

## Choose your alerts

In **Sounds**, the switch on the right controls all alerts for the event. Set the volume to **0%** to mute just the chime. Raise the volume to hear it again. Expand the voice and card controls to override the global settings for either channel. Themes affect the original three events. Importing a three-event pack preserves the other rules.

| Group | Events |
| --- | --- |
| Common | Turn complete, approval request, question, task failed, all tasks done |
| Issues and recovery | Possibly stalled, wait timeout, connection failure, quota exhausted, conversation responding again |
| Other | Task started, task cancelled |

Fresh installs enable the first four event switches. Approval requests also need the optional hook. Upgrades preserve your previous failure chime and repeat preferences. Starts, cancellations, failures, stalls, completion summaries and connection events require the session log monitor.

- **All tasks done** is off by default. Enable it under **Sounds → Scope → Global defaults**. When two or more observed conversations overlap, the last alert becomes a summary of completed, failed and cancelled tasks. Voice and cards can report the counts. While active, this option uses per-turn alerts and suspends timed grouping. Restored tasks are excluded.
- **Possibly stalled** alerts once after 3, 5, 10, 15 or 30 minutes without logs from a running task. The initial default is 5 minutes. Waiting for approvals and replies is excluded. New progress resets the timer. A long command can also have a quiet log.
- **Wait timeout** checks for unresolved requests before sending one extra reminder. The initial default is 60 seconds. Adjust the global delay in Rules. If your old version repeated alerts without a separate timeout rule, each reminder inherits the original approval or question sound and channels. Editing **Wait timeout** or importing a sound pack with a timeout rule gives the selected scope its own timeout settings.
- **Connection and quota** alerts rely on structured terminal errors. When disabled, these failures use the normal failure rule. Temporary retries and usage percentages do not trigger a dedicated alert. Recovery means that a later turn in the same conversation produced assistant output after a connection failure. Availability depends on the local Codex log format.

## Rules

| Mode | Effect on enabled channels |
|---|---|
| Normal | Follow current channel settings |
| Office | Mute speech |
| Meeting | Show desktop cards only |
| Focus | Mute completion audio and keep approval and question alerts |
| Silent | Pause all alerts throughout the day until you change modes |

Quiet hours use local time and can cross midnight. Clear either time or set both times equal to turn scheduling off. Following Windows Do Not Disturb requires a build that exposes notification status. Local quiet hours work independently. When quieting the foreground window, you can choose whether to include approvals and questions.

![Rules showing quiet hours, grouped completions and reminder timing in the Chinese interface](docs/rules.png)

- Chime detects main turn completions, `request_user_input` and `request_user_input_async`. It filters subagent and unverified completions. Pending questions can span turns and suppress completion sounds until answered. A long-running command alone never triggers an approval alert.
- **Completion alerts** default to each turn. Group completions by project or across projects over 5 or 10 seconds. When checking whether a project is idle, Chime skips conversations marked **Check status**. If the live monitor cannot confirm that the project is idle within 60 seconds, the alert expires. Cross-project summaries show only the total. Approvals and questions stay separate and take priority.
- Set an **approval recheck delay** of 1–3 seconds to skip resolved requests. **Alert after leaving** holds pending alerts while you view a conversation. It checks again after 15, 30 or 60 seconds away and expires after five minutes. Chime skips **Remind me again** for these deferred requests. For other requests, that setting can send one more reminder after 30, 60, 120 or 300 seconds.
- **No recent activity** flags conversations to check in Codex. You can enable an additional alert in Sounds.
- Expand **Voice, speed and phrases** to select a local voice and adjust speed and volume. Test each event separately. Use `{project}`, `{event}`, `{duration}` and `{time}` in phrases. Leave a phrase blank to restore its default.
- You can include conversation titles in speech. Cards use the primary monitor by default. You can target the source window’s monitor with a fallback to the primary display. Adjust width (280–520 px) and display time (3–60 seconds) or extend approval and question cards. Optional completion summaries show up to the first 100 characters of the reply.

## Tasks and troubleshooting

The status bar separately counts running conversations and pending requests. One conversation can be running with multiple open requests. Under **Tasks → Live tasks**, search, group by project, pin a conversation or dismiss its current turn. Dismissed conversations return on their next turn. On startup, Chime silently restores partial state from logs modified in the last 24 hours. Delayed writes, older records and very long turns can affect detection.

![Tasks with sample conversations grouped by project and pending requests in the Chinese interface](docs/tasks.png)

Click a live task name or **Open conversation** to look up its VS Code window again. For local tasks, if Chime cannot identify that window, it opens the conversation in a Codex tab in the current window and keeps the original project name. This requires a compatible Codex editor. The preview also looks up the conversation again when you click a desktop card.

**Tasks → Floating panel** and **Rules → Flash the taskbar** are off by default. Drag the title bar to move the panel or collapse it to see counts only. The top menu offers a waiting filter, project groups, opacity, edge snapping, folding after five seconds away and hiding read completions after a minute.

**Alerts** tracks unread alerts separately from pending requests. When you mark alerts as read or clear history, unresolved approvals and questions stay in **Live tasks**. Chime checks for a response for up to 24 hours, even after the original alert drops out of the last 100 entries.

Expand **Diagnostic log** to filter the last 100 events by outcome. Check the trigger, project source, duration, suppression reasons and channel results. **Setup** reports log reading and parsing, hook trust and runtime status. Choose **Simulate an event** to check the rules or **Test all channels** to hear an alert and see the card. You can also export a redacted report. Automatic trust checks use the Codex executable bundled with the OpenAI extension. Verify trust in Codex when automatic checks are unavailable.

## Removal and development

Log-only users can uninstall directly. For Chime-managed integrations, first select **Remove approval hook** or **Disconnect** in **Setup**. Manage earlier custom integrations separately. See [Privacy](PRIVACY.md) for retention and cleanup.

Build on Windows with Node 24, npm and Windows PowerShell 5.1. Run `npm ci`, `npm test` and `npm run package`. Press F5 in VS Code to start the Extension Development Host. Use a separate `CODEX_HOME` for testing.

## Credits

[Codex Notifier](https://github.com/zis3c/Codex-notifier-vscode) and [AI CLI Complete Notify](https://github.com/ZekerTop/ai-cli-complete-notify) informed the handling of asynchronous questions and duplicate events. [Codex 会话通知](https://github.com/lengmo1996/codex-vscode-notifier) inspired the multi-window alerts, and [PeonPing](https://github.com/PeonPing/peon-ping) inspired the short-task filter.

Codex Chime is an independent community project released under the [MIT license](LICENSE).
