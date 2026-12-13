const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { builtins, signals, checkWave, validateWave } = require('./settings');

function packSounds(events) {
    const rules = {};
    const audio = {};
    for (const name of Object.keys(signals)) {
        const { enabled, volume, sound } = events[name];
        let id = sound;
        if (!builtins.includes(sound)) {
            const bytes = checkWave(sound);
            id = createHash('sha256').update(bytes).digest('hex');
            audio[id] = bytes.toString('base64');
        }
        rules[name] = { enabled, volume, sound: id, ring: events[name].ring !== false };
    }
    return JSON.stringify({ format: 'codex-chime/1', events: rules, audio }, null, 2);
}

function unpackSounds(file, directory) {
    const invalid = new Error('无效的 Codex Chime 音效包。');
    if (fs.statSync(file).size > 17 * 1024 * 1024) throw invalid;
    const pack = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (pack?.format !== 'codex-chime/1') throw invalid;
    const imported = {};
    const files = new Map();
    for (const name of Object.keys(signals)) {
        const { enabled, volume, sound } = pack.events?.[name] || {};
        if (typeof enabled !== 'boolean' || !Number.isInteger(volume) || volume < 0 || volume > 100
            || typeof sound !== 'string') throw invalid;
        imported[name] = { enabled, volume, sound, ring: pack.events[name].ring !== false };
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
