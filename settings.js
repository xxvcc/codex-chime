const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { sessionPreferences } = require('./identity');
const { clients, sourceSettings, sourceEnabled, receiptClient } = require('./sources');

const coreSignals = { complete: 'TurnComplete', approval: 'PermissionRequest', question: 'Question' };
const extraSignals = {
    failed: 'Failed', allDone: 'AllDone', stalled: 'Stalled', timeout: 'Timeout',
    disconnected: 'Disconnected', quota: 'Quota', recovered: 'Recovered', started: 'Started', cancelled: 'Cancelled'
};
const signals = { ...coreSignals, ...extraSignals };
const themes = { original: ['complete', 'approval'], wood: ['wood', 'wood-pair'], glass: ['glass', 'glass-pair'] };
const builtins = [...Object.values(themes).flat(), ...Object.keys(extraSignals)];
const defaults = {
    presentation: false, autoRead: true, cardScreen: 'primary', idleMinutes: 0,
    awaySeconds: 0, settleSeconds: 0, batchSeconds: 0,
    monitor: true, flash: false, floating: false, approvalDelay: 0, speakTitle: false,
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

function normalizeEvents(events, legacy) {
    const result = {};
    for (const name of Object.keys(signals)) {
        const item = events?.[name];
        const sound = item?.sound;
        const core = Object.hasOwn(coreSignals, name);
        const fallback = core ? (name === 'complete' ? 'complete' : 'approval') : name;
        const rule = {
            enabled: typeof item?.enabled === 'boolean' ? item.enabled : core || name === 'failed',
            volume: eventVolume(item?.volume, item?.ring),
            sound: builtins.includes(sound) || isLocalWave(sound) ? sound : fallback
        };
        for (const channel of ['voice', 'desktop']) {
            if (typeof item?.[channel] === 'boolean') rule[channel] = item[channel];
        }
        result[name] = rule;
    }
    // Older releases used the completion rule for failures, with a separate sound preference.
    if (legacy && !events?.failed) {
        const volume = eventVolume(events?.complete?.volume, legacy.failureSound === true);
        result.failed = { enabled: result.complete.enabled, volume, sound: 'wood', voice: false };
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

function setPresentation(settings, enabled, minutes = 0) {
    if (typeof enabled !== 'boolean' || ![0, 15, 30, 60].includes(minutes)) {
        throw new Error('请选择有效的演示时长。');
    }
    settings.presentation = enabled;
    settings.presentationUntil = enabled && minutes ? Date.now() + minutes * 60000 : 0;
}

function loadSettings(directory) {
    const file = path.join(directory, 'settings.json');
    let source = {};
    const existing = fs.existsSync(file);
    if (existing) {
        source = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    }
    const policies = { ...defaults, focusWait: source.focusQuiet === true };
    for (const key of Object.keys(defaults)) {
        if (validPolicy(key, source[key])) policies[key] = source[key];
    }
    // Keep the elapsed deadline until the next write so a restarted host can clean up older players' settings.
    const until = source.presentationUntil;
    policies.presentationUntil = policies.presentation && Number.isSafeInteger(until) &&
        until > 0 && until <= 8640000000000000 ? until : 0;
    if (policies.presentationUntil && policies.presentationUntil <= Date.now()) policies.presentation = false;
    if (policies.settleSeconds) policies.batchSeconds = 0;
    const original = source.projects === undefined ? [] : source.projects;
    const entries = Array.isArray(original) ? original : [];
    const projects = entries.filter(validProject).map(project => ({
        path: project.path,
        ...(project.path.startsWith('ssh:') && { label: cleanName(project.label) }),
        displayName: cleanName(project.displayName),
        color: typeof project.color === 'string' && /^#[0-9a-f]{6}$/i.test(project.color) ? project.color : '',
        spokenName: cleanName(project.spokenName),
        muteUntil: Number.isSafeInteger(project.muteUntil) ? project.muteUntil : 0,
        ...soundProfile(project, source)
    }));
    const settings = {
        ...policies,
        sources: sourceSettings(source.sources, existing),
        enabled: source.enabled !== false,
        muteUntil: Number.isSafeInteger(source.muteUntil) ? source.muteUntil : 0,
        ...soundProfile(source, existing ? source : null),
        sessions: sessionPreferences(source.sessions),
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
        stored.events[key] = keepUnknown(source?.events?.[key], event,
            ['sound', 'volume', 'ring', 'voice', 'desktop', 'enabled']);
    }
    return stored;
}

const sessionFields = ['alias', 'pinned', 'muteUntil', 'mutedTurn', 'dismissed', 'binding'];

function storedSessions(source, sessions) {
    const stored = {};
    for (const [id, pref] of Object.entries(sessions)) {
        const prior = source?.[id];
        const saved = keepUnknown(prior, pref, sessionFields);
        // Binding metadata belongs to a specific window and project.
        if (pref.binding && prior?.binding?.windowId === pref.binding.windowId &&
            prior.binding.project === pref.binding.project) {
            saved.binding = keepUnknown(prior.binding, pref.binding, ['windowId', 'project']);
        }
        if (Object.keys(saved).length) stored[id] = saved;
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

// Multiple VS Code windows share this file. Apply a single edit to the latest version.
async function updateSettings(directory, edit) {
    fs.mkdirSync(directory, { recursive: true });
    const lock = path.join(directory, 'settings.lock');
    const destination = path.join(directory, 'settings.json');
    const temporary = path.join(directory, randomUUID() + '.tmp');
    for (let attempt = 0; ; attempt++) {
        try {
            fs.mkdirSync(lock);
            break;
        } catch (error) {
            if (error.code !== 'EEXIST' || attempt >= 30) throw error;
            if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs || Date.now()) > 30000) {
                try { fs.rmdirSync(lock); } catch { /* Another window released it. */ }
            }
            await new Promise(resolve => setTimeout(resolve, 30));
        }
    }
    try {
        const { settings: next, original, source } = loadSettings(directory);
        if (!next.presentation) next.presentationUntil = 0;
        // A newer version may have stored only unknown options for a session.
        // Give edits an empty slot so explicit deletion still removes the entry.
        for (const [id, pref] of Object.entries(source.sessions || {})) {
            if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) || next.sessions[id]) continue;
            if (Object.keys(keepUnknown(pref, {}, sessionFields)).length) next.sessions[id] = {};
        }
        edit(next);
        const { invalidProjectCount, ...current } = next;
        const stored = storedProfile(source, current, ['inheritTimeout', 'failureSound', 'invalidProjectCount']);
        stored.sources = keepUnknown(source.sources, current.sources, clients);
        stored.sessions = storedSessions(source.sessions, current.sessions);
        next.sessions = sessionPreferences(current.sessions);
        const projects = new Map(Array.isArray(original) ? original.filter(validProject).map(p => [p.path, p]) : []);
        stored.projects = current.projects.map(project => storedProfile(projects.get(project.path), project, ['inheritTimeout']));
        if (invalidProjectCount) stored.projects = mergeProjects(original, stored.projects);
        fs.writeFileSync(temporary, JSON.stringify(stored, null, 2) + '\n', { flag: 'wx' });
        fs.renameSync(temporary, destination);
        return next;
    } finally {
        fs.rmSync(temporary, { force: true });
        fs.rmdirSync(lock);
    }
}

// Only retain metadata for files referenced by the latest history. Read and done
// flags are re-evaluated from the current directory listing on every refresh.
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
        next.set(file, { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, data });
        return data;
    } catch { /* A worker may still be writing a receipt or rotating history. */ }
}

