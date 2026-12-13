# Codex Chime

[中文](README.md) · [Download Windows prerelease v0.9.5](https://github.com/xxvcc/codex-chime/releases/tag/v0.9.5) · [Privacy](PRIVACY.md)

One chime marks a completed Codex turn. Two chimes signal a question, or an approval request if you opt in. Customize sounds by project, track progress in **Tasks** or the floating panel, and click a task to return to its conversation.

![Earlier version of Chime with example projects](docs/preview.gif)

The animation and screenshots show an earlier version. [Sounds](docs/sounds.png) · [Rules](docs/rules.png)

## Install or upgrade

1. Use Windows 10 or 11, Windows PowerShell 5.1, VS Code 1.95 or newer and a version of Codex that writes local session logs. Speech requires an installed Windows voice.
2. Download `codex-chime-0.9.5.vsix`. Select **Extensions → Install from VSIX** in VS Code, then run **Developer: Reload Window** in each project window.
3. Open a trusted local project, click **Chime** in the status bar and select **English**. **Setup → Monitor session logs** is on by default. Completion and question alerts work without editing `config.toml` or trusting hooks. Run **Setup → Runtime → Test all channels**, then check live alerts in a new conversation.

For **optional approval alerts** on a fresh install, choose **Setup → Add approval alerts** and confirm. Chime backs up any existing `config.toml` and adds only `PermissionRequest`. Review and trust this command in **Codex Settings → Hooks** or the CLI’s `/hooks`. Two chimes mean the hook received a request. Automatic review can trigger it too. Check the decision in Codex. Your permission and approval policies still apply.

**Upgrading from an earlier release?** Existing `notify`, `PermissionRequest` and `PreToolUse` integrations continue to work. Chime deduplicates events received through both logs and existing integrations. Choose **Update runtime** or **Repair integration** when prompted under **Setup** and check hook trust. If an older `codex-sound.ps1` forwards to another directory, update the complete set of scripts and audio files there too.

## Project names and sounds

Under **Sounds → Scope**, add a project and set separate display and spoken names. Two folders named `api` can become “Store API” and “Billing API”. Use **Test name** to hear the result.

- For log events, Chime first looks for a single window with the matching Codex conversation editor tab. In a multi-root workspace or with no matching tab, it tries the longest unique workspace root matching the working directory. If multiple windows show the same conversation or the match is uncertain, Chime uses the session directory. Existing integrations can also identify the originating window by its process tree.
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
- **Queue and reminders**. Sounds and speech queue with priority for approval requests and questions. Optional grouping combines completion alerts from the same project entering the audio queue within 600 ms. You can skip short turns or request one more alert after 30, 60, 120 or 300 seconds if the request is still pending.
- **Voice alerts**. Expand **Voice, speed and phrases** to select a local voice and adjust speed and volume. Test each event separately. Use `{project}`, `{event}`, `{duration}` and `{time}` in phrases. Leave a phrase blank to restore its default.
- **Desktop alerts**. Expand **Card size and behavior** to adjust width (280–520 px) and display time (3–60 seconds) or extend approval and question cards. Completion summaries are off by default. Enabling them shows up to the first 100 characters of the reply on screen.

## Tasks and troubleshooting

The status bar counts running tasks and pending requests. **Tasks → Live tasks** shows the project, elapsed time and status for running, waiting, completed, failed and cancelled turns. Log writes can lag. On startup, Chime restores state from a limited portion of logs modified in the past 24 hours and skips old alerts. Earlier events may be missing.

**Tasks → Floating panel** and **Rules → Flash the taskbar** are off by default. Drag, pin or collapse the panel and mark alerts read. Click a task, a card or **Go to project** to return to the conversation. Navigation requires the original extension host and a compatible Codex conversation editor. Closing or reloading the window can invalidate older links.

**Alerts** tracks unread alerts separately from pending requests. After you mark an alert read, Chime continues checking the local session for a response for up to 24 hours.

Expand **Diagnostic log** to filter the last 100 events. Check the trigger, project source, duration, suppression reasons and individual channel results. **Setup** checks hook trust, runtime path, audio output, installed voices, queue depth and recent failures. Test desktop and voice alerts individually or export a redacted report. Automatic trust checks use the Codex executable bundled with the OpenAI extension. Verify trust in Codex when automatic checks are unavailable.

## Removal and development

Log-only users can uninstall directly. For Chime-managed integrations, first select **Remove approval hook** or **Disconnect** in **Setup**. Manage earlier custom integrations separately. See [Privacy](PRIVACY.md) for retention and cleanup.

Build on Windows with Node 24, npm and Windows PowerShell 5.1. Run `npm ci`, `npm test` and `npm run package`. Use a temporary CODEX_HOME for testing. This independent project uses the [MIT license](LICENSE).
