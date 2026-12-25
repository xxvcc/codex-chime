'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

// Invoked as /bin/sh -c <script> chime <private directory> <loader> <payload digest>.
const bootstrapShell = String.raw`umask 077
PATH=/usr/bin:/bin
LC_ALL=C
export PATH LC_ALL
unset CDPATH ENV BASH_ENV LD_PRELOAD LD_LIBRARY_PATH NODE_OPTIONS NODE_PATH
[ "$(uname -s)" = Linux ] || exit 1
case "$1$3" in *[!a-z0-9/-]*) exit 1 ;; esac
printf '%s' "$1" | grep -Eq '^/tmp/codex-chime-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' || exit 1
printf '%s' "$3" | grep -Eq '^[a-f0-9]{64}$' || exit 1
mkdir -m 700 -- "$1" 2>/dev/null || exit 1
cd "$1" || exit 1
trap 'exit 1' HUP INT TERM
trap 'rm -f failure ready; [ "$1" -ef . ] && rmdir "$1" 2>/dev/null' EXIT

# The pty host normally runs inside the current VS Code Server's own Node.
# Only use an already running server or a system executable, never a PATH entry.
server_node=$(readlink "/proc/$PPID/exe" 2>/dev/null)
case "$server_node" in
    */node)
        server_dir=$(dirname "$server_node")
        [ -x "$server_dir/bin/code-server" ] && [ -f "$server_dir/out/server-main.js" ] || server_node=''
        ;;
    *) server_node='' ;;
esac
uid=$(id -u)
for node in "$server_node" /usr/bin/node /usr/local/bin/node; do
    [ -f "$node" ] && [ -x "$node" ] || continue
    if [ "$node" != "$server_node" ]; then
        [ "$(stat -Lc %u "$node")" = 0 ] || continue
    fi
    case "$(stat -Lc %u "$node")" in 0|"$uid") ;; *) continue ;; esac
    case "$(stat -Lc %a "$node")" in *[2367]?|*[2367]) continue ;; esac
    env -i PATH="$PATH" "$node" -e 'process.exit(parseInt(process.versions.node, 10) >= 18 ? 0 : 1)' >/dev/null 2>&1 || continue
    : > ready || exit 1
    exec env -i PATH="$PATH" HOME="$HOME" USER="$USER" LANG=C.UTF-8 \
        CODEX_HOME="$CODEX_HOME" VSCODE_AGENT_FOLDER="$VSCODE_AGENT_FOLDER" "$node" -e "$2" "$1" "$3"
done
printf runtime > failure
sleep 3
exit 1`;

const extensionId = 'openai.chatgpt';
const extensionUuid = '90b52117-6fd1-4f1c-9e14-256bd6e21d79';

// An installation can be in a custom server directory. Do not follow
// redirects inside the extension, or run programs writable by other users.
function trustedPath(file, directory = false) {
    if (!path.isAbsolute(file) || path.normalize(file) !== file || /[\x00-\x1f]/.test(file)) return false;
    const uid = process.getuid();
    for (let item = file; item !== '/'; item = path.dirname(item)) {
        const stat = fs.lstatSync(item);
        if (stat.uid !== uid && stat.uid !== 0) return false;
        if (item === file && !directory ? !stat.isFile() : !stat.isDirectory()) return false;
        if (stat.mode & 0o022) {
            // A private installation may sit below a root-owned sticky /tmp.
            if (item === file || stat.uid !== 0 || !(stat.mode & 0o1000)) return false;
        }
    }
    return true;
}

function trustedFile(file, executable = false) {
    if (!trustedPath(file)) return false;
    if (executable) fs.accessSync(file, fs.constants.X_OK);
    return true;
}

