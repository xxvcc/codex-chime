'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { parse } = require('smol-toml');
const { extraSignals } = require('./settings');
const {
    localCodex, queryHooks, reviewHook, hasManagedBlock, removeManagedBlock, assertRemovable, assertUntrustedSlot
} = require('./hooks');

const player = 'codex-sound.ps1';
const assets = [
    player, 'codex-sound-complete.wav', 'codex-sound-approval.wav',
    'chime-routing.ps1', 'chime-queue.ps1', 'chime-modes.ps1', 'chime-audio.ps1',
    'chime-events.ps1', 'chime-history.ps1', 'chime-pending.ps1', 'chime-flash.ps1', 'chime-delivery.ps1', 'chime-windows.ps1',
    'sounds/wood.wav', 'sounds/wood-pair.wav', 'sounds/glass.wav', 'sounds/glass-pair.wav',
    ...Object.keys(extraSignals).map(name => 'sounds/' + name + '.wav')
];
const questions = '^request_user_input(_async)?$';
const marker = '# Codex Chime managed: ';
const separator = '# Codex Chime added a final newline';
const powerShell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const hookNames = { approval: 'PermissionRequest', question: 'PreToolUse' };

function read(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return '';
        throw error;
    }
}

function parseConfig(text) {
    try {
        return parse(text.replace(/^\uFEFF/, ''));
    } catch {
        // TOML parse errors can contain nearby user settings.
        throw new Error('无法解析 config.toml，请检查 TOML 格式。');
    }
}

function targets(argv) {
    const helper = Array.isArray(argv) && /(?:^|[\\/])codex-computer-use(?:-arm64)?\.exe$/i.test(argv[0])
        && argv[1] === 'turn-ended';
    if (!helper) return { callback: argv };
    if (argv.length === 2) return { helper: argv };
    if (argv.length === 4 && argv[2] === '--previous-notify') {
        try {
            const callback = JSON.parse(argv[3]);
            if (Array.isArray(callback)) return { helper: argv.slice(0, 2), callback };
        } catch {
            // Unrecognized callbacks are handled like other user-defined notifiers.
        }
    }
    return { callback: argv };
}

function matchesCommand(command, name, script) {
    const file = command.match(/-File\s+"?([^"]+?\.ps1)"?\s+(PermissionRequest|Question)\s*$/i);
    return !!file && path.resolve(file[1]).toLowerCase() === path.resolve(script).toLowerCase()
        && (name === 'question' || file[2].toLowerCase() === 'permissionrequest');
}

function installedHooks(config, name, script) {
    const groups = config.hooks?.[hookNames[name]] ?? [];
    if (!Array.isArray(groups)) throw new Error('请检查 config.toml 的 Hooks 格式。');
    return groups.filter(group => {
        const matcher = group.matcher || '';
        const matches = name === 'approval' ? ['', '*', '.*'].includes(matcher) : matcher === questions;
        return matches && group.hooks?.some(hook => {
            const command = hook.command_windows || hook.commandWindows || hook.command || '';
            return hook.type === 'command' && matchesCommand(command, name, script);
        });
    });
}

async function checkTrust(codex, extensionPath, home, connection) {
    if ((!connection.script && !connection.approvalManaged) || !(connection.approval || connection.question)) return {};
    const executable = localCodex(codex, extensionPath);
    const file = path.resolve(home, 'config.toml').toLowerCase();
    const script = connection.script || path.join(home, 'codex-chime', 'runtime', player);
    return queryHooks(executable, home, home, hook => {
        if (hook.sourcePath && path.resolve(hook.sourcePath).toLowerCase() !== file) return;
        const kind = { preToolUse: 'question', permissionRequest: 'approval' }[hook.eventName];
        if (kind && connection[kind] && matchesCommand(hook.command, kind, script)) return kind;
    });
}

function managedApproval(text, config, runtime) {
    const entries = installedHooks(config, 'approval', runtime);
    if (entries.length !== 1) return false;
    const block = hookBlock('approval', runtime, text.includes('\r\n') ? '\r\n' : '\n');
    return hasManagedBlock(text, block) && isDeepStrictEqual(entries[0], parseConfig(block).hooks.PermissionRequest[0]);
}

