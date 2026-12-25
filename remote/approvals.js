'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { parse } = require('smol-toml');
const { digest, uuid, readFile, save } = require('./storage');
const { queryHooks, reviewHook, assertRemovable, assertUntrustedSlot, hasManagedBlock, removeManagedBlock } =
    require(fs.existsSync(path.join(__dirname, 'hooks.js')) ? './hooks' : '../hooks');

const observer = fs.readFileSync(path.join(__dirname, 'approval.py'), 'utf8');
// A previously installed 1.5.4 observer still emits the same approval records.
const legacyObserverDigest = 'b566f47292047f5f12656b6abb7ece88';
const marker = '# Codex Chime Remote · PermissionRequest';
const separator = '# Codex Chime Remote added a newline';

function pythonPath() {
    for (const executable of ['/usr/bin/python3', '/usr/local/bin/python3']) {
        try {
            fs.accessSync(executable, fs.constants.X_OK);
            return executable;
        } catch { /* A missing interpreter only affects the optional integration. */ }
    }
}

function quote(value) {
    return "'" + value.replaceAll("'", "'\\''") + "'";
}

function hookState(directory, python = pythonPath()) {
    const script = path.join(directory, 'approval.py');
    const command = quote(python || '/usr/bin/python3') + ' -I ' + quote(script);
    const jsonFile = path.join(directory, '..', 'hooks.json');
    const tomlFile = path.join(directory, '..', 'config.toml');
    const json = readFile(jsonFile);
    const toml = readFile(tomlFile);
    const data = json === undefined ? {} : JSON.parse(json.replace(/^\uFEFF/, ''));
    const config = parse((toml || '').replace(/^\uFEFF/, ''));
    const entries = data.hooks?.PermissionRequest ?? [];
    if (!Array.isArray(entries) || !data || typeof data !== 'object' || Array.isArray(data) ||
        (data.hooks !== undefined && (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)))) {
        throw new Error('Invalid hooks configuration');
    }
    const matches = value => value?.endsWith(' -I ' + quote(script));
    const owned = group => group.hooks?.some(hook => hook.type === 'command' && matches(hook.command));
    const jsonGroup = entries.find(owned);
    const groups = config.hooks?.PermissionRequest ?? [];
    const tomlGroup = groups.find(owned);
    const installed = !!(tomlGroup || jsonGroup);
    const inline = !!tomlGroup || (!jsonGroup && !data.hooks && Object.keys(config.hooks || {}).some(key => key !== 'state'));
    const file = inline ? tomlFile : jsonFile;
    const original = inline ? toml : json;
    const content = readFile(script);
    const recognized = content === observer || (content !== undefined &&
        digest(content.replaceAll('\r\n', '\n')) === legacyObserverDigest);
    const current = installed && recognized;
    const expected = { hooks: [{ type: 'command', command, async: true, timeout: 3 }] };
    const nl = toml?.includes('\r\n') ? '\r\n' : '\n';
    const block = [marker, '[[hooks.PermissionRequest]]', '[[hooks.PermissionRequest.hooks]]',
        'type = "command"', 'command = ' + JSON.stringify(command), 'async = true', 'timeout = 3',
        '# End Codex Chime Remote', ''].join(nl);
    const managed = installed && !/[\x00-\x1f]/.test(command) &&
        [...entries, ...groups].filter(owned).length === 1 &&
        (inline ? hasManagedBlock(toml, block) && isDeepStrictEqual(tomlGroup, parse(block).hooks.PermissionRequest[0])
            : isDeepStrictEqual(jsonGroup, expected));
    const status = !python ? 'unavailable' : !installed ? 'off' : current ? 'installed' : 'unknown';

    function jsonUpdate(remove) {
        if (remove) {
            jsonGroup.hooks = jsonGroup.hooks.filter(hook => !owned({ hooks: [hook] }));
            if (!jsonGroup.hooks.length) entries.splice(entries.indexOf(jsonGroup), 1);
            if (!entries.length) delete data.hooks.PermissionRequest;
            if (!Object.keys(data.hooks).length) delete data.hooks;
        } else {
            data.hooks ??= {};
            data.hooks.PermissionRequest = entries;
            entries.push(expected);
        }
        return JSON.stringify(data, null, 2) + '\n';
    }

    function tomlUpdate(remove) {
        const text = original || '';
        const added = nl + separator + nl;
        let next;
        if (remove) {
            next = removeManagedBlock(text, block, separator);
        } else {
            next = text + (text && !text.endsWith('\n') ? added : '') + block;
        }
        const updated = parse(next.replace(/^\uFEFF/, '')).hooks?.PermissionRequest ?? [];
        if (updated.some(owned) !== !remove) throw new Error('Invalid integration');
        return next;
    }

    function change(remove) {
        if (!remove && !python) return { ok: false, reason: 'python' };
        if (remove && !installed) return { ok: true };
        if ((installed && !managed) || (!remove && content !== undefined && !recognized)) {
            return { ok: false, reason: 'hookInvalid' };
        }
        if (remove) {
            const list = inline ? groups : entries;
            assertRemovable(config, file, list.indexOf(tomlGroup || jsonGroup), list.length);
        }
        const changeConfig = remove || !installed;
        // A previously removed hook can still own this exact indexed Codex
        // trust key. Avoid silently reactivating that grant on reinstall.
        if (!remove && !installed) {
            const index = inline ? groups.length : entries.length;
            assertUntrustedSlot(config, file, index);
        }
        const next = changeConfig && (inline ? tomlUpdate(remove) : jsonUpdate(remove));
        const lock = path.join(directory, 'integration.lock');
        const fd = fs.openSync(lock, 'wx', 0o600);
        try {
            if (readFile(jsonFile) !== json || readFile(tomlFile) !== toml || readFile(script) !== content) {
                return { ok: false, reason: 'invalidConfig' };
            }
            if (changeConfig && original !== undefined) save(file + '.chime-' + randomUUID() + '.bak', original, true);
            if (!remove && !current) save(script, observer);
            if (changeConfig) save(file, next, original === undefined);
            if (remove && !(tomlGroup && jsonGroup) && recognized && readFile(script) === content) fs.unlinkSync(script);
            return { ok: true };
        } finally {
            fs.closeSync(fd);
            fs.unlinkSync(lock);
        }
    }
    async function checkTrust(executable, cwd) {
        if (!installed) return;
        const result = await queryHooks(executable, path.dirname(directory), cwd, hook => {
            if (hook.sourcePath && hook.sourcePath !== file) return;
            if (hook.eventName === 'permissionRequest' && hook.command === command) return 'approval';
        });
        return result.approval || result.reason || 'hookNotFound';
    }
    async function reviewApproval(executable, cwd, action, connected) {
        if (!managed || (action === 'trust' && status !== 'installed')) {
            throw Object.assign(new Error('hookInvalid'), { code: 'hookInvalid' });
        }
        return reviewHook({
            executable, home: path.dirname(directory), cwd, action, command, sourcePath: file,
            validate() {
                const fresh = hookState(directory, python);
                return connected() && fresh.file === file && fresh.managed && (action === 'revoke' || fresh.status === 'installed');
            }
        });
    }
    const revision = installed ? digest(JSON.stringify([toml, json, current])) : undefined;
    return { installed, managed, status, file, change, checkTrust, reviewApproval, revision };
}

