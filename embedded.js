'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const { confirmHook } = require('./consent');
const { bootstrapShell } = require('./remote/runtime');

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const safeText = /^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]{1,4096}$/u;
const failures = new Set(['runtime', 'storage', 'permission', 'bootstrap', 'unsupported', 'invalidConfig', 'timeout']);

function failure(reason) {
    const code = failures.has(reason) ? reason : 'bootstrap';
    return Object.assign(new Error(code), { code });
}

function sshSuffix(authority) {
    return authority?.match(/^ssh-remote\+(.+)$/i)?.[1];
}

function sshAlias(authority) {
    const suffix = sshSuffix(authority);
    if (!suffix || suffix.length % 2 || !/^[0-9a-f]{24,1024}$/i.test(suffix)) return suffix;
    try {
        const parsed = JSON.parse(Buffer.from(suffix, 'hex').toString('utf8'));
        if (typeof parsed.hostName === 'string' && parsed.hostName) return parsed.hostName;
    } catch { /* A literal SSH alias can consist entirely of hex digits. */ }
    return suffix;
}

// Only the machine/user preference can select the directory in which Codex
// settings live. Workspace content cannot redirect hook installation.
function mappedHome(vscode, authority) {
    const homes = vscode.workspace.getConfiguration('codexChime').inspect('remoteHomes')?.globalValue;
    const raw = sshSuffix(authority);
    if (raw && homes && Object.hasOwn(homes, raw)) return homes[raw] ?? '';
    const alias = sshAlias(authority);
    if (alias && homes && Object.hasOwn(homes, alias)) return homes[alias] ?? '';
}

function selectedHome(vscode, authority) {
    const mapped = mappedHome(vscode, authority);
    const home = mapped ?? vscode.workspace.getConfiguration('codexChimeRemote').inspect('codexHome')?.globalValue;
    if (mapped === undefined && !home) return;
    if (typeof home !== 'string' || !path.posix.isAbsolute(home) || !safeText.test(home)) throw failure('invalidConfig');
    return home;
}

function bundle(options) {
    const files = {};
    const add = (name, source = name) => { files[name] = fs.readFileSync(path.join(__dirname, source), 'utf8'); };
    for (const name of ['worker.js', 'runtime.js', 'collector.js', 'storage.js', 'approvals.js', 'approval.py']) {
        add(name, 'remote/' + name);
    }
    for (const name of ['session-monitor.js', 'turn-origin.js', 'sources.js', 'hooks.js', 'node_modules/smol-toml/package.json',
        'node_modules/smol-toml/dist/index.cjs', 'node_modules/smol-toml/LICENSE']) add(name);
    files['package.json'] = JSON.stringify({ version: require('./package.json').version });
    return gzipSync(JSON.stringify({ files, options }));
}

