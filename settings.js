const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { hasNotificationTarget } = require('./identity');
const { clients, receiptClient, remoteMonitoring } = require('./sources');

const coreSignals = { complete: 'TurnComplete', approval: 'PermissionRequest', question: 'Question' };
const extraSignals = {
    failed: 'Failed', allDone: 'AllDone', stalled: 'Stalled', timeout: 'Timeout',
    disconnected: 'Disconnected', quota: 'Quota', recovered: 'Recovered', started: 'Started', cancelled: 'Cancelled'
};
const signals = { ...coreSignals, ...extraSignals };
const themes = { original: ['complete', 'approval'], wood: ['wood', 'wood-pair'], glass: ['glass', 'glass-pair'] };
const builtins = [...Object.values(themes).flat(), ...Object.keys(extraSignals)];
const defaults = {
    cardScreen: 'primary', idleMinutes: 0,
    awaySeconds: 0, settleSeconds: 0, batchSeconds: 0,
    monitor: true, remoteMonitor: true, flash: false, approvalDelay: 0, speakTitle: false,
    language: 'zh', desktop: false, voice: false, focusQuiet: false, minSeconds: 0, repeatSeconds: 0,
    mode: 'normal', mergeComplete: false, focusWait: false, followDnd: false, quietStart: '', quietEnd: '',
    voiceRate: 0, voiceName: '', voiceVolume: 100, voiceComplete: '', voiceApproval: '', voiceQuestion: '',
    cardTheme: 'dark', cardSeconds: 7, cardWidth: 340, keepWaiting: false, showSummary: false
};
const ranges = { voiceRate: [-10, 10], voiceVolume: [0, 100], cardSeconds: [3, 60], cardWidth: [280, 520] };

function validPolicy(name, value) {
    if (name === 'awaySeconds') return [0, 15, 30, 60].includes(value);
    if (name === 'settleSeconds' || name === 'batchSeconds') return [0, 5, 10].includes(value);
    if (name === 'idleMinutes') return [0, 3, 5, 10, 15, 30].includes(value);
    if (name === 'cardScreen') return ['primary', 'source'].includes(value);
    if (name === 'cardTheme') return ['dark', 'light', 'system'].includes(value);
    if (name === 'approvalDelay') return [0, 1, 2, 3].includes(value);
    if (name === 'language') return ['zh', 'en'].includes(value);
    if (name === 'minSeconds') return Number.isInteger(value) && value >= 0 && value <= 300;
    if (name === 'repeatSeconds') return [0, 30, 60, 120, 300].includes(value);
    if (name === 'mode') return ['normal', 'office', 'meeting', 'focus', 'silent'].includes(value);
    if (Object.hasOwn(ranges, name)) {
        const [min, max] = ranges[name];
        return Number.isInteger(value) && value >= min && value <= max;
    }
    if (['voiceName', 'voiceComplete', 'voiceApproval', 'voiceQuestion'].includes(name)) {
        return typeof value === 'string' && value.length <= 200 && !/[\x00-\x1f]/.test(value);
    }
    if (name === 'quietStart' || name === 'quietEnd') {
        return typeof value === 'string' && (value === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(value));
    }
    return Object.hasOwn(defaults, name) && typeof defaults[name] === 'boolean' && typeof value === 'boolean';
}

function eventVolume(volume, legacyRing) {
    if (legacyRing === false) return 0;
    return Number.isInteger(volume) ? Math.min(100, Math.max(0, volume)) : 100;
}

// Zero remains the mute signal for older players and sound packs. Only a
// muted rule needs a second value, the level to restore on the next click.
function ringLevels(rule, legacyRing = rule?.ring) {
    const volume = eventVolume(rule?.volume, legacyRing);
    const lastVolume = Number.isInteger(rule?.volume) && rule.volume > 0 ? rule.volume : rule?.lastVolume;
    if (!volume && Number.isInteger(lastVolume) && lastVolume >= 1 && lastVolume <= 100) {
        return { volume, lastVolume };
    }
    return { volume };
}

function setEventRing(rule, enabled) {
    if (typeof enabled !== 'boolean') return;
    const muted = ringLevels(rule, false);
    delete rule.ring;
    delete rule.lastVolume;
    if (enabled) rule.volume = muted.lastVolume ?? 100;
    else Object.assign(rule, muted);
}