function matches(request, tool) {
    if (request.callHash) return (tool.callHash ?? digest(tool.id)) === request.callHash;
    if ((tool.toolHash ?? digest(tool.name)) === request.toolHash ||
        (tool.originalToolHash && tool.originalToolHash === request.toolHash)) return true;
    return request.toolHash === digest('Bash') &&
        (tool.toolHash ? tool.shell : ['shell', 'shell_command', 'exec_command', 'local_shell'].includes(tool.name));
}

// A hook can precede the rollout entry. A command that started executing
// no longer needs approval even if the command itself is still running.
// Without an exact call ID, keep overlapping candidates until all resolve.
function pendingApprovals(task, records) {
    if (!task.running) return [];
    const turn = digest(task.turnId);
    const pending = new Map();
    for (const record of records) {
        if (record.threadId !== task.threadId || record.turnHash !== turn) continue;
        let matched = false;
        let firstResolution = Infinity;
        let firstPending = Infinity;
        for (const group of [task.tools, task.pendingTools, task.resolvedTools]) {
            for (const tool of group || []) {
                if (!matches(record, tool)) continue;
                matched = true;
                const resolvedAt = tool.approvalResolvedAt ?? tool.doneAt;
                if (!record.callHash && resolvedAt < record.at) continue;
                if (resolvedAt != null) firstResolution = Math.min(firstResolution, resolvedAt);
                else if (!tool.done) firstPending = Math.min(firstPending, tool.at ?? 0);
            }
        }
        if (matched && (firstPending === Infinity || firstPending > firstResolution)) continue;
        const id = record.callHash ? digest(JSON.stringify([task.threadId, turn, record.callHash])) : record.id;
        if (!pending.has(id)) pending.set(id, record.callHash ? { ...record, id } : record);
    }
    return [...pending.values()];
}

function requests(folder, collect = true) {
    const latest = [];
    const cutoff = Date.now() - 86400000;
    for (const name of fs.readdirSync(folder)) {
        const id = name.slice(0, -5);
        if (!name.endsWith('.json') || !uuid.test(id)) continue;
        const file = path.join(folder, name);
        try {
            const item = JSON.parse(readFile(file, 1024));
            if (!Number.isSafeInteger(item.at) || item.at < cutoff) {
                fs.rmSync(file, { force: true });
            } else if (collect && uuid.test(item.threadId) && item.at <= Date.now() + 1000) {
                latest.push({ ...item, id });
            }
        } catch { /* Other windows may have removed expired records. */ }
    }
    return latest.sort((a, b) => a.at - b.at).slice(-1024);
}

module.exports = { hookState, pendingApprovals, requests };
