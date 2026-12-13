const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { builtins, signals, coreSignals, checkWave, validateWave, eventVolume } = require('./settings');

function packSounds(events) {
    const rules = {};
    const audio = {};
    for (const name of Object.keys(signals)) {
        if (!events[name] && !Object.hasOwn(coreSignals, name)) continue;
        const { enabled, volume, ring, sound, voice, desktop } = events[name];
        let id = sound;
        if (!builtins.includes(sound)) {
            const bytes = checkWave(sound);
            id = createHash('sha256').update(bytes).digest('hex');
            audio[id] = bytes.toString('base64');
        }
        rules[name] = { enabled, volume: eventVolume(volume, ring), sound: id, voice, desktop };
    }
    return JSON.stringify({ format: 'codex-chime/1', events: rules, audio }, null, 2);
}

function unpackSounds(file, directory) {
    const invalid = new Error('无效的 Codex Chime 音效包。');
    // Each event may hold a distinct 4 MiB WAV, encoded as base64.
    if (fs.statSync(file).size > 65 * 1024 * 1024) throw invalid;
    const pack = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (pack?.format !== 'codex-chime/1') throw invalid;
    const imported = {};
    const files = new Map();
    for (const name of Object.keys(signals)) {
        if (!Object.hasOwn(coreSignals, name) && !Object.hasOwn(pack.events || {}, name)) continue;
        const { enabled, volume, ring, sound } = pack.events?.[name] || {};
        if (typeof enabled !== 'boolean' || !Number.isInteger(volume) || volume < 0 || volume > 100
            || typeof sound !== 'string') throw invalid;
        imported[name] = { enabled, volume: eventVolume(volume, ring), sound };
        for (const channel of ['voice', 'desktop']) {
            const value = pack.events[name][channel];
            if (typeof value === 'boolean') imported[name][channel] = value;
        }
        if (builtins.includes(sound)) continue;
        if (!/^[0-9a-f]{64}$/.test(sound) || typeof pack.audio?.[sound] !== 'string') throw invalid;
        const bytes = Buffer.from(pack.audio[sound], 'base64');
        if (createHash('sha256').update(bytes).digest('hex') !== sound) throw invalid;
        validateWave(bytes);
        const destination = path.join(directory, 'sounds', sound + '.wav');
        imported[name].sound = destination;
        files.set(destination, bytes);
    }
    for (const [destination, bytes] of files) {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        try {
            fs.writeFileSync(destination, bytes, { flag: 'wx' });
        } catch (error) {
            if (error.code !== 'EEXIST' || !fs.readFileSync(destination).equals(bytes)) throw error;
        }
    }
    return imported;
}

module.exports = { packSounds, unpackSounds };