function normalizeEvents(events, legacy) {
    const result = {};
    for (const name of Object.keys(signals)) {
        const item = events?.[name];
        const sound = item?.sound;
        const core = Object.hasOwn(coreSignals, name);
        const fallback = core ? (name === 'complete' ? 'complete' : 'approval') : name;
        const rule = {
            enabled: typeof item?.enabled === 'boolean' ? item.enabled : core || name === 'failed',
            ...ringLevels(item),
            sound: builtins.includes(sound) || isLocalWave(sound) ? sound : fallback
        };
        for (const channel of ['voice', 'desktop']) {
            if (typeof item?.[channel] === 'boolean') rule[channel] = item[channel];
        }
        result[name] = rule;
    }
    // Older releases used the completion rule for failures, with a separate sound preference.
    if (legacy && !events?.failed) {
        const levels = ringLevels(events?.complete, legacy.failureSound === true);
        result.failed = { enabled: result.complete.enabled, ...levels, sound: 'wood', voice: false };
    }
    if (!events?.timeout && legacy?.repeatSeconds > 0) {
        result.timeout = { ...result.question, enabled: true };
    }
    return result;
}

// Older installs repeated each prompt's own sound until the user chose a separate timeout rule.
function soundProfile(profile, legacy) {
    const events = normalizeEvents(profile.events, legacy);
    if (profile.inheritTimeout === true || (!profile.events?.timeout && legacy?.repeatSeconds > 0)) {
        return { events, inheritTimeout: true };
    }
    return { events };
}

function isLocalWave(file) {
    return typeof file === 'string' && /^[a-z]:\\/i.test(file) && /\.wav$/i.test(file);
}

function validProject(project) {
    const folder = project?.path;
    if (typeof folder === 'string' && /^ssh:[a-f0-9-]{36}\/[a-f0-9]{32,64}$/.test(folder)) return true;
    return typeof folder === 'string' && path.win32.isAbsolute(folder) && !/[\x00-\x1f]/.test(folder);
}

function readSettings(directory) {
    return loadSettings(directory).settings;
}

function loadSettings(directory) {
    const file = path.join(directory, 'settings.json');
    let source = {};
    let existing = true;
    try {
        source = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        if (!source || typeof source !== 'object' || Array.isArray(source)) throw new SyntaxError('Invalid settings');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        existing = false;
    }
    // The old Remote-SSH preference also controlled whether a worker could run.
    // A valid current setting below takes precedence over the legacy value.
    const policies = { ...defaults, focusWait: source.focusQuiet === true, remoteMonitor: source.sources?.remote !== false };
    for (const key of Object.keys(defaults)) {
        if (validPolicy(key, source[key])) policies[key] = source[key];
    }
    if (policies.settleSeconds) policies.batchSeconds = 0;
    const original = source.projects === undefined ? [] : source.projects;
    const entries = Array.isArray(original) ? original : [];
    const projects = entries.filter(validProject).map(project => ({
        path: project.path,
        ...(project.path.startsWith('ssh:') && { label: cleanName(project.label) }),
        displayName: cleanName(project.displayName),
        spokenName: cleanName(project.spokenName),
        muteUntil: Number.isSafeInteger(project.muteUntil) ? project.muteUntil : 0,
        ...soundProfile(project, source)
    }));
    const alertsSince = Number.isSafeInteger(source.alertsSince) && source.alertsSince >= 0 ? source.alertsSince : 0;
    if ((Object.hasOwn(source, 'enabled') || alertsSince > 0) && typeof source.enabled !== 'boolean') {
        throw new SyntaxError('Invalid alert switch');
    }
    const settings = {
        ...policies,
        enabled: source.enabled !== false,
        alertsSince,
        remoteAlertsSince: Number.isSafeInteger(source.remoteAlertsSince) && source.remoteAlertsSince >= 0
            ? source.remoteAlertsSince : 0,
        muteUntil: Number.isSafeInteger(source.muteUntil) ? source.muteUntil : 0,
        ...soundProfile(source, existing ? source : null),
        invalidProjectCount: Array.isArray(original) ? original.length - projects.length : 1,
        projects
    };
    return { settings, original, source };
}

