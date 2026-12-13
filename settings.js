const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const signals = { complete: 'TurnComplete', approval: 'PermissionRequest', question: 'Question' };

function normalizeEvents(events) {
    const result = {};
    for (const name of Object.keys(signals)) {
        const item = events?.[name];
        const sound = item?.sound;
        result[name] = {
            enabled: item?.enabled !== false,
            volume: Number.isInteger(item?.volume) ? Math.min(100, Math.max(0, item.volume)) : 100,
            sound: ['complete', 'approval'].includes(sound) || isLocalWave(sound)
                ? sound : (name === 'complete' ? 'complete' : 'approval')
        };
    }
    return result;
}

function isLocalWave(file) {
    return typeof file === 'string' && /^[a-z]:\\/i.test(file) && /\.wav$/i.test(file);
}

function readSettings(directory) {
    const file = path.join(directory, 'settings.json');
    let source = {};
    if (fs.existsSync(file)) {
        source = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    }
    const projects = (source.projects || []).map(project => ({
        path: project.path,
        events: normalizeEvents(project.events)
    }));
    return {
        enabled: source.enabled !== false,
        muteUntil: Number.isSafeInteger(source.muteUntil) ? source.muteUntil : 0,
        events: normalizeEvents(source.events),
        projects
    };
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
        const next = readSettings(directory);
        edit(next);
        fs.writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { flag: 'wx' });
        fs.renameSync(temporary, destination);
        return next;
    } finally {
        fs.rmSync(temporary, { force: true });
        fs.rmdirSync(lock);
    }
}

function history(directory) {
    const file = path.join(directory, 'history.jsonl');
    if (!fs.existsSync(file)) return [];
    const entries = [];
    for (const line of fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-100)) {
        try {
            const { at, event, project, reason } = JSON.parse(line);
            if (Object.hasOwn(signals, event) && Number.isFinite(at)) {
                entries.push({ at, event, project, reason });
            }
        } catch { /* A concurrent write can leave a partial last line. */ }
    }
    return entries.sort((a, b) => b.at - a.at);
}

function checkWave(file) {
    const invalid = new Error('请选择 3 秒以内、16 位 PCM 编码、单声道或双声道的 WAV 文件（最大 4 MB）。');
    if (!isLocalWave(file) || fs.statSync(file).size > 4 * 1024 * 1024) throw invalid;
    const wav = fs.readFileSync(file);
    if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw invalid;
    let bytesPerSecond = 0;
    for (let start = 12; start + 8 <= wav.length;) {
        const tag = wav.toString('ascii', start, start + 4);
        const length = wav.readUInt32LE(start + 4);
        const data = start + 8;
        if (data + length > wav.length) throw invalid;
        if (tag === 'fmt ') {
            if (length < 16 || wav.readUInt16LE(data) !== 1 || wav.readUInt16LE(data + 14) !== 16) throw invalid;
            const channels = wav.readUInt16LE(data + 2);
            if (![1, 2].includes(channels)) throw invalid;
            bytesPerSecond = channels * 2 * wav.readUInt32LE(data + 4);
        }
        if (tag === 'data' && length > 0 && length <= bytesPerSecond * 3) return;
        start = data + length + length % 2;
    }
    throw invalid;
}

module.exports = { readSettings, updateSettings, history, checkWave, signals };