function embeddedChannel(vscode, folders, request, receive, disconnected) {
    const root = folders[0].uri;
    if (!folders.every(folder => folder.uri.scheme === 'vscode-remote' &&
        folder.uri.authority === root.authority && path.posix.isAbsolute(folder.uri.path))) throw failure('unsupported');
    const directory = root.with({ path: '/tmp/codex-chime-' + randomUUID(), query: '', fragment: '' });
    const uri = name => vscode.Uri.joinPath(directory, name);
    const remote = vscode.workspace.fs;
    const { token, clientId, windowId } = request;
    const payload = bundle({
        token, clientId, windowId, folders: folders.map(folder => folder.uri.path),
        home: selectedHome(vscode, root.authority)
    });
    const hash = createHash('sha256').update(payload).digest('hex');
    const loader = fs.readFileSync(path.join(__dirname, 'remote', 'loader.js'), 'utf8');
    const terminal = vscode.window.createTerminal({
        name: 'Codex Chime · Remote-SSH', shellPath: '/bin/sh', cwd: root,
        env: { NODE_OPTIONS: null, NODE_PATH: null, BASH_ENV: null, ENV: null, LD_PRELOAD: null, LD_LIBRARY_PATH: null },
        shellArgs: ['-c', bootstrapShell, 'chime', directory.path, loader, hash],
        hideFromUser: true, isTransient: true
    });
    let closed = false;
    let active = false;
    let reading = false;
    let renewing = false;
    let dirty = false;
    let lastSeq = -1;
    let watcher;
    let heartbeat;
    let poll;
    const connected = () => !closed && vscode.workspace.isTrusted;
    const exit = vscode.window.onDidCloseTerminal(item => {
        if (item !== terminal || closed) return;
        dispose();
        if (active) disconnected();
    });

    function dispose() {
        if (closed) return;
        closed = true;
        watcher?.dispose();
        exit.dispose();
        clearInterval(poll);
        clearInterval(heartbeat);
        terminal.dispose();
    }

    async function read(name, limit = 16384) {
        const target = uri(name);
        const info = await remote.stat(target);
        if (info.type !== vscode.FileType.File || info.size > limit) throw failure('storage');
        const data = await remote.readFile(target);
        if (data.length > limit) throw failure('storage');
        return Buffer.from(data).toString('utf8');
    }

    async function waitFor(name, timeout, startup = false) {
        const end = Date.now() + timeout;
        while (connected() && Date.now() < end) {
            try { return await read(name); }
            catch (err) { if (err.code !== 'FileNotFound') throw err; }
            if (startup) {
                try { throw failure((await read('failure', 64)).trim()); }
                catch (err) { if (err.code !== 'FileNotFound') throw err; }
            }
            await delay(160);
        }
        throw failure(closed ? 'bootstrap' : 'timeout');
    }

    async function write(name, value) {
        if (!connected()) throw failure('timeout');
        await remote.writeFile(uri(name), Buffer.from(JSON.stringify({ ...value, token })));
    }

    async function open() {
        await waitFor('ready', 14000, true);
        if (!connected()) throw failure('timeout');
        await remote.writeFile(uri('bundle.gz'), payload);
        return JSON.parse(await waitFor('hello.json', 16000, true));
    }

    async function pump() {
        if (!connected()) return;
        if (reading) { dirty = true; return; }
        reading = true;
        try {
            const frame = JSON.parse(await read('frame.json', 512 * 1024));
            if (!connected() || frame.token !== token || frame.seq === lastSeq) return;
            // The main bridge accepts only validated, durably recorded batches.
            // Lost acknowledgements can be retried without replaying the alert.
            if (receive(frame)?.accepted) {
                await write('ack.json', { seq: frame.seq });
                lastSeq = frame.seq;
            }
        } catch { /* Poll again during file replacement or transient SSH loss. */ }
        finally {
            reading = false;
            if (dirty) { dirty = false; void pump(); }
        }
    }

    async function renewLease() {
        if (renewing || !connected()) return;
        renewing = true;
        try { await write('lease.json', { at: Date.now() }); }
        catch { /* Retry on the next heartbeat while SSH reconnects. */ }
        finally { renewing = false; }
    }

    function listen() {
        if (!connected()) throw failure('bootstrap');
        active = true;
        try {
            watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(directory, 'frame.json'));
            watcher.onDidCreate(pump);
            watcher.onDidChange(pump);
        } catch { /* Remote providers can disable file watching. */ }
        poll = setInterval(pump, watcher ? 3500 : 1000);
        heartbeat = setInterval(renewLease, 10000);
        void pump();
    }

    async function call(action, data = {}) {
        const id = randomUUID();
        const input = 'request-' + id;
        await write(input + '.tmp', { action, ...data });
        if (!connected()) throw failure('timeout');
        await remote.rename(uri(input + '.tmp'), uri(input + '.json'), { overwrite: false });
        const output = 'response-' + id + '.json';
        const reply = JSON.parse(await waitFor(output, 25000));
        // Keep this ordering even if the link drops between the two deletes.
        void remote.delete(uri(input + '.json')).then(() => remote.delete(uri(output))).catch(() => {});
        return reply;
    }

    async function manage(action, en) {
        if (action === 'test' || action === 'checkTrust') return call(action);
        const prepared = await call('prepare', { operation: action });
        if (!prepared?.ok) return prepared;
        const { reviewId, host, sourcePath, command, timeoutSec } = prepared;
        const valid = value => typeof value === 'string' && safeText.test(value);
        if (!uuid.test(reviewId)) return { ok: false, reason: 'hookInvalid' };
        const commit = () => call('commit', { reviewId });
        const cancel = async (reason = 'cancelled') => {
            await call('cancel', { reviewId }).catch(() => {});
            return { ok: false, reason };
        };
        if (!valid(host) || !valid(sourcePath) || !sourcePath.startsWith('/')) return cancel('hookInvalid');
        const label = sshAlias(root.authority);
        const target = valid(label) && label !== host ? label + ' · ' + host : host;
        if (action === 'trustHook' || action === 'revokeHook') {
            if (!valid(command) || !Number.isFinite(timeoutSec)) return cancel('hookInvalid');
            const review = {
                host: target, sourcePath, command, timeoutSec, action: action === 'trustHook' ? 'trust' : 'revoke',
                async commit() {
                    const reply = await commit();
                    if (!reply?.ok) throw failureForReview(reply?.reason);
                    return reply.trust;
                }
            };
            const result = await confirmHook(vscode, review, { en, remote: true, connected }).catch(err =>
                ({ ok: false, reason: err.reviewReason || 'hookVerifyFailed' }));
            return result.reason === 'cancelled' ? cancel() : result;
        }
        const remove = action === 'removeHook';
        const button = remove ? (en ? 'Remove' : '撤销接入') : (en ? 'Install' : '接入');
        const title = en ? button + ' the Chime PermissionRequest hook on this SSH host?' :
            '在本台 SSH 主机上' + button + '叮咚的 PermissionRequest 提醒？';
        const detail = [target, sourcePath, en ?
            'Chime backs up the existing file. The Python 3 observer stores only approval metadata. Trust is reviewed separately.' :
            '修改前备份已有配置。Python 3 脚本仅记录审批元数据，信任命令需要单独核对。'].join('\n');
        if (!connected() || await vscode.window.showWarningMessage(title, { modal: true, detail }, button) !== button ||
            !connected()) return cancel();
        return commit();
    }

    return { open, listen, manage, dispose };
}

function failureForReview(code) {
    return Object.assign(new Error('Hook review'), { reviewReason: code });
}

module.exports = { embeddedChannel, sshAlias, mappedHome, selectedHome, bundle };