// Preserve fields written by newer extensions on disk without exposing them to the panel.
function keepUnknown(source, current, known) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return current;
    const extra = Object.entries(source).filter(([name]) => !known.includes(name));
    return { ...Object.fromEntries(extra), ...current };
}

function storedProfile(source, profile, known) {
    const stored = keepUnknown(source, profile, known);
    if (!profile.events) return stored;
    stored.events = keepUnknown(source?.events, profile.events, Object.keys(signals));
    for (const [key, event] of Object.entries(profile.events)) {
        // A direct volume edit can also turn the chime back on.
        if (event.volume > 0) delete event.lastVolume;
        stored.events[key] = keepUnknown(source?.events?.[key], event,
            ['sound', 'volume', 'lastVolume', 'ring', 'voice', 'desktop', 'enabled']);
    }
    return stored;
}

// Keep unrecognized entries on disk, outside the editable settings sent to the webview.
function mergeProjects(original, projects) {
    if (!Array.isArray(original)) return projects.length ? [original, ...projects] : original;
    const merged = [];
    let index = 0;
    for (const entry of original) {
        if (!validProject(entry)) merged.push(entry);
        else if (index < projects.length) merged.push(projects[index++]);
    }
    return merged.concat(projects.slice(index));
}

function cleanName(value) {
    return typeof value === 'string' ? value.replace(/[\x00-\x1f]/g, '').trim().slice(0, 40) : '';
}

// Timestamp before queuing so a delayed retry cannot undo a newer click in a peer.
function createMasterSwitch(directory) {
    return enabled => updateSettings(directory, next => { next.enabled = enabled; }, process.hrtime.bigint());
}

function newerSwitchSaved(last, requested) {
    // Windows extension hosts share the monotonic clock. Ignore a future stamp
    // left over from a previous boot. Keep this bookkeeping out of the webview.
    if (typeof last !== 'string' || !/^\d{1,20}$/.test(last)) return false;
    const ticks = BigInt(last);
    return ticks > requested && ticks <= process.hrtime.bigint();
}

function nextAlertBoundary(previous) {
    const now = Date.now();
    // Distinguish switches in one millisecond without retaining a future cutoff
    // after a system clock rollback.
    return previous >= now && previous - now < 1000 ? previous + 1 : now;
}

// One queue per settings file for all controls, including themes, events and pauses.
// A failed write is reported to its caller without poisoning the next edit.
const writes = new Map();
function updateSettings(directory, edit, requested) {
    const key = path.resolve(directory);
    const previous = writes.get(key);
    const run = () => writeSettings(key, edit, requested);
    const save = previous ? previous.then(run, run) : run();
    writes.set(key, save);
    const release = () => { if (writes.get(key) === save) writes.delete(key); };
    save.then(release, release);
    return save;
}

// When another extension host holds the lock, register our place in line. A newer
// window must not sneak in during the retry delay. Ignore abandoned requests.
async function acquireSettingsLock(directory, lock) {
    const started = process.hrtime.bigint();
    const ticket = path.join(directory, 'settings-' + started + '-' + process.pid + '.wait');
    let waiting = false;
    try {
        for (let attempt = 0; ; attempt++) {
            let busy = false;
            try {
                fs.mkdirSync(lock);
            } catch (error) {
                if (error.code !== 'EEXIST' || attempt >= 30) throw error;
                if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs || Date.now()) > 30000) {
                    try { fs.rmdirSync(lock); } catch { /* Another window released it. */ }
                }
                busy = true;
            }
            if (!busy) {
                let acquired = false;
                try {
                    const older = fs.readdirSync(directory).some(name => {
                        const match = /^settings-(\d{1,20})-\d+\.wait$/.exec(name);
                        if (!match) return false;
                        const time = BigInt(match[1]);
                        if (time > process.hrtime.bigint() || process.hrtime.bigint() - time > 1000000000n) {
                            try { fs.unlinkSync(path.join(directory, name)); } catch { /* Another host cleaned up. */ }
                            return false;
                        }
                        return time < started;
                    });
                    if (!older) {
                        acquired = true;
                        return;
                    }
                    if (attempt >= 36) throw new Error('Settings are busy');
                } finally {
                    if (!acquired) fs.rmdirSync(lock);
                }
            }
            if (!waiting) {
                fs.writeFileSync(ticket, '', { flag: 'wx' });
                waiting = true;
            }
            await new Promise(resolve => setTimeout(resolve, 30));
        }
    } finally {
        if (waiting) {
            try { fs.unlinkSync(ticket); } catch { /* Expired tickets are ignored. */ }
        }
    }
}

