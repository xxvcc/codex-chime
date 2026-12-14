'use strict';

// Passed to the dedicated remote Node process via -e. No user data or
// credentials are interpolated into the terminal command.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { setTimeout: delay } = require('node:timers/promises');
const [directory, expected] = process.argv.slice(1);
const here = fs.lstatSync('.');
if (!/^\/tmp\/codex-chime-[\da-f-]{36}$/.test(directory) || process.cwd() !== directory ||
    here.uid !== process.getuid() || (here.mode & 0o077)) process.exit(1);

function cleanup() {
    try {
        const current = fs.lstatSync(directory);
        if (current.dev !== here.dev || current.ino !== here.ino) return;
        process.chdir('/');
        fs.rmSync(directory, { recursive: true, force: true });
    } catch { /* Files may already have been removed on shutdown. */ }
}

function abortStartup() {
    process.exit(1);
}

async function load() {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        await delay(100);
        if (!fs.existsSync('bundle.gz')) continue;
        const stat = fs.lstatSync('bundle.gz');
        if (!stat.isFile() || stat.size > 512 * 1024) break;
        const bytes = fs.readFileSync('bundle.gz', { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
        if (createHash('sha256').update(bytes).digest('hex') !== expected) continue;
        const { files, options } = JSON.parse(gunzipSync(bytes, { maxOutputLength: 2 * 1024 * 1024 }));
        for (const [name, contents] of Object.entries(files)) {
            if (!path.resolve(name).startsWith(directory + '/')) throw new Error('Invalid entry');
            fs.mkdirSync(path.dirname(name), { recursive: true, mode: 0o700 });
            fs.writeFileSync(name, contents, { flag: 'wx', mode: 0o600 });
        }
        // The remote file service may still stat the upload after writing it.
        // Remove it together with the session, once its writer is finished.
        const worker = require(path.join(directory, 'worker.js'));
        for (const signal of signals) process.off(signal, abortStartup);
        return worker.start(directory, options);
    }
    throw new Error('Incomplete transfer');
}

const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
for (const signal of signals) process.once(signal, abortStartup);
process.on('exit', cleanup);
load().catch(async () => {
    try {
        fs.writeFileSync('failure', 'bootstrap', { flag: 'wx', mode: 0o600 });
        await delay(3000);
    } catch { /* A specific error may have already been reported. */ }
    process.exit(1);
});
