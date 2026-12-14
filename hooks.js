'use strict';

const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const readline = require('node:readline');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const trustStates = ['trusted', 'managed', 'untrusted', 'modified', 'disabled'];

function bundledCodex(extensionPath) {
    if (!extensionPath) return;
    const platform = process.platform === 'win32' ? 'windows' : 'linux';
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const name = process.platform === 'win32' ? 'codex.exe' : 'codex';
    const executable = path.join(extensionPath, 'bin', platform + '-' + arch, name);
    if (fs.existsSync(executable)) return executable;
}

function localCodex(codex, chimePath) {
    if (codex?.extensionUri?.scheme === 'file') {
        const executable = bundledCodex(codex.extensionPath);
        if (executable) return executable;
    }
    // In SSH windows the extension API may only expose the Linux copy. Use
    // the registered Windows installation beside Chime, never the workspace.
    const directory = path.dirname(chimePath);
    try {
        const index = JSON.parse(fs.readFileSync(path.join(directory, 'extensions.json'), 'utf8'));
        const entry = index.find(item => item.identifier?.id === 'openai.chatgpt' &&
            item.location?.scheme === 'file' && /^openai\.chatgpt-[\d.]+-win32-(x64|arm64)$/i.test(item.relativeLocation));
        if (entry) return bundledCodex(path.join(directory, entry.relativeLocation));
    } catch { /* A development install may not have an extension index. */ }
}

// Keep commands and configuration paths on the host that owns the hooks.
function hookTrust(data, identify) {
    const result = {};
    for (const entry of data) {
        for (const hook of entry.hooks || []) {
            if (hook.handlerType !== 'command' || typeof hook.command !== 'string') continue;
            const kind = identify(hook);
            if (!kind) continue;
            if (hook.enabled === false) result[kind] = 'disabled';
            else if (hook.enabled === true && trustStates.includes(hook.trustStatus)) result[kind] = hook.trustStatus;
        }
    }
    return result;
}

function failure(code) {
    return Object.assign(new Error(code), { code });
}

// One short-lived server per transaction. It never handles a model turn or
// responds to permission requests. Protocol errors may contain config values.
async function withServer(executable, home, cwd, task) {
    if (!executable) throw failure('codexMissing');
    let child;
    try {
        child = childProcess.spawn(executable, ['app-server'], {
            cwd, env: { ...process.env, CODEX_HOME: home }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
        });
    } catch {
        throw failure('hookQueryFailed');
    }
    const stream = readline.createInterface({ input: child.stdout });
    let id = 0;
    let pending;
    function failed() {
        pending?.reject(failure('hookQueryFailed'));
    }
    child.once('error', failed);
    child.once('exit', failed);
    child.stdin.on('error', failed);
    stream.on('error', failed);
    stream.on('line', line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg?.id !== id || msg.method || !pending) return;
        if (msg.error || msg.result == null) pending.reject(failure(pending.write ? 'hookWriteFailed' : 'hookQueryFailed'));
        else pending.resolve(msg.result);
    });
    function call(method, params) {
        const timer = setTimeout(() => pending?.reject(failure('hookTimeout')), 9000);
        return new Promise((resolve, reject) => {
            pending = { resolve, reject, write: method === 'config/batchWrite' };
            if (!child.stdin.writable || child.exitCode !== null) return failed();
            child.stdin.write(JSON.stringify({ method, params, id: ++id }) + '\n');
        }).finally(() => {
            clearTimeout(timer);
            pending = undefined;
        });
    }
    try {
        await call('initialize', {
            clientInfo: { name: 'codex_chime', version: require('./package.json').version },
            capabilities: { experimentalApi: true }
        });
        child.stdin.write('{"method":"initialized","params":{}}\n');
        return await task(call);
    } finally {
        stream.close();
        child.stdin.end();
        if (child.exitCode === null && !child.killed) child.kill();
    }
}

async function queryHooks(executable, home, cwd, identify) {
    try {
        return await withServer(executable, home, cwd, async call => {
            const { data } = await call('hooks/list', { cwds: [cwd] });
            return hookTrust(data, identify);
        });
    } catch (err) {
        return { reason: ['codexMissing', 'hookTimeout'].includes(err.code) ? err.code : 'hookQueryFailed' };
    }
}

function sameFile(actual, expected) {
    return typeof actual === 'string' && path.isAbsolute(actual) && path.relative(expected, actual) === '';
}