async function writeSettings(directory, edit, requested) {
    fs.mkdirSync(directory, { recursive: true });
    const lock = path.join(directory, 'settings.lock');
    const destination = path.join(directory, 'settings.json');
    const temporary = path.join(directory, randomUUID() + '.tmp');
    await acquireSettingsLock(directory, lock);
    try {
        const { settings: next, original, source } = loadSettings(directory);
        if (requested !== undefined && newerSwitchSaved(source.alertsRequest, requested)) return next;
        const previous = next.enabled;
        const watching = remoteMonitoring(next);
        edit(next);
        if (watching !== remoteMonitoring(next)) {
            next.remoteAlertsSince = nextAlertBoundary(next.remoteAlertsSince);
        }
        // An explicit "on" can overtake another window's "off". Establish the
        // boundary now, even if the stored value is still on. The retry must
        // never invalidate notifications created after this click.
        if (requested !== undefined || next.enabled !== previous) {
            next.alertsSince = nextAlertBoundary(next.alertsSince);
            source.alertsRequest = String(requested ?? process.hrtime.bigint());
        }
        const { invalidProjectCount, ...current } = next;
        const stored = storedProfile(source, current, ['inheritTimeout', 'failureSound', 'invalidProjectCount',
            'autoRead', 'sources', 'presentation', 'presentationUntil', 'floating']);
        // Never discard user-authored aliases or pins kept for a downgrade.
        if (stored.sessions && typeof stored.sessions === 'object' && !Object.keys(stored.sessions).length) {
            delete stored.sessions;
        }
        const extra = keepUnknown(source.sources, {}, [...clients, 'desktop', 'cli']);
        if (Object.keys(extra).length) stored.sources = extra;
        const projects = new Map(Array.isArray(original) ? original.filter(validProject).map(p => [p.path, p]) : []);
        stored.projects = current.projects.map(project => {
            const saved = storedProfile(projects.get(project.path), project, ['inheritTimeout']);
            if (saved.color === '') delete saved.color;
            return saved;
        });
        if (invalidProjectCount) stored.projects = mergeProjects(original, stored.projects);
        fs.writeFileSync(temporary, JSON.stringify(stored, null, 2) + '\n', { flag: 'wx' });
        fs.renameSync(temporary, destination);
        return next;
    } finally {
        fs.rmSync(temporary, { force: true });
        fs.rmdirSync(lock);
    }
}

const receiptId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// Migrate only the extension's obsolete switches and empty read markers.
// Neither delivery receipts nor pending/done markers are read-state metadata.
async function retireLegacyData(directory) {
    const folder = path.join(directory, 'receipts');
    for (const name of receiptNames(directory)) {
        if (!name.endsWith('.read') || !receiptId.test(name.slice(0, -5))) continue;
        const file = path.join(folder, name);
        try {
            const stat = fs.lstatSync(file);
            if (stat.isFile() && stat.size === 0) fs.unlinkSync(file);
        } catch { /* A rotating or busy marker can wait until the next launch. */ }
    }
    const { source } = loadSettings(directory);
    if (['floating', 'autoRead', 'presentation', 'presentationUntil'].some(key => Object.hasOwn(source, key)) ||
        (source.sessions && typeof source.sessions === 'object' && !Object.keys(source.sessions).length) ||
        [...clients, 'desktop', 'cli'].some(key => Object.hasOwn(source.sources ?? {}, key))) {
        await updateSettings(directory, () => {});
    }
}

