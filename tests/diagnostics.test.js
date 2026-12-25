const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { inspectAudio, diagnosticReport, setupMuted } = require('../diagnostics');
const { readSettings } = require('../settings');

function sandbox(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-check-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test('setup notices respect global switches and quiet hours across midnight', t => {
    const settings = readSettings(sandbox(t));
    const now = new Date(2026, 1, 1, 22, 0).getTime();
    t.mock.timers.enable({ apis: ['Date'], now });
    const quiet = options => setupMuted({ ...settings, ...options });
    assert.equal(quiet({}), false);
    for (const option of [{ enabled: false }, { mode: 'silent' }, { muteUntil: now + 1 }]) {
        assert.equal(quiet(option), true);
    }
    assert.equal(quiet({ muteUntil: now }), false);
    assert.equal(quiet({ enabled: false, muteUntil: now }), true);
    assert.equal(quiet({ quietStart: '21:00', quietEnd: '23:00' }), true);
    assert.equal(quiet({ quietStart: '22:00', quietEnd: '22:00' }), false);
    assert.equal(quiet({ quietStart: '21:00', quietEnd: '' }), false);
    const overnight = { quietStart: '22:00', quietEnd: '08:00' };
    assert.equal(quiet(overnight), true);
    t.mock.timers.setTime(new Date(2026, 1, 2, 7, 59).getTime());
    assert.equal(quiet(overnight), true);
    t.mock.timers.setTime(new Date(2026, 1, 2, 8, 0).getTime());
    assert.equal(quiet(overnight), false);
});

test('setup diagnosis reports only known local and remote fault codes', () => {
    const report = diagnosticReport({
        connection: { bundledMissing: true },
        monitor: { partial: true, inboxError: 'batch' },
        remote: { host: 'private', status: 'offline', reason: 'private', partial: true, lastOversizeAt: 1 }
    });
    assert.equal(report.connection.issue, true);
    assert.equal(report.connection.bundledMissing, true);
    assert.equal(report.connection.inboxError, 'batch');
    assert.deepEqual(report.remote, { status: 'offline', partial: true, reason: null, oversizedHook: true });
    assert.doesNotMatch(JSON.stringify(report), /private/);
});

test('local checks count unique missing sounds and waiting jobs and read final delivery receipts', async t => {
    const dir = sandbox(t);
    const settings = readSettings(dir);
    settings.events.complete.sound = path.join(dir, 'missing.wav');
    settings.projects.push({ events: settings.events });
    fs.mkdirSync(path.join(dir, 'queue'));
    for (const file of ['playback.lock', 'first.wait', 'second.wait', 'third.wait.merged']) {
        fs.writeFileSync(path.join(dir, 'queue', file), '');
    }
    const id = randomUUID();
    fs.mkdirSync(path.join(dir, 'receipts'));
    fs.writeFileSync(path.join(dir, 'receipts', id + '.json'), '{"voice":"error","sound":"ok"}');
    const latest = { at: 300, event: 'question', project: 'Private project' };
    fs.writeFileSync(path.join(dir, 'history.jsonl'), [
        JSON.stringify({ ...latest, client: 'vscode', reason: 'played' }),
        JSON.stringify({ client: 'vscode', at: 100, event: 'complete', reason: 'audioError' }),
        JSON.stringify({ client: 'vscode', at: 200, event: 'approval', reason: 'played', id }),
        'incomplete line'
    ].join('\n'));
    const result = await inspectAudio(settings, dir, path.join(dir, 'missing.exe'));
    assert.deepEqual(result, {
        powershell: false, output: false, voice: false, voices: [], missing: 1, queue: 2,
        lastError: { at: 200, reason: 'partial' }, lastEvent: latest
    });
});

test('setup diagnostics use the same source filters as history for events and errors', async t => {
    const dir = sandbox(t);
    const settings = readSettings(dir);
    const file = path.join(dir, 'history.jsonl');
    fs.writeFileSync(file, [
        { at: 20, event: 'complete', project: 'hidden', client: 'desktop', reason: 'error' },
        { at: 10, event: 'approval', project: 'shown', client: 'vscode', reason: 'played' }
    ].map(item => JSON.stringify(item)).join('\n'));
    const inspect = () => inspectAudio(settings, dir, path.join(dir, 'missing.exe'));
    const result = await inspect();
    assert.equal(result.lastEvent.project, 'shown');
    assert.equal(result.lastError, null);
    settings.remoteMonitor = false;
    assert.deepEqual(await inspect(), result);
    fs.appendFileSync(file, '\n' + JSON.stringify({ at: 30, event: 'complete', project: 'ssh', client: 'remote',
        vscodeOnly: true, turnVerified: true, trigger: 'remote', reason: 'played' }));
    assert.equal((await inspect()).lastEvent.project, 'ssh');
});

test('Windows audio inspection works without playing sounds or assuming an installed language', {
    skip: process.platform !== 'win32'
}, async t => {
    const dir = sandbox(t);
    const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const result = await inspectAudio(readSettings(dir), dir, executable);
    assert.equal(result.powershell, true);
    assert.equal(typeof result.output, 'boolean');
    assert.equal(result.voice, result.voices.some(voice => voice.language === 'zh'));
    for (const voice of result.voices) {
        assert.equal(typeof voice.name, 'string');
        assert.equal(typeof voice.gender, 'string');
        assert.equal(typeof voice.language, 'string');
    }
    assert.equal(result.lastError, null);
    assert.equal(result.lastEvent, null);
    assert.equal(result.queue, 0);
});

test('reports retain known status codes and counts only, even with untrusted values in known fields', () => {
    const privateValue = 'C:\\Sensitive\\Project 123';
    const session = randomUUID();
    const report = diagnosticReport({
        version: '0.8.0',
        connection: { issue: privateValue, script: privateValue, managed: true },
        trust: { approval: 'trusted', question: session },
        workspace: { name: privateValue, roots: [privateValue], activeSession: session, windowId: session },
        diagnostics: {
            voices: [{ name: privateValue }], queue: 1, missing: session,
            lastError: { at: 456789, reason: privateValue },
            lastEvent: { at: 123456, event: 'approval', project: privateValue, id: session }
        },
        settings: { language: privateValue, mode: session, projects: [{ displayName: privateValue }] }
    });
    const json = JSON.stringify(report);
    assert.doesNotMatch(json, /Sensitive|Project 123|456789|123456/);
    assert.ok(!json.includes(session));
    assert.equal(report.connection.issue, true);
    assert.equal(report.trust.approval, 'trusted');
    assert.equal(report.diagnostics.lastEvent, 'approval');
    assert.equal(report.diagnostics.lastError, null);
    assert.equal(report.diagnostics.queue, 1);
    assert.equal(report.diagnostics.voices, 1);
    assert.equal(report.workspace.roots, 1);
    assert.equal(diagnosticReport({ version: privateValue }).version, 'unknown');
});