// The Codex TOML writer can insert its state table before the closing comment
// of the last managed block. Keep the intervening table and its comments intact.
function managedRange(text, block) {
    const newline = block.includes('\r\n') ? '\r\n' : '\n';
    const lines = block.trimEnd().split(newline);
    const end = lines.pop();
    const body = lines.join(newline) + newline;
    const start = text.indexOf(body);
    const closing = text.indexOf(end);
    if (start < 0 || (start && text[start - 1] !== '\n' && text.slice(0, start) !== '\uFEFF') ||
        start !== text.lastIndexOf(body) || closing < start + body.length ||
        closing !== text.lastIndexOf(end) || text[closing - 1] !== '\n') return;
    const gap = text.slice(start + body.length, closing);
    if (gap && !/^\s*\[hooks\.state[.\]]/.test(gap)) return;
    const after = closing + end.length;
    if (after !== text.length && !text.startsWith(newline, after)) return;
    return { start, gap, after: after + newline.length, newline };
}

function hasManagedBlock(text, block) {
    return !!managedRange(text, block);
}

function removeManagedBlock(text, block, separator) {
    const range = managedRange(text, block);
    if (!range) throw failure('hookInvalid');
    const { start, after, gap, newline } = range;
    let before = text.slice(0, start);
    const rest = gap + text.slice(after);
    if (before.endsWith(newline + separator + newline)) {
        before = before.slice(0, -(separator.length + newline.length * 2));
        if (rest && !rest.startsWith(newline)) before += newline;
    }
    return before + rest;
}

// Codex keys include the group and handler indices. Deleting a group in the
// middle would assign its successors new keys, invalidating their trust states.
function assertRemovable(config, sourcePath, index, count, event = 'permission_request') {
    if (index < 0 || index !== count - 1) throw failure('hookInvalid');
    assertUntrustedSlot(config, sourcePath, index, event);
}

function assertUntrustedSlot(config, sourcePath, index, event = 'permission_request') {
    const suffix = ':' + event + ':' + index + ':0';
    for (const [key, state] of Object.entries(config.hooks?.state ?? {})) {
        if (!key.endsWith(suffix) || !sameFile(key.slice(0, -suffix.length), sourcePath)) continue;
        if (state?.trusted_hash || state?.trustedHash) throw failure('revokeFirst');
    }
}

function readConfig(file) {
    try {
        const info = fs.lstatSync(file);
        if (!info.isFile()) throw failure('hookInvalid');
        return fs.readFileSync(file);
    } catch (err) {
        if (err.code === 'ENOENT') return;
        throw failure('hookInvalid');
    }
}

function digest(bytes) {
    if (bytes !== undefined) return createHash('sha256').update(bytes).digest('hex');
}

function snapshot(home) {
    return {
        toml: digest(readConfig(path.join(home, 'config.toml'))),
        json: digest(readConfig(path.join(home, 'hooks.json')))
    };
}

async function selectedHook(call, { cwd, sourcePath, command }) {
    const { data } = await call('hooks/list', { cwds: [cwd] });
    if (data?.length !== 1 || !Array.isArray(data[0]?.hooks) || data[0].errors?.length) throw failure('hookInvalid');
    const matches = data[0].hooks.filter(hook => hook?.command === command && hook.eventName === 'permissionRequest');
    const hook = matches[0];
    if (matches.length !== 1 || !sameFile(hook.sourcePath, sourcePath)) throw failure('hookInvalid');
    const keyPrefix = hook.sourcePath + ':permission_request:';
    if (hook.handlerType !== 'command' || hook.async !== true || !Number.isSafeInteger(hook.timeoutSec) || hook.timeoutSec < 1 ||
        hook.source !== 'user' || hook.enabled !== true || hook.isManaged !== false || hook.matcher != null ||
        hook.environmentId != null || hook.pluginId != null || !/^sha256:[a-f0-9]{64}$/.test(hook.currentHash) ||
        typeof hook.key !== 'string' || !hook.key.startsWith(keyPrefix) || !/^\d+:\d+$/.test(hook.key.slice(keyPrefix.length)) ||
        /[\x00-\x1f]/.test(hook.key)) throw failure('hookInvalid');
    return hook;
}