// Cache receipt contents, but check resolution markers on every refresh.
let receiptCache = new Map();
function cachedReceipt(file, next) {
    try {
        const stat = fs.statSync(file);
        const prior = receiptCache.get(file);
        if (prior && prior.ino === stat.ino && prior.size === stat.size &&
            prior.mtimeMs === stat.mtimeMs && prior.ctimeMs === stat.ctimeMs) {
            next.set(file, prior);
            return prior.data;
        }
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        next.set(file, { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, data });
        return data;
    } catch (error) {
        // Incomplete or rotated receipts are normal. A read failure needs a
        // retry so it cannot silently clear the last good pending state.
        if (error.code === 'ENOENT') return;
        if (error instanceof SyntaxError) return null;
        throw error;
    }
}

function receiptNames(directory) {
    try { return new Set(fs.readdirSync(path.join(directory, 'receipts'))); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return new Set();
    }
}

function history(directory, references, names = receiptNames(directory), stats = { invalidRecords: 0 }) {
    const file = path.join(directory, 'history.jsonl');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    const entries = [];
    const folder = path.join(directory, 'receipts');
    const next = new Map();
    for (const line of text.trim().split(/\r?\n/).slice(-100)) {
        if (!line.trim()) continue;
        try {
            const record = JSON.parse(line);
            if (!record || typeof record !== 'object' || Array.isArray(record)) {
                stats.invalidRecords++;
                continue;
            }
            // An excluded client's locked receipt must not block the editor's history.
            if (record.client != null && !clients.includes(record.client)) continue;
            const { at, event, project, reason, id, channels, source, trigger } = record;
            if (Object.hasOwn(signals, event) && Number.isFinite(at) && Math.abs(at) <= 8640000000000000) {
                const item = { at, event, project, reason, source };
                if (['log', 'hook', 'notify', 'repeat', 'remote', 'card'].includes(trigger)) item.trigger = trigger;
                let ref;
                if (typeof id === 'string' && receiptId.test(id)) {
                    item.id = id;
                    item.channels = { ...channels };
                    const receipt = names.has(id + '.json') && cachedReceipt(path.join(folder, id + '.json'), next);
                    if (receipt) Object.assign(item.channels, receipt);
                    if (item.channels.outcome) {
                        item.reason = item.channels.outcome;
                        delete item.channels.outcome;
                    }
                    for (const channel of ['sound', 'voice', 'desktop', 'flash']) {
                        const timeout = reason === 'deferred' ? 360000 : 90000;
                        if (item.channels[channel] === 'pending' && Date.now() - at > timeout) {
                            item.channels[channel] = 'unknown';
                        }
                    }
                    // Delivery errors and the lifetime of the underlying request are independent.
                    const resolved = item.reason === 'resolved';
                    const states = Object.values(item.channels);
                    if (states.includes('error') || states.includes('unknown') || receipt === null) {
                        item.reason = states.some(state => state === 'ok' || state === 'fallback') ? 'partial' : 'error';
                    } else if (['played', 'repeat'].includes(item.reason) && states.length &&
                        states.every(state => state === 'off' || state === 'skipped')) {
                        item.reason = 'silent';
                    }
                    ref = names.has(id + '.ref') && cachedReceipt(path.join(folder, id + '.ref'), next);
                    if (receipt === null || ref === null) stats.invalidRecords++;
                    item.canOpen = hasNotificationTarget(ref?.route);
                    if (event === 'approval' && validPolicy('approvalDelay', ref?.approvalDelay)) {
                        item.approvalDelay = ref.approvalDelay;
                    }
                    // Earlier releases could not prove who submitted a resumed turn.
                    // Keep those rows visible without reviving their requests.
                    item.pending = !!ref?.waiting && ref.vscodeOnly === true && ref.turnVerified === true &&
                        record.vscodeOnly === true && record.turnVerified === true && !resolved && Date.now() - at < 86400000 &&
                        !names.has(id + '.done');
                } else if (id != null) stats.invalidRecords++;
                const origin = receiptClient(record, ref);
                if (!origin) continue;
                if (ref) references?.set(id, ref);
                item.client = origin;
                entries.push(item);
            } else if (!Number.isFinite(at) || Math.abs(at) > 8640000000000000) stats.invalidRecords++;
        } catch (error) {
            if (error.code) throw error;
            // A concurrent write can leave a partial last line.
            stats.invalidRecords++;
        }
    }
    receiptCache = next;
    return entries.sort((a, b) => b.at - a.at);
}