function history(directory, references, sources) {
    const file = path.join(directory, 'history.jsonl');
    if (!fs.existsSync(file)) return [];
    const entries = [];
    const folder = path.join(directory, 'receipts');
    const next = new Map();
    let names;
    try { names = new Set(fs.readdirSync(folder)); }
    catch { names = new Set(); }
    for (const line of fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-100)) {
        try {
            const { at, event, project, reason, id, durationMs, channels, source, trigger, client } = JSON.parse(line);
            if (Object.hasOwn(signals, event) && Number.isFinite(at) && Math.abs(at) <= 8640000000000000) {
                const item = { at, event, project, reason, durationMs, source };
                if (['log', 'hook', 'notify', 'repeat', 'remote', 'card'].includes(trigger)) item.trigger = trigger;
                let ref;
                if (typeof id === 'string' && /^[\da-f-]{36}$/i.test(id)) {
                    item.id = id;
                    item.channels = { ...channels };
                    if (names.has(id + '.json')) {
                        Object.assign(item.channels, cachedReceipt(path.join(folder, id + '.json'), next));
                    }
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
                    const states = Object.values(item.channels);
                    if (states.includes('error') || states.includes('unknown')) {
                        item.reason = states.includes('ok') ? 'partial' : 'error';
                    }
                    ref = names.has(id + '.ref') && cachedReceipt(path.join(folder, id + '.ref'), next);
                    if (ref) references?.set(id, ref);
                    item.canOpen = !!ref?.route?.session;
                    item.pending = !!ref?.waiting && item.reason !== 'resolved' && Date.now() - at < 86400000 &&
                        !names.has(id + '.done');
                    item.cancelledBeforeDelivery = item.reason === 'resolved' &&
                        states.every(state => state === 'off' || state === 'skipped');
                    item.unread = !!ref && !item.cancelledBeforeDelivery && !names.has(id + '.read');
                }
                const origin = receiptClient({ client, trigger }, ref);
                if (!sourceEnabled(sources, origin)) continue;
                if (origin) item.client = origin;
                entries.push(item);
            }
        } catch { /* A concurrent write can leave a partial last line. */ }
    }
    receiptCache = next;
    return entries.sort((a, b) => b.at - a.at);
}

// After history rotation or a clear, outstanding prompts still belong in Tasks.
function pendingEntries(directory, entries, references, sources) {
    const folder = path.join(directory, 'receipts');
    if (!fs.existsSync(folder)) return entries;
    const tracked = entries.slice();
    for (const name of fs.readdirSync(folder)) {
        if (!/^[\da-f-]{36}\.pending$/i.test(name)) continue;
        const id = name.slice(0, -8);
        if (references.has(id)) continue;
        try {
            const ref = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
            if (!ref.waiting || !Number.isFinite(ref.at) || Date.now() - ref.at >= 86400000) {
                fs.rmSync(path.join(folder, name), { force: true });
                continue;
            }
            references.set(id, ref);
            const client = receiptClient(ref);
            if (!sourceEnabled(sources, client)) continue;
            tracked.push({ id, at: ref.at, event: ref.kind, pending: true, unread: false, ...(client && { client }) });
        } catch { /* Resolved between listing and reading. */ }
    }
    return tracked.sort((a, b) => b.at - a.at);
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

function markRead(directory, id) {
    if (reference(directory, id)) fs.writeFileSync(path.join(directory, 'receipts', id + '.read'), '');
}

module.exports = { readSettings, updateSettings, setPresentation, history, pendingEntries, reference, markRead, checkWave, validateWave,
    signals, coreSignals, extraSignals, themes, builtins, validPolicy, eventVolume };