async function assertUnchanged(opts, original) {
    try {
        if ((await opts.validate()) !== true || !isDeepStrictEqual(original, snapshot(opts.home))) {
            throw failure('hookChanged');
        }
    } catch {
        throw failure('hookChanged');
    }
}

function setTrust(call, hook, value, expectedVersion) {
    // A hook key contains a file path (including dots). Quoting that segment
    // selects exactly one field and preserves every other entry and enabled bit.
    const keyPath = 'hooks.state.' + JSON.stringify(hook.key) + '.trusted_hash';
    return call('config/batchWrite', {
        edits: [{ keyPath, value, mergeStrategy: 'replace' }],
        expectedVersion, reloadUserConfig: true
    });
}

async function commitReview(call, opts, original, reviewed) {
    const { home, action } = opts;
    const file = path.join(home, 'config.toml');
    const fresh = await selectedHook(call, opts);
    if (!isDeepStrictEqual(fresh, reviewed)) throw failure('hookChanged');
    const { layers } = await call('config/read', { includeLayers: true });
    const layer = layers?.find(row => row.name?.type === 'user' && sameFile(row.name.file, file));
    if (!layer?.version || layer.disabledReason) throw failure('hookInvalid');
    await assertUnchanged(opts, original);
    if (original.toml !== undefined) {
        const contents = readConfig(file);
        if (digest(contents) !== original.toml) throw failure('hookChanged');
        try {
            fs.writeFileSync(file + '.bak-chime-' + randomUUID(), contents, { flag: 'wx', mode: 0o600 });
        } catch {
            throw failure('hookWriteFailed');
        }
    }
    const granting = action === 'trust';
    const expected = granting ? 'trusted' : 'untrusted';
    const written = await setTrust(call, reviewed, granting ? reviewed.currentHash : null, layer.version);
    try {
        if (written.status !== 'ok' || !sameFile(written.filePath, file) || !written.version) {
            throw failure('hookVerifyFailed');
        }
        const confirmed = await selectedHook(call, opts);
        if (confirmed.key !== reviewed.key || confirmed.currentHash !== reviewed.currentHash ||
            confirmed.trustStatus !== expected) throw failure('hookVerifyFailed');
        if (granting && (await opts.validate()) !== true) throw failure('hookChanged');
        if (snapshot(home).json !== original.json) throw failure('hookChanged');
        return expected;
    } catch {
        // Do not resurrect a revoked trust. On a failed grant, only revert our
        // edit if Codex confirms no other writer has updated the config since.
        if (granting && written?.version && sameFile(written.filePath, file)) {
            const prior = layer.config?.hooks?.state?.[reviewed.key]?.trusted_hash ?? null;
            await setTrust(call, reviewed, prior, written.version).catch(() => {});
        }
        throw failure('hookVerifyFailed');
    }
}

// Keep the commit capability in the extension host. Only the native review
// dialog may authorize it, and every review may be consumed at most once.
async function reviewHook({ executable, home, cwd, sourcePath, command, action, validate }) {
    if (!['trust', 'revoke'].includes(action) || typeof command !== 'string' || !command.trim() ||
        typeof validate !== 'function' || typeof home !== 'string' || typeof cwd !== 'string' ||
        !path.isAbsolute(home) || !path.isAbsolute(cwd) ||
        !['config.toml', 'hooks.json'].some(file => sameFile(sourcePath, path.join(home, file)))) {
        throw failure('hookInvalid');
    }
    const opts = { home, cwd, sourcePath, command, action, validate };
    const original = snapshot(home);
    const reviewed = await withServer(executable, home, cwd, call => selectedHook(call, opts));
    const allowed = action === 'trust' ? ['untrusted', 'modified'] : ['trusted'];
    if (!allowed.includes(reviewed.trustStatus)) throw failure('hookChanged');
    await assertUnchanged(opts, original);
    let consumed = false;
    return {
        command, action, sourcePath: reviewed.sourcePath, trustStatus: reviewed.trustStatus,
        timeoutSec: reviewed.timeoutSec,
        async commit() {
            if (consumed) throw failure('hookChanged');
            consumed = true;
            return withServer(executable, home, cwd, call => commitReview(call, opts, original, reviewed));
        }
    };
}

module.exports = {
    bundledCodex, localCodex, queryHooks, hookTrust, trustStates, reviewHook,
    hasManagedBlock, removeManagedBlock, assertRemovable, assertUntrustedSlot
};
