'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash, createHmac } = require('node:crypto');

function owned(stat) {
    return !process.getuid || stat.uid === process.getuid();
}

function privateDirectory(name) {
    fs.mkdirSync(name, { mode: 0o700, recursive: true });
    const stat = fs.lstatSync(name);
    if (!stat.isDirectory() || !owned(stat) || (process.getuid && (stat.mode & 0o077))) {
        throw new Error('Unsafe storage directory');
    }
    return name;
}

function readFile(name, limit = 1024 * 1024) {
    let stat;
    try { stat = fs.lstatSync(name); } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    }
    if (!stat.isFile() || !owned(stat) || stat.size > limit) throw new Error('Unsupported file');
    return fs.readFileSync(name, { encoding: 'utf8', flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
}

function save(name, data, exclusive = false) {
    const temp = name + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    try {
        if (exclusive) fs.linkSync(temp, name);
        else fs.renameSync(temp, name);
    } finally {
        fs.rmSync(temp, { force: true });
    }
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function digest(value) {
    return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

// An SSH alias or a second window pointing to this Codex home must resolve to
// the same identity. The key for POSIX root labels stays on this host.
function source(home, folders) {
    const directory = privateDirectory(path.join(home, 'codex-chime-remote'));
    const file = path.join(directory, 'source.json');
    if (!fs.existsSync(file)) {
        try {
            save(file, JSON.stringify({ id: randomUUID(), salt: randomUUID() }), true);
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
        }
    }
    const { id, salt } = JSON.parse(readFile(file, 512));
    if (!uuid.test(id) || !uuid.test(salt)) throw new Error('Invalid remote identity');
    const entries = folders.map(folder => {
        if (!path.posix.isAbsolute(folder)) throw new Error('Invalid workspace root');
        const root = path.posix.resolve(folder);
        const key = createHmac('sha256', salt).update(root).digest('hex').slice(0, 32);
        return { root, key };
    });
    const roots = entries.map(entry => entry.key);
    entries.sort((a, b) => b.root.length - a.root.length);
    function project(cwd) {
        if (!cwd || !path.posix.isAbsolute(cwd)) return;
        const current = path.posix.resolve(cwd);
        return entries.find(({ root }) => root === '/' || current === root || current.startsWith(root + '/'))?.key;
    }
    return { id, roots, directory, project };
}

module.exports = { source, uuid, digest, readFile, save, privateDirectory };
