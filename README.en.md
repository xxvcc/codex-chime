# Codex Chime

[中文](README.md) · [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Longlan.codex-chime) · [Download a published VSIX](https://github.com/xxvcc/codex-chime/releases/latest) · [Privacy](PRIVACY.md)

**One chime means Codex finished a turn. Two mean it needs your reply.** Choose sounds, volume, speech and desktop cards per project. Open **Alert history** to check a missed alert and return to the conversation.

## 1.12.0 · Choose how each event alerts you

In **Sounds**, click an event to choose a chime, voice alerts or desktop notifications. The switch on the right pauses the event and keeps your choices. The main switch controls both local VS Code and Remote-SSH alerts.

In **Setup → Codex integration**, turn off **Remote monitoring** to stop collection, alerts and reminders in all SSH workspaces. Local monitoring continues and existing history stays visible. Turning off **Monitor session logs** pauses both monitors and preserves your remote preference. Separately configured Windows hooks and notify can still run.

Chime alerts for main turns submitted through the Codex extension in VS Code. Resume a desktop or CLI conversation in the extension and send a message to get alerts for that turn. Continuing elsewhere, including in an integrated terminal, is filtered out. Viewing a conversation never qualifies on its own.

**How it works**

The monitor matches a submit record in the Codex extension log to the conversation ID and start time. It checks the turn ID when available. If the ID is missing, Chime waits briefly for the log to catch up. Only a unique submission within a narrow time window can qualify by UUIDv7 creation time. Near-simultaneous submissions in the same thread can still be misclassified. Missing, conflicting or changed logs can suppress alerts. Native Windows hooks and notify independently check the registered window, extension process and current turn. Custom installation paths or executables and restricted process access can silence this channel.

Use **Desktop alerts** to manage Windows notification cards for VS Code sessions. History hides entries from other clients and older entries whose source cannot be verified, including older SSH records without a VS Code filter flag. Normal retention still applies. Requests without per-turn verification cannot restart reminders.

**Return to a conversation from a desktop card.** The dark card shows the task, project and remote host. Choose **Open chat** to return to Codex. Choose **Remind later** on a question or approval to see the card again in five minutes if the request is still pending.

**Catch more alerts during startup and reconnection.** Chime checks for tasks that finish during the first scan. If some logs are unavailable, other sessions stay active. Chime can verify queued remote alerts even after the task leaves the recent list.

**Keep pending requests accurate.** Questions stay open when Codex adds context to a conversation. When a file change starts, a tool returns a large result or a turn fails, Chime checks which approval reminders to stop.

**Check delivery.** Open **Alert history** to see the newest alerts first. Use the arrow on the right to check sound, speech, desktop cards and other channels.

**Install Chime once on Windows.** When you open a trusted Linux project in VS Code over Remote-SSH, Chime reads session logs on the host and delivers chimes, speech and desktop cards on Windows.

**Session monitoring works by default without hooks.** Windows can also recognize visible Codex approval cards. For background conversations, add the optional approval hook separately on Windows or on a specific SSH host. Chime uses the standard Codex startup process without an extra launcher. Codex handles commands, file changes and permission requests under your existing policies.

![Turn complete with chime, volume, voice and desktop settings expanded in the Chinese interface](docs/sounds.png)

## Get started

Use Windows 10 or 11, Windows PowerShell 5.1 and VS Code 1.95 or later. Speech uses an installed Windows voice.

1. Search for `@id:Longlan.codex-chime` in Extensions and install Codex Chime by Longlan locally on Windows. For offline setup, open `codex-chime-1.12.0.vsix` using **Install from VSIX**. Reload the window when prompted.
2. Open a trusted project, click **Chime** in the status bar and select **English**. Check that **Setup → Monitor session logs** is on and that Codex writes session logs.
3. Use **Setup → Runtime → Test all channels** to check the chime, voice and desktop card. Start a task in the Codex extension in VS Code to verify live alerts.

**Upgrading to 1.12.0?** If you turned off Remote-SSH previously, it stays off. Local alerts now follow global and project rules without a separate source switch. Update Chime on Windows and reload all local and SSH windows. If you use hooks or notify, update the runtime files in **Setup** and review hook trust so older scripts stop applying outdated rules. You can keep your sounds, project preferences and the remote approval script from 1.5.4. If you installed `codex-chime-local.codex-chime`, uninstall that older build first and keep your Chime data directory.

### Remote-SSH

1. Connect to Linux using Remote-SSH and open a trusted project folder. Keep **Monitor session logs** and **Remote monitoring** enabled.
2. In the SSH window, open **Chime → Setup** and check the host, **Built-in monitor** status and latest heartbeat. Select **Test remote connection**, then start a task using the Codex extension in that SSH window.
3. If startup fails, check that the host can launch a terminal, write temporary files and run Node.js 18 or later. Chime tries the Node.js runtime bundled with VS Code Server first, then the system runtime. Select **Check again** after fixing the problem.

Chime reads `$CODEX_HOME/sessions` or `~/.codex/sessions` on Linux. For custom locations, open **User Settings (JSON)** on Windows. Map each SSH alias to the absolute Linux path of the directory containing `sessions`. Save and select **Check again** in the corresponding window.

```json
{
  "codexChime.remoteHomes": {
    "dev-linux": "/srv/dev/.codex"
  }
}
```

**Separate collector compatibility.** With the default home, if the built-in monitor fails to start, Chime tries an installed copy of Codex Chime Remote. It accepts only collectors that confirm they verify VS Code submissions per turn. Setup shows **Compatibility mode** when connected. If the versions are incompatible, restore the built-in monitor. Hosts listed in `codexChime.remoteHomes` use only the built-in monitor so an older collector cannot select another directory. The built-in monitor also recognizes the old `codexChimeRemote.codexHome` user setting if VS Code exposes it locally. If you set a custom path only on the remote host, add it under that host’s alias on Windows.

The built-in monitor runs in a dedicated hidden terminal and sends Codex extension events for the current workspace roots over the existing SSH connection. Opening a conversation from a remote alert targets the matching SSH window and requires a compatible Codex editor. Keep the SSH window online for live alerts. State can become stale during a disconnect. Recovery uses available logs and a short retry queue. Temporary prompts and some errors may disappear before reconnection. [Data and recovery](PRIVACY.md)

## How alerts work

| Source | What Chime detects | Result |
|---|---|---|
| Session logs | Main turn completions, structured questions and terminal failures written to the log | Uses each event’s rules. Questions work without `PreToolUse`. |
| Possible approval | Some permission requests, elevated commands or calls under stricter approval policies have no result after about 1.5 seconds. The command may already be running. | A silent status bar indicator with a separate count. |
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
| `Ctrl+Alt+Shift+M` | Pause or resume alerts |

Search for `Codex Chime` in VS Code Keyboard Shortcuts to change this shortcut.

- **Enable alerts** controls all projects. Turning it off stops chimes and speech, closes alert cards and cancels queued alerts, snoozes and timeout reminders. When you turn it back on, only new events trigger alerts. Your project and sound settings stay in place, and you can still preview sounds.
- While the header shows “Saving alert settings…”, you can change the switch again. Your last choice takes effect. If saving fails, Chime shows an error and reloads the saved setting. If you see “Alert status unknown”, follow the prompt to check the settings file.
- **Pause alerts** for 15 minutes, 30 minutes or 1 hour. The header shows the end time. Choose **Resume alerts** to end a pause early. If you turn off the main switch during a pause, the timer will leave it off.
- Project names, alert history and pending counts stay visible during a pause. Keep this in mind when sharing your screen.

## Project names and sounds

Under **Sounds → Scope**, add a project and set separate display and spoken names. Two folders named `api` can become “Store API” and “Billing API”. Use **Test name** to hear the result.

- Chime checks Codex conversation tabs and sidebar activity markers in the current window. It can fall back to the longest workspace root matching the session directory. Sidebar markers may be missing or stale on some versions. Existing integrations can also use the process tree to locate the window.
- Project profiles start with a copy of the global sounds. The most specific matching folder wins. A 30-minute project pause silences completion alerts and approvals that can only be matched to the project. Approvals tied to a specific conversation can still alert you. **Use defaults** removes that project’s overrides.
- Choose Classic, Marimba or Glass chimes or a local 16-bit mono or stereo PCM WAV up to 3 seconds and 4 MB. You can still preview sounds while alerts are paused. Exported JSON sound packs include custom audio and remember whether timeout reminders inherit the original prompt settings.

## Choose your alerts

In **Sounds**, each event starts collapsed. Use the switch on the right to turn off just that event and keep its settings. Click the event name or arrow to show three independent switches.

- **Chime** lets you choose a sound, preview it and adjust its volume. Turning it back on restores the previous volume. Chimes set to zero in older versions stay off until you turn them on. If no volume was saved, they start at 100%.
- **Voice alerts** and **Desktop alerts** each follow their global default until you change that switch for the event. The other switch keeps its own setting.
- Turning off the last alert channel also turns off the event. When you turn the event back on, it keeps that last channel. If a change to global defaults left it without an active channel, the panel prompts you to choose one.

Themes change the sounds for **Turn complete**, **Approval request** and **Question**. Importing an older pack with just these three events preserves the other event settings.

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
- **Completion alerts** default to each turn. Group completions by project or across projects over 5 or 10 seconds. Each source groups its own completions. When checking whether a project is idle, Chime excludes stalled conversations with no pending requests. If the live monitor cannot confirm that the project is idle within 60 seconds, the alert expires. Cross-project summaries show only the total. Approvals and questions stay separate and take priority.
- Set an **approval recheck delay** of 1–3 seconds to skip resolved requests. **Alert after leaving** holds pending alerts while you view a conversation. It checks again after 15, 30 or 60 seconds away and expires after five minutes. Chime skips **Remind me again** for these deferred requests. For other requests, that setting can send one more reminder after 30, 60, 120 or 300 seconds.
- Set the threshold under **No recent activity** and enable **Possibly stalled** in Sounds. Check actual progress in Codex.
- Expand **Voice, speed and phrases** to select a local voice and adjust speed and volume. Test each event separately. Use `{project}`, `{event}`, `{duration}` and `{time}` in phrases. Leave a phrase blank to restore its default.
- You can include conversation titles in speech. Cards use the primary monitor by default. You can target the source window’s monitor with a fallback to the primary display. Adjust width (280–520 px) and display time (3–60 seconds) or extend approval and question cards. Optional completion summaries show up to the first 100 characters of the reply.
- Under **Rules → Card size and behavior → Card appearance**, choose Dark (default), Light or Follow Windows. Hover to pause the dismissal timer. Click × or right-click to dismiss a card and keep the task pending. When Chime can only locate the project window, choose **Go to window**.
- **Remind later** replaces the automatic timeout alert for that request with one silent card. Chime skips the reminder if the request is resolved, the session is offline, quiet mode is active or cards are disabled. Review and decide approvals in Codex.

## Alert history and troubleshooting

The status bar shows the number of pending requests. Use **Alert history** to filter by Delivered, In progress or Undelivered. Chime silently restores earlier activity from logs modified in the last 24 hours. New events with reliable timestamps can trigger alerts during the first scan. Delayed writes, older records and very long turns can affect detection.

![Alert history showing channel results, reasons for silence and pending requests in Chinese](docs/history.png)

Click a row marked ↗ in Alert history or a desktop card linked to a conversation to look up its VS Code window again. For local tasks, if Chime cannot identify that window, it opens the conversation in a Codex tab in the current window and keeps the original project name. This requires a compatible Codex editor.

Each row shows the delivery result or the reason an alert was silent. Delivered approvals and questions can still be pending. Approvals under review wait before joining the pending count. When large logs prevent Chime from determining whether a question is still open, it holds the completion alert for that turn.

**Rules → Flash the taskbar** is off by default.

Chime keeps the last 100 alerts locally. Viewing history, opening a conversation or clearing history leaves reminders for unresolved requests in place. After an entry is removed, checks can continue for up to 24 hours from the original alert.

If local or remote monitoring stops, remote alert storage fails or required files are missing, the status bar shows **Chime · Setup error** in red. After at least 15 seconds, VS Code shows one notification per host and cause across all windows. Choose **Open setup** to jump to the affected control or **Remind in 30 min** to check back later. When Chime detects recovery, it clears the warning and cancels the reminder. Disabling or pausing alerts, Silent mode, quiet hours and Do Not Disturb also suppress these notifications.

The settings banner shows the highest priority issue. The number beside **Setup** counts items needing attention. When history or receipts are temporarily unavailable, Chime keeps the last readable records and retries automatically. Amber notices in settings cover partially inaccessible logs, installed hooks awaiting trust, runtime updates and pending window reloads. You can skip optional hooks on first use.

If Chime cannot read its settings, open a trusted workspace and choose **Open settings.json** to check the file’s syntax and permissions. For a **Remote alert storage error**, check read and write access to the local `codex-chime/remote/` directory.

**Setup** shows log activity, hook trust and runtime status. Choose **Test all channels** to hear the chime and speech and see the desktop card. You can also export a redacted diagnostic report. Automatic trust checks use the Codex executable bundled with the OpenAI extension. Verify trust in Codex when automatic checks are unavailable.

## Removal and development

With default monitoring alone, uninstall directly. For managed hooks on each host, open **Setup** and select **Revoke trust**, then **Remove remote approval hook** or **Remove local approval hook**. Use **Disconnect** for older full integrations. Reload as prompted before uninstalling Chime. If you previously installed Codex Chime Remote, you can uninstall it separately on each SSH host. Manage custom hooks and forwarding scripts separately. [Retention and cleanup](PRIVACY.md)

Build on Windows with Node 24, npm and Windows PowerShell 5.1. Run `npm ci`, `npm test` and `npm run package`. Press F5 in VS Code to start the Extension Development Host. Use a separate `CODEX_HOME` for testing.

## Credits

[Codex Notifier](https://github.com/zis3c/Codex-notifier-vscode) and [AI CLI Complete Notify](https://github.com/ZekerTop/ai-cli-complete-notify) informed the handling of asynchronous questions and duplicate events. [Codex 会话通知](https://github.com/lengmo1996/codex-vscode-notifier) inspired the multi-window alerts, and [PeonPing](https://github.com/PeonPing/peon-ping) inspired the short-task filter.

Codex Chime is an independent community project released under the [MIT license](LICENSE).
