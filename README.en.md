# Codex Chime

[中文](README.md) · [Download v0.5.2](https://github.com/xxvcc/codex-chime/releases/tag/v0.5.2) · [Privacy](PRIVACY.md)

A local Windows extension for VS Code. One chime marks the end of a main Codex turn. Two chimes signal a question or an approval request. Pick separate sounds for your projects and see why any notification played or stayed quiet.

![Chime in action with example projects](docs/preview.gif)

## Setup

1. Use Windows 10 or 11, Windows PowerShell 5.1, VS Code 1.95 or newer, and a version of Codex with hooks. Download the VSIX from GitHub Releases.
2. In VS Code, select **Extensions → Install from VSIX**, open a trusted local folder and click **Chime** in the status bar. Select **English** from the language menu. After an upgrade, run **Developer: Reload Window** in existing windows.
3. In **Setup**, connect the extension or update the existing player when prompted. Chime backs up any existing config.toml before editing its integration. Other custom notify commands require manual coordination.
4. Review the PermissionRequest and PreToolUse commands in Codex Settings → Hooks or the CLI's `/hooks` screen. Start a new session after trusting the commands. Automatic trust checks use the Codex executable bundled with the OpenAI VS Code extension.

## Controls

For a single local folder, Chime uses the originating VS Code window's folder name for voice alerts, cards and new history entries, even when you resume an older conversation. Background tasks and delayed reminders keep that project when you switch windows. Command-line sessions, multi-root workspaces and events without a verified window use the working directory supplied by Codex.

- **Sounds** supports global settings and project overrides. A project copies the global values when created. The longest matching path wins. Select Classic, Marimba or Glass chimes, or load local 16-bit mono or stereo PCM WAV files up to 3 seconds and 4 MB. Previews bypass snooze. Exported JSON themes include custom audio, event switches and volume.
- **Rules** controls focus suppression, short-turn filtering, desktop cards, offline speech and one additional reminder after 30, 60, 120 or 300 seconds. These options start off. Voice alerts use an installed Windows voice matching the selected language.
- **History** shows the last 100 events and filtering decisions. Chime suppresses subagent completions, unrecognized sessions and duplicate events. It checks for outstanding structured questions before playing a completion chime.
- **Setup** checks hook status, audio paths, Windows PowerShell and local speech. A custom window title or two projects with identical folder names can prevent the desktop card from finding a unique target for click-to-focus.

Codex session formats vary by version. Pending checks depend on available event identifiers and turn data. The extension uses local Codex files. Remote workspaces and Linux or macOS hosts are outside this release's tested scope.

## Testing notifications

Under **Chime → Setup → Runtime**, select **Test desktop alert** and click the card to check window switching. The original window is checked again on click. A closed window, a custom window title or identical workspace names can prevent a match. **Test voice** reads a short test phrase in the selected language. Neither test writes to history or schedules another alert.

If a custom sound is missing, desktop cards, voice and delayed reminders can still run. Choose a new sound file if History reports a sound failure.

## Removal and development

Turn off notifications to mute the player across windows. Disconnect from Setup before uninstalling to remove the configuration entries created by Chime. Pre-existing integrations remain managed by their original configuration. See [Privacy](PRIVACY.md) for local data locations.

Build on Windows with Node 24 and npm. Run `npm ci`, `npm test` and `npm run package`. Use a temporary CODEX_HOME for testing. This independent project is distributed under the [MIT license](LICENSE).