// Recheck outstanding prompts even after history rotation or a clear.
function pendingEntries(directory, entries, references, names = receiptNames(directory), stats = { invalidRecords: 0 }) {
    const folder = path.join(directory, 'receipts');
    const tracked = entries.slice();
    for (const name of names) {
        if (!/^[\da-f-]{36}\.pending$/i.test(name)) continue;
        const id = name.slice(0, -8);
        if (references.has(id)) continue;
        try {
            const ref = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
            if (!ref.waiting || !Number.isFinite(ref.at) || Date.now() - ref.at >= 86400000) {
                try { fs.rmSync(path.join(folder, name), { force: true }); }
                catch { /* An expired receipt can be removed on a later scan. */ }
                continue;
            }
            if (ref.vscodeOnly !== true || ref.turnVerified !== true) continue;
            const client = receiptClient(ref);
            if (!client) continue;
            references.set(id, ref);
            tracked.push({ id, at: ref.at, event: ref.kind, pending: true, client });
        } catch (error) {
            if (error.code && error.code !== 'ENOENT') throw error;
            if (error instanceof SyntaxError) stats.invalidRecords++;
        }
    }
    return tracked.sort((a, b) => b.at - a.at);
}

// A failed optional read must not tear down monitoring or mark outstanding
// requests as resolved. Cached pending requests still expire during a fault.
function recordReader(directory) {
    let last = { entries: [], tracked: [], references: new Map(), invalidRecords: 0 };
    return function read() {
        try {
            const names = receiptNames(directory);
            const references = new Map();
            const stats = { invalidRecords: 0 };
            const entries = history(directory, references, names, stats);
            const tracked = pendingEntries(directory, entries, references, names, stats);
            last = { entries, tracked, references, ...stats };
            return last;
        } catch (error) {
            if (!error.code) throw error;
            const recent = item => !item.pending || Date.now() - item.at < 86400000;
            return { unavailable: true, references: last.references, invalidRecords: last.invalidRecords,
                entries: last.entries.map(item => recent(item) ? item : { ...item, pending: false }),
                tracked: last.tracked.filter(recent) };
        }
    };
}

function checkWave(file) {
    if (!isLocalWave(file) || fs.statSync(file).size > 4 * 1024 * 1024) throw new Error('请选择本机 WAV 文件，最大 4 MB。');
    const audio = fs.readFileSync(file);
    validateWave(audio);
    return audio;
}

function validateWave(wav) {
    const invalid = new Error('请选择 3 秒以内、16 位 PCM 编码、单声道或双声道的 WAV 文件（最大 4 MB）。');
    if (wav.length > 4194304 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw invalid;
    let bytesPerSecond = 0;
    let frameSize = 0;
    for (let start = 12; start + 8 <= wav.length;) {
        const tag = wav.toString('ascii', start, start + 4);
        const length = wav.readUInt32LE(start + 4);
        const data = start + 8;
        if (data + length > wav.length) throw invalid;
        if (tag === 'fmt ') {
            if (length < 16 || wav.readUInt16LE(data) !== 1 || wav.readUInt16LE(data + 14) !== 16) throw invalid;
            const channels = wav.readUInt16LE(data + 2);
            if (![1, 2].includes(channels)) throw invalid;
            frameSize = channels * 2;
            bytesPerSecond = frameSize * wav.readUInt32LE(data + 4);
        }
        if (tag === 'data') {
            if (length > 0 && length <= bytesPerSecond * 3 && length % frameSize === 0) return;
            throw invalid;
        }
        start = data + length + length % 2;
    }
    throw invalid;
}

function reference(directory, id) {
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id)) return;
    const file = path.join(directory, 'receipts', id + '.ref');
    if (fs.existsSync(file)) {
        try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* Entry expired. */ }
    }
}

module.exports = { readSettings, updateSettings, createMasterSwitch, retireLegacyData, history, pendingEntries, recordReader, reference, checkWave, validateWave,
    signals, coreSignals, extraSignals, themes, builtins, validPolicy, ringLevels, setEventRing };
