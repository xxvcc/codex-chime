# Codex Chime

[中文](README.md) · [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) · [Download VSIX](https://github.com/xxvcc/codex-chime/releases/download/v1.6.1/codex-chime-1.6.1.vsix) · [Privacy](PRIVACY.md)

**One chime means Codex finished a turn. Two mean it needs your reply.** When several projects are running in VS Code, open **Tasks** to see which conversation needs attention. Click its name to return to it. Each project can have its own sounds, spoken alerts and desktop cards.

## 1.6.1 · Choose which Codex clients can alert you

Open **Rules → Alert sources** to control **Local VS Code**, **Remote-SSH**, **Codex Desktop** and **Codex CLI** individually. New installations start with the first two enabled. Upgrades with existing settings keep the previous coverage. Turn off Desktop and CLI to receive only editor alerts.

**Desktop notifications** controls Windows cards. You can turn off **Codex Desktop** and keep VS Code cards. Tasks and individual alert cards show the source when available.

Turning a source off hides its tasks and identifiable records, excludes its work from completion totals and stops its chimes, speech and reminders. Turn it back on to see retained records. Local conversations keep the client that created them, even if resumed elsewhere. Remote work belongs to Remote-SSH. Older records without a known client keep their original display.

**Return to a conversation from a desktop card.** The dark card shows the task, project and remote host. Choose **Open chat** to return to Codex. Choose **Remind later** on a question or approval to see the card again in five minutes if the request is still pending.

**Catch more alerts during startup and reconnection.** Chime checks for tasks that finish during the first scan. If some logs are unavailable, other sessions stay active. Chime can verify queued remote alerts even after the task leaves the recent list.

**Keep pending requests accurate.** Questions stay open when Codex adds context to a conversation. When a file change starts, a tool returns a large result or a turn fails, Chime checks which approval reminders to stop.

**Resume a conversation in another window.** Chime gives visible sidebar activity priority when identifying a project. Open **Tasks** to check the project name source. **Next pending** skips offline remote tasks.

**Mark alerts as read automatically.** Follow an alert, answer a question or read an entry in **Tasks**. Visible entries keep their reading time when the list refreshes. Unanswered questions and pending approvals stay in Live tasks.

**Install Chime once on Windows.** When you open a trusted Linux project in VS Code over Remote-SSH, Chime reads session logs on the host and delivers chimes, speech and desktop cards on Windows. Filter **Tasks** by host to distinguish projects with the same name.

**Session monitoring works by default without hooks.** Windows can also recognize visible Codex approval cards. For background conversations, add the optional approval hook separately on Windows or on a specific SSH host. Chime uses the standard Codex startup process without an extra launcher. Codex handles commands, file changes and permission requests under your existing policies.

![Sounds with approval chime, volume, voice and card settings in the Chinese interface](docs/sounds.png)

## Get started

Use Windows 10 or 11, Windows PowerShell 5.1 and VS Code 1.95 or later. Speech uses an installed Windows voice.

1. Search for `@id:Longlan.codex-chime` in Extensions and install Codex Chime by Longlan locally on Windows. For offline setup, open `codex-chime-1.6.1.vsix` using **Install from VSIX**. Reload the window when prompted.
2. Open a trusted project, click **Chime** in the status bar and select **English**. Check that **Setup → Monitor session logs** is on and that Codex writes session logs.
3. Use **Setup → Runtime → Test all channels** to check the chime, voice and desktop card. Start a Codex task to verify live alerts.

**Upgrading to 1.6.1?** Update Chime on Windows and reload local and SSH windows when prompted. Open **Setup** to check for runtime updates and review hook trust. You can keep your sounds, project preferences and the remote approval script from 1.5.4. If you installed `codex-chime-local.codex-chime`, uninstall that older build first and keep your Chime data directory.

### Remote-SSH

1. Connect to Linux using Remote-SSH and open a trusted project folder. Keep **Monitor session logs** enabled.
2. In the SSH window, open **Chime → Setup** and check the host, **Built-in monitor** status and latest heartbeat. Select **Test remote connection**, then run a Codex task in this project.
3. If startup fails, check that the host can launch a terminal, write temporary files and run Node.js 18 or later. Chime tries the Node.js runtime bundled with VS Code Server first, then the system runtime. Select **Check again** after fixing the problem.

Chime reads `$CODEX_HOME/sessions` or `~/.codex/sessions` on Linux. For custom locations, open **User Settings (JSON)** on Windows. Map each SSH alias to the absolute Linux path of the directory containing `sessions`. Save and select **Check again** in the corresponding window.

```json
{
  "codexChime.remoteHomes": {
    "dev-linux": "/srv/dev/.codex"
  }
}
```

**Upgrading from the separate collector?** You can keep Codex Chime Remote and existing approval hooks. With the default home, if the built-in monitor fails to start, Chime tries an installed collector and displays **Compatibility mode** when connected. Hosts listed in `codexChime.remoteHomes` use only the built-in monitor so an older collector cannot select another directory. The built-in monitor also recognizes the old `codexChimeRemote.codexHome` user setting if VS Code exposes it locally. If you set a custom path only on the remote host, add it under that host’s alias on Windows.

The built-in monitor runs in a dedicated hidden terminal and sends task events for the current workspace roots over the existing SSH connection. Opening a remote task targets the matching SSH window and requires a compatible Codex editor. Keep the SSH window online for live alerts. State can become stale during a disconnect. Recovery uses available logs and a short retry queue. Temporary prompts and some errors may disappear before reconnection. [Data and recovery](PRIVACY.md)

## How alerts work

| Source | What Chime detects | Result |
|---|---|---|
| Session logs | Main turn completions, structured questions and terminal failures written to the log | Uses each event’s rules. Questions work without `PreToolUse`. |
| Possible approval | Some permission requests, elevated commands or calls under stricter approval policies have no result after about 1.5 seconds. The command may already be running. | A silent indicator in Tasks, the status bar and the floating panel, with a separate filter and count. |
| Codex approval card | Windows accessibility checks confirm the same approval controls twice during an eligible tool call. | Uses project approval rules. The alert history shows **Codex approval card**. |
| Optional `PermissionRequest` | Codex runs a trusted approval hook, including in hidden chats. | Uses approval rules. Automatic review can also trigger the hook. Check the decision in Codex. |

Card detection depends on the default window title, a visible English or Simplified Chinese button group and an active tool call. Idle sessions, hidden or quickly dismissed cards, custom titles and changed layouts can prevent detection. If several candidates share a single-folder project, Chime can alert for the project alone without creating a conversation-specific pending task or opening a guessed conversation. It skips ambiguous projects. Trusted Chime approval hooks take priority. Card detection can still work when Codex reports a disabled, modified or untrusted hook.

## Optional approval hook

![Setup showing a connected built-in monitor with a pending remote hook and a trusted local hook](docs/setup.png)

1. In **Setup**, choose **Add approval alerts** or **Add remote approval hook** where Codex runs. The optional Linux hook needs system Python 3. Chime backs up existing configuration before adding `PermissionRequest` on a fresh install.
2. Review the target host, configuration path and command in the VS Code dialog. Choose **Trust and Reload Window** to let Codex reload the configuration in this window. With tasks in progress, choose **Trust and Reload Later**. If you cancel, return to **Review and trust hook** on the same host. Other open windows may still use older settings. Save your work and reload them individually as needed.
3. Select **Check again**. **Trusted** reflects the trust recorded by Codex. **Last approval event** shows when a request was received. To verify delivery, check that the time updates after a real approval request on that host.

Trust applies to all projects sharing that user's Codex configuration on the selected host. Chime offers to trust only its own managed alert script. Remote trust management in Setup requires locating the executable bundled with the official Codex extension. If detection fails, the version is too old, the command has changed or the check fails, open **Codex Settings → Hooks** or run `/hooks` on the same host, as the same user, with the same `CODEX_HOME`.

Existing `notify`, `PermissionRequest` and local `PreToolUse` integrations continue to work. Chime deduplicates events from logs and integrations. Choose **Update runtime** or **Repair integration** when prompted under **Setup** and check hook trust. If an older `codex-sound.ps1` forwards to another directory, update the complete set of scripts and audio files there too.

## Shortcuts

| VS Code shortcut | Action |
|---|---|
| `Ctrl+Alt+]` | Go to the next pending conversation, oldest requests first |
| `Ctrl+Alt+[` | Return to the previous conversation |
| `Ctrl+Alt+Shift+M` | Snooze or resume alerts |
| `Ctrl+Alt+Shift+J` | Toggle the floating panel |

Search for `Codex Chime` in VS Code Keyboard Shortcuts to change these bindings.

**Toggle presentation mode** in the Command Palette starts an untimed session or ends the current one. Chime hides the floating panel and conversation details while keeping task counts visible. Exiting manually or on a timer restores your alert preferences and makes conversation details visible again.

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

Fresh installs enable the first four event switches. Upgrades preserve your previous failure chime and repeat preferences. Starts, cancellations, failures, stalls, completion summaries and connection events require the session log monitor.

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
- **Completion alerts** default to each turn. Group completions by project or across projects over 5 or 10 seconds. Each source groups its own completions. When checking whether a project is idle, Chime skips conversations marked **Check status**. If the live monitor cannot confirm that the project is idle within 60 seconds, the alert expires. Cross-project summaries show only the total. Approvals and questions stay separate and take priority.
- Set an **approval recheck delay** of 1–3 seconds to skip resolved requests. **Alert after leaving** holds pending alerts while you view a conversation. It checks again after 15, 30 or 60 seconds away and expires after five minutes. Chime skips **Remind me again** for these deferred requests. For other requests, that setting can send one more reminder after 30, 60, 120 or 300 seconds.
- **No recent activity** flags conversations to check in Codex. You can enable an additional alert in Sounds.
- Expand **Voice, speed and phrases** to select a local voice and adjust speed and volume. Test each event separately. Use `{project}`, `{event}`, `{duration}` and `{time}` in phrases. Leave a phrase blank to restore its default.
- You can include conversation titles in speech. Cards use the primary monitor by default. You can target the source window’s monitor with a fallback to the primary display. Adjust width (280–520 px) and display time (3–60 seconds) or extend approval and question cards. Optional completion summaries show up to the first 100 characters of the reply.
- Under **Rules → Card size and behavior → Card appearance**, choose Dark (default), Light or Follow Windows. Hover to pause the dismissal timer. Click × or right-click to dismiss a card and keep the task pending. When Chime can only locate the project window, choose **Go to window**.
- **Remind later** replaces the automatic timeout alert for that request with one silent card. Chime skips the reminder if the request is resolved, the session is offline, quiet mode is active or cards are disabled. Review and decide approvals in Codex.

## Tasks and troubleshooting

The status bar separately counts running conversations and pending requests. One conversation can be running with multiple open requests. Under **Tasks → Live tasks**, search, group by project, pin a conversation or dismiss its current turn. Dismissed conversations return on their next turn. Chime silently restores earlier activity from logs modified in the last 24 hours. New events with reliable timestamps can trigger alerts during the first scan. Delayed writes, older records and very long turns can affect detection.

![Tasks with sample conversations grouped by project and pending requests in the Chinese interface](docs/tasks.png)

Click a live task name, **Open conversation** or a desktop card linked to a conversation to look up its VS Code window again. For local tasks, if Chime cannot identify that window, it opens the conversation in a Codex tab in the current window and keeps the original project name. This requires a compatible Codex editor.

The conversation menu can mute completions for this turn or for 30 minutes. **Tasks → Latest alert outcome** shows queued alerts, delivery and reasons for silence. Approvals under review wait before joining the pending count. When large logs prevent Chime from determining whether a question is still open, it holds the completion alert for that turn.

**Tasks → Floating panel** and **Rules → Flash the taskbar** are off by default. Drag the title bar to move the panel or collapse it to see counts only. The top menu offers a waiting filter, project groups, opacity, edge snapping, folding after five seconds away and hiding read completions after a minute.

**Alerts** tracks unread alerts separately from pending requests. When you mark alerts as read or clear history, unresolved approvals and questions stay in **Live tasks**. Chime checks for a response for up to 24 hours, even after the original alert drops out of the last 100 entries.

**Tasks → Alerts → Auto-read** is on by default. You can turn it off and use the manual read controls at any time.

- Open a conversation from an alert or switch to its Codex tab and stay focused for 1.5 seconds to mark existing alerts for that conversation and host as read. New completion alerts get their own timer. A brief visit or ambiguous identity leaves alerts unread.
- When session monitoring detects a new user message, it marks earlier completion alerts as read. The first answer to an asynchronous question group marks that alert as read. Outstanding questions stay pending. The built-in SSH monitor supports reply events. Older collectors lack this signal.
- Keep at least 60% of an alert visible in the focused list for two seconds to mark it as read. The Unread filter keeps these rows in place until you switch filters.

If local or remote monitoring stops, remote alert storage fails or required files are missing, the status bar shows **Chime · Setup error** in red. After at least 15 seconds, VS Code shows one notification per host and cause across all windows. Choose **Open setup** to jump to the affected control or **Remind in 30 min** to check back later. When Chime detects recovery, it clears the warning and cancels the reminder. Muting, quiet hours, Do Not Disturb and presentation mode pause these notifications.

The settings banner shows the highest priority issue. The number beside **Setup** counts items needing attention. Amber notices in settings cover partially inaccessible logs, installed hooks awaiting trust, runtime updates and pending window reloads. You can skip optional hooks on first use.

If Chime cannot read its settings, use a trusted workspace with presentation mode off. Choose **Open settings.json** to check the file’s syntax and permissions. For a **Remote alert storage error**, check read and write access to the local `codex-chime/remote/` directory.

Expand **Diagnostic log** to filter the last 100 events by outcome. Check the trigger, project source, duration, suppression reasons and channel results. **Setup** reports log reading and parsing, hook trust and runtime status. Choose **Simulate an event** to check the rules or **Test all channels** to hear an alert and see the card. You can also export a redacted report. Automatic trust checks use the Codex executable bundled with the OpenAI extension. Verify trust in Codex when automatic checks are unavailable.

## Removal and development

With default monitoring alone, uninstall directly. For managed hooks on each host, open **Setup** and select **Revoke trust**, then **Remove remote approval hook** or **Remove local approval hook**. Use **Disconnect** for older full integrations. Reload as prompted before uninstalling Chime. If you previously installed Codex Chime Remote, you can uninstall it separately on each SSH host. Manage custom hooks and forwarding scripts separately. [Retention and cleanup](PRIVACY.md)

Build on Windows with Node 24, npm and Windows PowerShell 5.1. Run `npm ci`, `npm test` and `npm run package`. Press F5 in VS Code to start the Extension Development Host. Use a separate `CODEX_HOME` for testing.

## Credits

[Codex Notifier](https://github.com/zis3c/Codex-notifier-vscode) and [AI CLI Complete Notify](https://github.com/ZekerTop/ai-cli-complete-notify) informed the handling of asynchronous questions and duplicate events. [Codex 会话通知](https://github.com/lengmo1996/codex-vscode-notifier) inspired the multi-window alerts, and [PeonPing](https://github.com/PeonPing/peon-ping) inspired the short-task filter.

Codex Chime is an independent community project released under the [MIT license](LICENSE).
