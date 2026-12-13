const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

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

function queryHooks(executable, home, cwd, identify) {
    if (!executable) return Promise.resolve({ reason: 'codexMissing' });
    return new Promise(resolve => {
        const child = spawn(executable, ['app-server'], {
            cwd, env: { ...process.env, CODEX_HOME: home }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
        });
        const stream = readline.createInterface({ input: child.stdout });
        let finished = false;
        const timeout = setTimeout(() => finish({ reason: 'hookTimeout' }), 9000);
        function finish(result = { reason: 'hookQueryFailed' }) {
            if (finished) return;
            finished = true;
            clearTimeout(timeout);
            stream.close();
            child.stdin.end();
            if (child.exitCode === null && !child.killed) child.kill();
            resolve(result);
        }
        child.once('error', () => finish());
        child.stdin.on('error', () => finish());
        child.once('exit', () => finish());
        function send(method, params, id) {
            child.stdin.write(JSON.stringify({ method, params, id }) + '\n');
        }
        stream.on('line', line => {
            let msg;
            try { msg = JSON.parse(line); } catch { return; }
            if (finished || !msg || (msg.id !== 1 && msg.id !== 2)) return;
            if (msg.error) return finish();
            if (msg.id === 1) {
                send('initialized', {});
                return send('hooks/list', { cwds: [cwd] }, 2);
            }
            try { finish(hookTrust(msg.result.data, identify)); }
            catch { finish(); }
        });
        send('initialize', {
            clientInfo: { name: 'codex_chime', version: require('./package.json').version },
            capabilities: { experimentalApi: true }
        }, 1);
    });
}

module.exports = { bundledCodex, localCodex, queryHooks, hookTrust, trustStates };