function state(home, extensionPath) {
    const file = path.join(home, 'config.toml');
    const text = read(file);
    const config = parseConfig(text);
    const { helper, callback } = targets(config.notify);
    const legacy = path.join(home, player);
    const runtime = path.join(home, 'codex-chime', 'runtime', player);
    const script = [legacy, runtime].find(candidate =>
        (Array.isArray(callback) && callback.at(-2) === candidate)
        || Object.keys(hookNames).some(name => installedHooks(config, name, candidate).length)
    ) || runtime;
    const complete = Array.isArray(callback) && callback.at(-3) === '-File'
        && callback.at(-2) === script && callback.at(-1) === 'TurnComplete';
    const approval = installedHooks(config, 'approval', script).length > 0;
    const question = installedHooks(config, 'question', script).length > 0;
    const managed = text.replace(/^\uFEFF/, '').split(/\r?\n/).some(line => line.startsWith(marker));
    const conflict = callback !== undefined && !complete;
    const optional = !complete && !approval && !question && !managed;
    const approvalOnly = approval && !question && !complete;
    const entry = read(script);
    const forwardedTo = entry.trim().match(/^&\s+'([^']+)'\s+@args$/)?.[1];
    const actual = forwardedTo || script;
    const available = !!entry && fs.existsSync(actual)
        && assets.slice(1).every(name => fs.existsSync(path.join(path.dirname(actual), name)));
    const bundledMissing = !!extensionPath && assets.some(name => !fs.existsSync(path.join(extensionPath, name)));
    const needsUpdate = !!(script === runtime && entry && extensionPath && !bundledMissing
        && (!available || assets.some(name => digest(path.join(path.dirname(runtime), name)) !== digest(path.join(extensionPath, name)))));
    let issue = '';
    if (optional) issue = '';
    else if (conflict && !approvalOnly) issue = '已有其他 notify 命令，请先手动确认如何合并。';
    else if (script === legacy && !available) issue = '原有提示音脚本或音频缺失，请检查原接入路径。';
    else if (needsUpdate) issue = '运行文件有更新，请重新接入。';
    else if (!available || (!approvalOnly && (!complete || !approval || !question))) issue = '接入尚未完成，可通过一键接入补齐。';
    const status = {
        complete, approval, question, managed, issue, optional, approvalOnly, needsUpdate: !optional && needsUpdate,
        bundledMissing,
        approvalManaged: script === runtime && approval && managedApproval(text, config, runtime),
        script: available ? script : null,
        runtimeScript: available ? actual : null
    };
    return { file, text, config, helper, script, runtime, status, conflict };
}

function inspect(home, extensionPath = __dirname) {
    try {
        return state(home, extensionPath).status;
    } catch {
        return { complete: false, approval: false, question: false, script: null, managed: false, issue: '无法读取 Codex 配置，请检查文件权限和 TOML 格式。' };
    }
}

function command(script, signal) {
    return [powerShell, '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-File', script, signal];
}

function hookCommand(name, script) {
    const args = command(script, name === 'approval' ? 'PermissionRequest' : 'Question');
    return args.map(arg => /\s/.test(arg) ? '"' + arg + '"' : arg).join(' ');
}

function hookBlock(name, script, newline) {
    const cmd = hookCommand(name, script);
    const key = hookNames[name];
    const lines = [marker + name, '[[hooks.' + key + ']]'];
    if (name === 'question') lines.push('matcher = ' + JSON.stringify(questions));
    lines.push('[[hooks.' + key + '.hooks]]', 'type = "command"', 'command = ' + JSON.stringify(cmd),
        'async = true', 'timeout = 5', '# End Codex Chime ' + name, '');
    return lines.join(newline);
}

async function reviewApproval(codex, extensionPath, home, action) {
    const runtime = path.join(home, 'codex-chime', 'runtime', player);
    function validate() {
        const connection = inspect(home, extensionPath);
        if (!connection.approvalManaged) return false;
        // Users can always withdraw trust from a stale or missing runtime.
        if (action === 'revoke') return true;
        if (connection.bundledMissing || connection.needsUpdate ||
            connection.script !== runtime || connection.runtimeScript !== runtime) return false;
        // Windows may expand shell metacharacters even inside a quoted argument.
        if (![powerShell, runtime].every(file => /^[\p{L}\p{M}\p{N} ._\-:/\\]+$/u.test(file))) return false;
        const folder = path.dirname(runtime);
        const directories = [home, path.dirname(folder), folder, path.join(folder, 'sounds')];
        return directories.every(dir => fs.lstatSync(dir).isDirectory()) &&
            assets.every(name => fs.lstatSync(path.join(folder, name)).isFile());
    }
    if (!validate()) throw Object.assign(new Error('hookInvalid'), { code: 'hookInvalid' });
    return reviewHook({
        executable: localCodex(codex, extensionPath), home, cwd: home, sourcePath: path.join(home, 'config.toml'),
        command: hookCommand('approval', runtime), action, validate
    });
}

