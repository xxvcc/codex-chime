'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createCollector } = require('./collector');
const { hookState } = require('./approvals');
const { readFile, save, uuid } = require('./storage');

const leaseMs = 45000;
const reviewMs = 150000;
const operations = new Set(['installHook', 'removeHook', 'trustHook', 'revokeHook']);
const reviewErrors = new Set(['hookChanged', 'hookInvalid', 'codexMissing', 'hookTimeout',
    'hookQueryFailed', 'hookWriteFailed', 'hookVerifyFailed', 'revokeFirst']);

function codexHome(override) {
    const selected = override || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    if (!path.isAbsolute(selected) || /[\x00-\x1f]/.test(selected)) throw new Error('Invalid Codex home');
    return fs.existsSync(selected) ? fs.realpathSync(selected) : path.resolve(selected);
}

// Only the private bootstrap directory may be removed. Never follow a
// replacement directory, or a link supplied in place of the original.
function sessionDirectory(dir) {
    const base = process.platform === 'win32' ? os.tmpdir() : '/tmp';
    const name = path.basename(dir);
    const prefix = 'codex-chime-';
    if (dir !== path.join(base, name) || !name.startsWith(prefix) || !uuid.test(name.slice(prefix.length))) {
        throw new Error('Invalid session directory');
    }
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)) {
        throw new Error('Unsafe session directory');
    }
    return stat;
}

function management(collector, cwd, executable, connected) {
    let pending;

    async function prepare(operation) {
        if (!operations.has(operation) || pending) return { ok: false, reason: 'unsupported' };
        const state = hookState(collector.directory);
        const reviewId = randomUUID();
        const expires = Date.now() + reviewMs;
        const valid = () => Date.now() < expires && connected();
        const description = { ok: true, reviewId, sourcePath: state.file, host: os.hostname() };
        if (operation === 'trustHook' || operation === 'revokeHook') {
            const action = operation === 'trustHook' ? 'trust' : 'revoke';
            const review = await state.reviewApproval(executable, cwd, action, valid);
            if (!valid()) return { ok: false, reason: 'cancelled' };
            pending = { reviewId, valid, commit: async () => ({ ok: true, trust: await review.commit() }) };
            return { ...description, command: review.command, timeoutSec: review.timeoutSec };
        }
        const remove = operation === 'removeHook';
        if (!remove && state.status === 'unavailable') return { ok: false, reason: 'python' };
        // Keep the exact snapshot reviewed by the user. change() rechecks
        // both config files and the installed observer before any write.
        pending = { reviewId, valid, commit: () => state.change(remove) };
        return description;
    }

    return async function manage({ action, operation, reviewId }) {
        if (action === 'test') {
            collector.heartbeat();
            return { ok: true };
        }
        if (action === 'checkTrust') return { ok: true, trust: await collector.checkTrust() };
        if (!connected()) return { ok: false, reason: 'cancelled' };
        if (pending && !pending.valid()) pending = undefined;
        if (action === 'prepare') return prepare(operation);
        if (!pending || pending.reviewId !== reviewId || !['commit', 'cancel'].includes(action)) {
            return { ok: false, reason: 'cancelled' };
        }
        const review = pending;
        pending = undefined;
        if (action === 'cancel') return { ok: true };
        try {
            return await review.commit();
        } finally {
            collector.heartbeat();
        }
    };
}

