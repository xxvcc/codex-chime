# Codex Chime

[中文](README.md) · [Download Windows prerelease v0.9.10](https://github.com/xxvcc/codex-chime/releases/tag/v0.9.10) · [Privacy](PRIVACY.md)

One chime marks a completed Codex turn. Two chimes signal a question, or an approval request if you opt in. Customize sounds by project, track progress in **Tasks** or the floating panel, and click a task to return to its conversation.

![Earlier version of Chime with example projects](docs/preview.gif)

The animation and screenshots show an earlier version. [Sounds](docs/sounds.png) · [Rules](docs/rules.png)

## Install or upgrade

1. Use Windows 10 or 11, Windows PowerShell 5.1, VS Code 1.95 or newer and a version of Codex that writes local session logs. Speech requires an installed Windows voice.
2. Download `codex-chime-0.9.10.vsix`. Select **Extensions → Install from VSIX** in VS Code, then run **Developer: Reload Window** in each project window.
3. Open a trusted local project, click **Chime** in the status bar and select **English**. **Setup → Monitor session logs** is on by default. Completion and question alerts work without editing `config.toml` or trusting hooks. Run **Setup → Runtime → Test all channels**, then check live alerts in a new conversation.

For **optional approval alerts** on a fresh install, choose **Setup → Add approval alerts** and confirm. Chime backs up any existing `config.toml` and adds only `PermissionRequest`. Review and trust this command in **Codex Settings → Hooks** or the CLI’s `/hooks`. Two chimes mean the hook received a request. Automatic review can trigger it too. Check the decision in Codex. Your permission and approval policies still apply.

**Upgrading from an earlier release?** Existing `notify`, `PermissionRequest` and `PreToolUse` integrations continue to work. Chime deduplicates events received through both logs and existing integrations. Choose **Update runtime** or **Repair integration** when prompted under **Setup** and check hook trust. If an older `codex-sound.ps1` forwards to another directory, update the complete set of scripts and audio files there too.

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
- Project profiles start with a copy of the global sounds. The most specific matching folder wins. Set each event’s switch, chime, volume and sound independently. You can pause a project’s completion alerts for 30 minutes. **Use defaults** removes that project’s overrides.
- Choose Classic, Marimba or Glass chimes or a local 16-bit mono or stereo PCM WAV up to 3 seconds and 4 MB. Previews bypass snooze. Exported JSON sound packs include custom audio.

## Rules

| Mode | Effect on enabled channels |
|---|---|
| Normal | Follow current channel settings |
| Office | Mute speech |
| Meeting | Show desktop cards only |
| Focus | Mute completion audio and keep approval and question alerts |
| Silent | Pause all alerts throughout the day until you change modes |

Quiet hours use local time and can cross midnight. Clear either time or set both times equal to turn scheduling off. Following Windows Do Not Disturb requires a build that exposes notification status. Local quiet hours work independently. When quieting the foreground window, you can choose whether to include approvals and questions.

- **Events**. Chime detects main turn completions, `request_user_input` and `request_user_input_async`. It filters subagent and unverified completions. Pending questions can span turns and suppress completion sounds until answered. A long-running command alone never triggers an approval alert.
- **Completion alerts** default to each turn. Group completions by project or across projects over 5 or 10 seconds. Project summaries expire if the live monitor cannot confirm 60 seconds into the wait that the project has settled. Cross-project summaries show only the total. Approval requests and questions stay separate and take priority.
- **Timing**. Set an approval recheck delay of 1–3 seconds to skip resolved requests. **Alert after leaving** holds pending alerts while you view the conversation. It checks again after 15, 30 or 60 seconds away and expires after five minutes. You can also request one more reminder after 30, 60, 120 or 300 seconds.
- **Failures and inactivity**. Enable a sound for confirmed failures. Cancellations stay quiet. **No recent activity** flags conversations to check in Codex when progress logs have been quiet for a while.
- **Voice alerts**. Expand **Voice, speed and phrases** to select a local voice and adjust speed and volume. Test each event separately. Use `{project}`, `{event}`, `{duration}` and `{time}` in phrases. Leave a phrase blank to restore its default.
- **Titles and cards**. Optionally include conversation titles in speech. Cards use the primary monitor by default. You can target the source window’s monitor with a fallback to the primary display. Adjust width (280–520 px) and display time (3–60 seconds) or extend approval and question cards. Optional completion summaries show up to the first 100 characters of the reply.

## Tasks and troubleshooting

The status bar separately counts running conversations and pending requests. One conversation can be running with multiple open requests. Under **Tasks → Live tasks**, search, group by project, pin a conversation or dismiss its current turn. Dismissed conversations return on their next turn. On startup, Chime silently restores partial state from logs modified in the last 24 hours. Delayed writes, older records and very long turns can affect detection.

Click a live task name or **Open conversation** to look up its VS Code window again. If Chime cannot identify that window, it opens the conversation in a Codex tab in the current window and keeps the original project name. This requires a compatible Codex editor. Desktop notification cards still require the original window.

**Tasks → Floating panel** and **Rules → Flash the taskbar** are off by default. Drag the title bar to move the panel or collapse it to see counts only. The top menu offers a waiting filter, project groups, opacity, edge snapping, folding after five seconds away and hiding read completions after a minute.

**Alerts** tracks unread alerts separately from pending requests. After you mark an alert read, Chime continues checking the local session for a response for up to 24 hours.

Expand **Diagnostic log** to filter the last 100 events by outcome. Check the trigger, project source, duration, suppression reasons and channel results. **Setup** reports log reading and parsing, hook trust and runtime status. Choose **Simulate an event** to check the rules or **Test all channels** to hear an alert and see the card. You can also export a redacted report. Automatic trust checks use the Codex executable bundled with the OpenAI extension. Verify trust in Codex when automatic checks are unavailable.

## Removal and development

Log-only users can uninstall directly. For Chime-managed integrations, first select **Remove approval hook** or **Disconnect** in **Setup**. Manage earlier custom integrations separately. See [Privacy](PRIVACY.md) for retention and cleanup.

Build on Windows with Node 24, npm and Windows PowerShell 5.1. Run `npm ci`, `npm test` and `npm run package`. Use a temporary CODEX_HOME for testing. This independent project uses the [MIT license](LICENSE).