// Find the top-level notify assignment without rewriting unrelated TOML or its comments.
function replaceNotify(text, previous, next, newline) {
    const prefix = text.startsWith('\uFEFF') ? '\uFEFF' : '';
    const body = text.slice(prefix.length);
    const tag = marker + 'complete' + newline;
    if (!previous) return prefix + tag + 'notify = ' + JSON.stringify(next) + newline + body;
    for (const match of body.matchAll(/^[ \t]*(?:notify|"notify"|'notify')[ \t]*=[ \t]*\[/gm)) {
        const start = match.index;
        const rest = body.slice(start);
        for (const closing of rest.matchAll(/\](?=[ \t]*(?:#.*)?\r?$)/gm)) {
            const end = start + closing.index + 1;
            let value;
            try {
                value = parse(body.slice(start, end)).notify;
            } catch {
                continue;
            }
            if (!isDeepStrictEqual(value, previous)) break;
            const before = body.slice(0, start);
            const tail = body.slice(end);
            const removing = before.endsWith(tag);
            if (removing && !next) {
                if (!/^[ \t]*(?:\r?\n|$)/.test(tail)) break;
                return prefix + before.slice(0, -tag.length) + tail.replace(/^[ \t]*\r?\n/, '');
            }
            const lead = removing ? before.slice(0, -tag.length) : before + tag;
            let array = JSON.stringify(next);
            const literal = body.slice(start + match[0].length - 1, end);
            // Round-trip the original helper command, including its exact spacing and quoting.
            if (!removing && previous.length === 2 && next.length === 4) {
                const prefix = literal.slice(0, -1);
                const args = JSON.stringify(next.slice(2)).slice(1);
                // A trailing comma may be followed by comments or whitespace. Let TOML decide.
                try {
                    parse('notify = ' + prefix + ', ' + args);
                    array = prefix + ', ' + args;
                } catch {
                    array = prefix + newline + '  ' + args;
                }
            }
            if (removing && next.length === 2) {
                const args = JSON.stringify(previous.slice(2)).slice(1);
                for (const suffix of [', ' + args, newline + '  ' + args]) {
                    if (literal.endsWith(suffix)) array = literal.slice(0, -suffix.length) + ']';
                }
            }
            return prefix + lead + match[0].slice(0, -1) + array + tail;
        }
    }
    throw new Error('notify 已变动，无法安全合并，请手动检查。');
}

function saveConfig(original, output, expected) {
    if (!isDeepStrictEqual(parseConfig(output), expected)) throw new Error('配置校验失败，请检查 Hooks 和 notify。');
    const id = Date.now() + '-' + randomUUID();
    const temp = original.file + '.chime-' + id + '.tmp';
    try {
        fs.writeFileSync(temp, output, { flag: 'wx', mode: 0o600 });
        if (fs.existsSync(original.file)) {
            if (fs.lstatSync(original.file).isSymbolicLink()) throw new Error('请在配置文件的真实路径接入。');
            fs.copyFileSync(original.file, original.file + '.bak-chime-' + id, fs.constants.COPYFILE_EXCL);
        }
        if (read(original.file) !== original.text) throw new Error('配置已被其他程序修改，请重试。');
        fs.renameSync(temp, original.file);
    } finally {
        fs.rmSync(temp, { force: true });
    }
}

function digest(file) {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Upgrade only the runtime supplied by the extension. A local development entry stays independent.
function stageRuntime(runtime, extensionPath) {
    const folder = path.dirname(runtime);
    fs.mkdirSync(folder, { recursive: true });
    const receipt = path.join(folder, 'installed.json');
    const previous = JSON.parse(read(receipt) || '{}');
    const next = {};
    const updates = [];
    for (const name of assets) {
        const from = path.join(extensionPath, name);
        const to = path.join(folder, name);
        next[name] = digest(from);
        const current = fs.existsSync(to) ? digest(to) : null;
        if (current === next[name]) continue;
        if (current && current !== previous[name]) {
            throw new Error('运行文件已有本地修改，请检查 codex-chime/runtime。');
        }
        updates.push({ from, to });
    }
    // Write the receipt last. An interrupted upgrade may safely resume with a mix of old and new files.
    updates.push({ to: receipt });
    for (const { from, to } of updates) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        const temp = to + '.' + randomUUID() + '.tmp';
        try {
            if (from) fs.copyFileSync(from, temp, fs.constants.COPYFILE_EXCL);
            else fs.writeFileSync(temp, JSON.stringify(next), { flag: 'wx' });
            fs.renameSync(temp, to);
        } finally {
            fs.rmSync(temp, { force: true });
        }
    }
}

function install(home, extensionPath = __dirname, { approvalOnly = false } = {}) {
    const original = state(home, extensionPath);
    const { status, script, runtime, helper, config } = original;
    if (original.conflict && !approvalOnly) throw new Error('已有其他 notify 命令，请先手动确认如何合并。');
    if (script !== runtime && !status.script) throw new Error(status.issue);
    if (!status.issue && status.approval && (approvalOnly || (status.complete && status.question))) return status;
    const newline = original.text.includes('\r\n') ? '\r\n' : '\n';
    let text = original.text;
    if (!approvalOnly && !status.complete) {
        const notify = command(script, 'TurnComplete');
        const next = helper ? [...helper, '--previous-notify', JSON.stringify(notify)] : notify;
        text = replaceNotify(text, config.notify, next, newline);
        config.notify = next;
    }
    for (const [name, key] of Object.entries(hookNames)) {
        if (status[name] || (approvalOnly && name !== 'approval')) continue;
        const block = hookBlock(name, script, newline);
        if (text && !text.endsWith('\n')) text += newline + separator + newline;
        text += block;
        config.hooks ??= Object.create(null);
        config.hooks[key] ??= [];
        const index = config.hooks[key].length;
        assertUntrustedSlot(config, original.file, index, name === 'approval' ? 'permission_request' : 'pre_tool_use');
        config.hooks[key].push(parseConfig(block).hooks[key][0]);
    }
    if (script === runtime) stageRuntime(script, extensionPath);
    if (text !== original.text) saveConfig(original, text, config);
    return inspect(home, extensionPath);
}

function uninstall(home) {
    const original = state(home);
    const { status, script, helper, config } = original;
    if (!status.managed) return status;
    const newline = original.text.includes('\r\n') ? '\r\n' : '\n';
    let text = original.text;
    const changed = new Error('已接入的配置后来有改动，请先核对，已保留现有内容。');
    if (text.includes(marker + 'complete' + newline)) {
        if (!isDeepStrictEqual(targets(config.notify).callback, command(script, 'TurnComplete'))) throw changed;
        text = replaceNotify(text, config.notify, helper, newline);
        if (helper) config.notify = helper;
        else delete config.notify;
    }
    // Remove in reverse installation order so a missing final newline can be
    // restored even when a second Chime hook followed the separator.
    for (const [name, key] of Object.entries(hookNames).reverse()) {
        if (!text.includes(marker + name + newline)) continue;
        const block = hookBlock(name, script, newline);
        if (!hasManagedBlock(text, block)) throw changed;
        const entries = config.hooks[key];
        const index = entries.findIndex(value => isDeepStrictEqual(value, parseConfig(block).hooks[key][0]));
        if (index < 0) throw changed;
        assertRemovable(config, original.file, index, entries.length, name === 'approval' ? 'permission_request' : 'pre_tool_use');
        text = removeManagedBlock(text, block, separator);
        entries.splice(index, 1);
        if (!entries.length) delete config.hooks[key];
        if (!Object.keys(config.hooks).length && !Object.hasOwn(parseConfig(text), 'hooks')) delete config.hooks;
    }
    if (text !== original.text) saveConfig(original, text, config);
    return inspect(home);
}

module.exports = { inspect, install, uninstall, checkTrust, reviewApproval };