async function start(dir, options) {
    const initial = sessionDirectory(dir);
    if (process.cwd() === dir) process.chdir(path.parse(dir).root);
    const file = name => path.join(dir, name);
    const { token, clientId, windowId, folders, home } = options;
    let collector;
    let manage;
    let pendingFrame;
    let runningRequest = false;
    let lastLease;
    let expires = Date.now() + leaseMs;
    let stopped = false;
    let timer;

    function current() {
        try {
            const stat = sessionDirectory(dir);
            return initial.ino === stat.ino && initial.dev === stat.dev;
        } catch { return false; }
    }

    function dispose() {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        process.off('SIGHUP', dispose);
        process.off('SIGINT', dispose);
        process.off('SIGTERM', dispose);
        collector?.dispose();
        pendingFrame?.resolve({ accepted: false });
        if (current()) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }

    function read(name) {
        try {
            const raw = readFile(file(name), 2048);
            if (!raw) return;
            const data = JSON.parse(raw);
            if (data?.token === token) return data;
        } catch { /* An incomplete request can be retried on the next poll. */ }
    }

    // The collector serializes sends and retries unacknowledged frames
    // from its durable outbox. A stale ACK cannot acknowledge the retry.
    function send(frame) {
        const body = JSON.stringify(frame);
        if (stopped || !current() || Buffer.byteLength(body) > 512 * 1024) return { accepted: false };
        pendingFrame?.resolve({ accepted: false });
        save(file('frame.json'), body);
        return new Promise(resolve => { pendingFrame = { seq: frame.seq, resolve }; });
    }

    async function processRequest(name, request) {
        runningRequest = true;
        try {
            let result;
            try {
                result = await manage(request);
            } catch (error) {
                const reason = error.code === 'EACCES' ? 'permission' : 'invalidConfig';
                result = { ok: false, reason: reviewErrors.has(error.code) ? error.code : reason };
            }
            if (!stopped && current()) save(file(name.replace('request-', 'response-')), JSON.stringify(result));
        } finally {
            runningRequest = false;
        }
    }

    function poll() {
        try {
            if (!current() || read('stop.json') || Date.now() >= expires) return dispose();
            // Only a new message renews the lease. The clocks on the VPS
            // and Windows host can be hours apart.
            const at = read('lease.json')?.at;
            if (Number.isSafeInteger(at) && at !== lastLease) {
                lastLease = at;
                expires = Date.now() + leaseMs;
            }
            if (pendingFrame && read('ack.json')?.seq === pendingFrame.seq) {
                pendingFrame.resolve({ accepted: true });
                pendingFrame = undefined;
            }
            if (!manage || runningRequest) return;
            for (const name of fs.readdirSync(dir)) {
                if (!name.startsWith('request-') || !name.endsWith('.json') || !uuid.test(name.slice(8, -5))) continue;
                // VS Code may stat the request after its rename. The sender
                // removes it before deleting the response that marks it done.
                if (fs.existsSync(file(name.replace('request-', 'response-')))) continue;
                const request = read(name);
                if (request) {
                    void processRequest(name, request).catch(dispose);
                    break;
                }
            }
        } catch { dispose(); }
    }

    process.once('SIGHUP', dispose);
    process.once('SIGINT', dispose);
    process.once('SIGTERM', dispose);
    timer = setInterval(poll, 200);
    try {
        if (![clientId, windowId, token].every(id => typeof id === 'string' && uuid.test(id)) ||
            !Array.isArray(folders) || !folders.length || !folders.every(root => path.posix.isAbsolute(root))) {
            throw new Error('Invalid window options');
        }
        const selected = codexHome(home);
        const { discoverCodex, discoverTurnLogs } = require('./runtime');
        const executable = await discoverCodex();
        if (stopped || !current() || read('stop.json')) return dispose();
        collector = createCollector({
            home: selected, folders, clientId, token, enabled: true,
            codex: !!executable, executable, send, turnLogs: discoverTurnLogs
        });
        const connected = () => !stopped && Date.now() < expires && current() && !read('stop.json') &&
            collector.connected() && codexHome(home) === selected;
        manage = management(collector, folders[0], executable, connected);
        const hello = { ...collector.handshake(), supportsHookTrust: true, supportsConsent: true };
        save(file('hello.json'), JSON.stringify(hello));
    } catch (error) {
        clearInterval(timer);
        collector?.dispose();
        if (!stopped && current()) {
            timer = setTimeout(dispose, 10000);
            save(file('failure'), error.code === 'EACCES' ? 'permission' : 'storage');
        }
    }
    return { dispose };
}

module.exports = { start };
