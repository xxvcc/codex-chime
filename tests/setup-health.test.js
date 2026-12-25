const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspect, install } = require('../integration');
const { setupIssues } = require('../setup-health');

function check(input = {}) {
    return setupIssues({
        settings: { monitor: true, language: 'zh' },
        connection: { optional: true },
        monitor: { status: 'listening' },
        ...input
    });
}

test('waiting for a session, opting out and skipping optional hooks are normal states', () => {
    for (const status of ['starting', 'waiting', 'listening', 'unverified', 'off']) {
        assert.deepEqual(check({ monitor: { status }, remote: { status, approval: 'off' } }), []);
    }
    assert.deepEqual(check({ remote: { status: 'error', reason: 'noWorkspace' } }), []);
    assert.deepEqual(check({ remote: { status: 'unsupported' } }), []);
    assert.deepEqual(check({ settings: { monitor: true, remoteMonitor: false },
        monitor: { inboxError: true }, remote: { status: 'offline', reloadPending: true } }), []);
    assert.deepEqual(check({ settings: { monitor: false }, monitor: { status: 'format' },
        remote: { status: 'offline' } }), []);
});

test('malformed history is actionable without implying that the whole log is unavailable', () => {
    const [issue] = check({ invalidRecords: 2 });
    assert.equal(issue.target, 'environment');
    assert.equal(issue.severity, 'warning');
    assert.match(issue.detail, /2/);
    assert.equal(check({ invalidRecords: 2, recordsUnavailable: true }).length, 1);
    assert.deepEqual(check({ invalidRecords: 0 }), []);
});

test('only an active monitoring fault generates an error and its key survives a language switch', () => {
    for (const status of ['format', 'error']) {
        const [issue] = check({ monitor: { status } });
        assert.equal(issue.severity, 'error');
        assert.equal(issue.target, 'localMonitor');
    }
    for (const status of ['missing', 'offline', 'error', 'format', 'incompatible']) {
        const remote = { host: 'SSH · alpha', status };
        const [zh] = check({ remote });
        const [en] = check({ remote, settings: { monitor: true, language: 'en' } });
        assert.equal(zh.target, 'remoteMonitor');
        assert.equal(zh.severity, 'error');
        assert.equal(zh.key, en.key);
        assert.notEqual(zh.title, en.title);
        assert.match(en.detail, /alpha/);
        assert.notEqual(zh.key, check({ remote: { ...remote, host: 'SSH · beta' } })[0].key);
    }
    const fault = reason => check({ remote: { host: 'SSH · alpha', status: 'error', reason } })[0];
    assert.notEqual(fault('runtime').key, fault('permission').key);
});

test('file-level failures do not report the whole host as offline', () => {
    const degraded = { status: 'error', partial: true };
    const issues = check({ monitor: degraded, remote: degraded });
    assert.deepEqual(issues.map(issue => issue.severity), ['warning', 'warning']);
    const [inbox] = check({ monitor: { status: 'listening', inboxError: 'batch' } });
    assert.equal(inbox.severity, 'error');
    assert.equal(inbox.target, 'environment');
});

test('pending hook trust is a warning on the configured host only', () => {
    const connection = { approval: true, script: 'player' };
    for (const approval of ['untrusted', 'modified']) {
        const issues = check({ connection, trust: { approval },
            remote: { status: 'listening', approval: 'verified', approvalTrust: approval } });
        assert.deepEqual(issues.map(item => item.target), ['remoteHooks', 'localHooks']);
        assert.ok(issues.every(item => item.severity === 'warning' && !item.key));
    }
    for (const approval of ['checking', 'trusted', 'managed', 'disabled', 'hookQueryFailed']) {
        assert.deepEqual(check({ connection, trust: { approval } }), []);
    }
    assert.deepEqual(check({ trust: { approval: 'untrusted' } }), []);
    assert.equal(check({ connection: { question: true, script: 'player' },
        trust: { question: 'untrusted' } })[0].severity, 'warning');
});

test('errors precede warnings and a local and remote reload share one action', () => {
    const issues = check({
        monitor: { status: 'error' }, reloadPending: true,
        remote: { status: 'waiting', approval: 'installed', approvalTrust: 'untrusted', reloadPending: true },
        connection: { issue: 'Review local integration' }, diagnostics: { powershell: false }
    });
    assert.deepEqual(issues.map(item => item.target),
        ['localMonitor', 'environment', 'remoteHooks', 'localHooks', 'reloadNotice']);
    assert.deepEqual(issues.map(item => item.severity), ['error', 'error', 'warning', 'warning', 'warning']);
});

test('missing bundled files, outdated managed files and missing managed files are distinct', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-health-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    const installed = install(dir, undefined, { approvalOnly: true });
    assert.deepEqual(check({ connection: installed }), []);
    const incomplete = inspect(dir, path.join(dir, 'incomplete-bundle'));
    assert.equal(incomplete.approval, true);
    assert.equal(incomplete.bundledMissing, true);
    const [bundle] = check({ connection: incomplete });
    assert.equal(bundle.target, 'environment');
    assert.equal(bundle.severity, 'error');
    fs.appendFileSync(installed.script, '\n# changed');
    const [update] = check({ connection: inspect(dir), trust: { approval: 'modified' } });
    assert.equal(update.target, 'localHooks');
    assert.equal(update.severity, 'warning');
    fs.unlinkSync(installed.script);
    const [missing] = check({ connection: inspect(dir) });
    assert.equal(missing.target, 'localHooks');
    assert.equal(missing.severity, 'error');
});

test('old delivery errors and inconclusive audio probes do not trigger setup notifications', () => {
    const diagnostics = { output: false, voice: false, lastError: { at: 1, reason: 'audioError' } };
    assert.deepEqual(check({ diagnostics }), []);
    const [sound] = check({ diagnostics: { ...diagnostics, missing: 1 } });
    assert.equal(sound.target, 'environment');
    assert.equal(sound.severity, 'warning');
});