function metadata(file) {
    if (!trustedFile(file) || fs.statSync(file).size > 4 * 1024 * 1024) return;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function registeredExtension(directory) {
    const index = metadata(path.join(directory, 'extensions.json'));
    if (!Array.isArray(index)) return;
    const entries = index.filter(entry => entry.identifier?.id === extensionId);
    if (entries.length !== 1) return;
    const entry = entries[0];
    if (entry.identifier.uuid && entry.identifier.uuid !== extensionUuid) return;
    if (entry.location?.scheme !== 'file' || typeof entry.relativeLocation !== 'string') return;
    const folder = path.join(directory, entry.relativeLocation);
    if (folder !== entry.location.path || path.basename(folder) !== entry.relativeLocation) return;
    return folder;
}

async function locateExtension(server, root, home) {
    const cli = path.join(server, 'bin', 'code-server');
    if (!trustedFile(cli, true) || !trustedFile(process.execPath, true) ||
        !trustedFile(path.join(server, 'out', 'server-main.js'))) return;
    const { stdout } = await promisify(execFile)(cli, ['--locate-extension', extensionId], {
        cwd: server, timeout: 4000, maxBuffer: 65536,
        env: { PATH: '/usr/bin:/bin', HOME: home, VSCODE_AGENT_FOLDER: root }
    });
    const locations = stdout.trim().split(/\r?\n/).filter(line => path.isAbsolute(line));
    if (locations.length === 1) return locations[0];
}

function codexPath(directory, folder) {
    if (!folder || path.dirname(folder) !== directory) return;
    const match = /^openai\.chatgpt-(\d+\.\d+\.\d+)(?:-linux-(x64|arm64))?$/.exec(path.basename(folder));
    if (!match || (match[2] && match[2] !== process.arch)) return;
    const manifest = metadata(path.join(folder, 'package.json'));
    if (manifest?.publisher !== 'openai' || manifest.name !== 'chatgpt' || manifest.version !== match[1]) return;
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const executable = path.join(folder, 'bin', 'linux-' + arch, 'codex');
    if (trustedFile(executable, true)) return executable;
}

function serverLayout() {
    const home = os.userInfo().homedir;
    const server = path.dirname(process.execPath);
    const layout = /^(.*)\/(?:cli\/servers\/(?:Stable|Insiders)-[a-f0-9]{40}\/server|bin\/[a-f0-9]{40})$/.exec(server);
    const root = layout ? layout[1] : path.join(home, '.vscode-server');
    return { home, server, layout, root };
}

// A workspace extension knows its exact extension host. Never widen that
// scope when this window has no readable Codex output channel.
function extensionTurnLogs(logDirectory) {
    if (process.platform !== 'linux' || typeof logDirectory !== 'string' || !path.isAbsolute(logDirectory)) return [];
    try {
        const file = path.join(path.dirname(logDirectory), extensionId, 'Codex.log');
        if (trustedFile(file)) return [{ file }];
    } catch { /* The channel may not exist until the first submission. */ }
    return [];
}

// The terminal worker has no ExtensionContext. Search only this Linux
// server's extension hosts. The collector separately enforces project roots.
function discoverTurnLogs() {
    if (process.platform !== 'linux') return [];
    const logs = [];
    try {
        const { root, layout } = serverLayout();
        const agent = process.env.VSCODE_AGENT_FOLDER;
        if (!layout && agent && path.resolve(agent) !== root) return [];
        const base = path.join(root, 'data', 'logs');
        if (!trustedPath(base, true)) return [];
        const sessions = fs.readdirSync(base).filter(name => /^\d{8}T\d{6}$/.test(name)).sort().reverse();
        for (const session of sessions.slice(0, 3)) {
            const directory = path.join(base, session);
            try {
                if (!trustedPath(directory, true)) continue;
                // A long-lived server can retain many closed extension hosts.
                const hosts = fs.readdirSync(directory).filter(name => /^exthost\d+$/.test(name))
                    .sort((a, b) => Number(b.slice(7)) - Number(a.slice(7)));
                for (const host of hosts.slice(0, 32)) {
                    const file = path.join(directory, host, extensionId, 'Codex.log');
                    try {
                        if (trustedFile(file)) logs.push({ file });
                    } catch { /* Missing channel or a closing extension host. */ }
                    if (logs.length === 16) return logs;
                }
            } catch { /* An old server session may have been removed. */ }
        }
    } catch { return []; }
    return logs;
}

async function discoverCodex() {
    if (process.platform !== 'linux' || !['arm64', 'x64'].includes(process.arch)) return;
    try {
        const { home, server, layout, root } = serverLayout();
        const directory = path.join(root, 'extensions');
        const location = layout ? await locateExtension(server, root, home).catch(() => undefined) : undefined;
        return codexPath(directory, location || registeredExtension(directory));
    } catch {
        // Optional hook diagnostics must not block log monitoring or expose paths.
        return undefined;
    }
}

module.exports = { bootstrapShell, discoverCodex, discoverTurnLogs, extensionTurnLogs };
