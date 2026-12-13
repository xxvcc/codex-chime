# Codex Chime

[中文](README.md) · [Download Windows prerelease v0.8.0](https://github.com/xxvcc/codex-chime/releases/tag/v0.8.0) · [Privacy](PRIVACY.md)

One chime marks the end of a main Codex turn. Two chimes signal a question or approval request. Customize sounds by project and use **Tasks** to check unread alerts and requests still waiting for you.

![Earlier version of Chime with example projects](docs/preview.gif)

The animation and screenshots show an earlier version. [Sounds](docs/sounds.png) · [Rules](docs/rules.png)

## Install or upgrade

1. Use Windows 10 or 11, Windows PowerShell 5.1, VS Code 1.95 or newer and a version of Codex that supports hooks. Speech requires an installed Windows voice.
2. Download the v0.8.0 VSIX. Select **Extensions → Install from VSIX** in VS Code, then run **Developer: Reload Window** in each project window.
3. Open a trusted local project, click **Chime** in the status bar and select **English**. In **Setup**, choose **Connect Codex** on first use or **Update runtime** when prompted after an upgrade. If an older `codex-sound.ps1` forwards to another directory, update the complete set of scripts and audio files in that directory too.
4. Review and trust Chime’s `PermissionRequest` and `PreToolUse` commands in **Codex Settings → Hooks** or the CLI’s `/hooks`. Run **Setup → Runtime → Test all channels** and check live alerts in a new conversation.

Chime reuses existing Chime integrations and backs up `config.toml` before editing it. Setup flags conflicts with custom `notify` commands.

## Project names and sounds

Under **Sounds → Scope**, add a project and set separate display and spoken names. Two folders named `api` can become “Store API” and “Billing API”. Use **Test name** to hear the result.

- Single-folder windows keep the originating project when you resume an older conversation or switch windows. Multi-root workspaces use the longest root matching the Codex working directory. Command-line sessions and unidentified windows use the session directory.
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

- **Events**. `notify` handles turn completion. Chime filters subagent completions, duplicates and unverified completion events. `PermissionRequest` handles approvals. `PreToolUse` detects `request_user_input` and `request_user_input_async`. An outstanding asynchronous question suppresses the same turn’s completion sound.
- **Queue and reminders**. Sounds and speech queue with priority for approval requests and questions. Optional grouping combines completion alerts from the same project entering the audio queue within 600 ms. You can skip short turns or request one more alert after 30, 60, 120 or 300 seconds if the request is still pending.
- **Voice alerts**. Expand **Voice, speed and phrases** to select a local voice and adjust speed and volume. Test each event separately. Use `{project}`, `{event}`, `{duration}` and `{time}` in phrases. Leave a phrase blank to restore its default.
- **Desktop alerts**. Expand **Card size and behavior** to adjust width (280–520 px) and display time (3–60 seconds) or extend approval and question cards. Completion summaries are off by default. Enabling them shows up to the first 100 characters of the reply on screen.

## Tasks and troubleshooting

**Tasks** tracks unread alerts separately from pending requests. Marking an alert read leaves its pending status to the local session check, which tracks requests for up to 24 hours. Click a card or **Go to project** to try to reopen the conversation in the original window. This requires the original extension host and a compatible Codex conversation editor. Closing or reloading the window can invalidate older links to prevent switching to another project with the same name.

Expand **Diagnostic log** to filter the last 100 events. Check project source, duration, suppression reasons and individual channel results. **Setup** checks hook trust, runtime path, audio output, installed voices, queue depth and recent failures. Test desktop and voice alerts individually or export a redacted report. Automatic trust checks use the Codex executable bundled with the OpenAI extension. Verify trust in Codex when automatic checks are unavailable.

## Removal and development

Select **Setup → Disconnect** before uninstalling to remove Chime’s configuration entries. Manage earlier custom integrations separately. See [Privacy](PRIVACY.md) for retention and cleanup.

Build on Windows with Node 24, npm and Windows PowerShell 5.1. Run `npm ci`, `npm test` and `npm run package`. Use a temporary CODEX_HOME for testing. This independent project uses the [MIT license](LICENSE).
