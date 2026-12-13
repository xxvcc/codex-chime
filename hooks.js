const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

// Ask the installed Codex app server for its effective trust state, including changed hooks.
function checkHooks(executable, home, script) {
    if (!executable || !fs.existsSync(executable) || !script) return Promise.resolve({});
    return new Promise(resolve => {
        const child = spawn(executable, ['app-server'], {
            cwd: home, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
        });
        const stream = readline.createInterface({ input: child.stdout });
        const timeout = setTimeout(finish, 9000);
        function finish(result = {}) {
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
            if (msg.error) return finish();
            if (msg.id === 1) {
                send('initialized', {});
                send('hooks/list', { cwds: [home] }, 2);
            }
            if (msg.id !== 2) return;
            const result = {};
            const target = path.normalize(script).toLowerCase();
            for (const entry of msg.result?.data || []) {
                for (const hook of entry.hooks || []) {
                    const command = (hook.command || '').toLowerCase().replaceAll('/', '\\');
                    if (!command.includes(target)) continue;
                    const kind = { preToolUse: 'question', permissionRequest: 'approval' }[hook.eventName];
                    if (kind) result[kind] = hook.enabled ? hook.trustStatus : 'disabled';
                }
            }
            finish(result);
        });
        send('initialize', {
            clientInfo: { name: 'codex_chime', version: require('./package.json').version },
            capabilities: { experimentalApi: true }
        }, 1);
    });
}

module.exports = { checkHooks };
