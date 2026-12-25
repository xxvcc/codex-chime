const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { inspect, install, uninstall } = require('../integration');
const { packSounds, unpackSounds } = require('../soundpack');
const { readSettings, updateSettings, setEventRing, checkWave, builtins, history, validPolicy,
    recordReader, retireLegacyData } = require('../settings');

function temp(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test('install, repair and remove only owned entries', t => {
    const home = temp(t);
    const config = path.join(home, 'config.toml');
    const original = 'notify = ["codex-computer-use.exe", "turn-ended"]\r\n[features]\r\nhooks = true\r\n';
    fs.writeFileSync(config, original);
    const status = install(home);
    assert.ok(status.complete && status.approval && status.question && status.managed);
    const installed = fs.readFileSync(config, 'utf8');
    assert.match(installed, /--previous-notify/);
    const runtime = path.dirname(status.script);
    fs.unlinkSync(path.join(runtime, 'sounds', 'glass.wav'));
    assert.equal(install(home).issue, '');
    for (const name of ['chime-events.ps1', 'chime-windows.ps1', 'sounds/glass.wav']) {
        assert.ok(fs.existsSync(path.join(runtime, name)));
    }
    assert.equal(fs.readFileSync(config, 'utf8'), installed);
    fs.appendFileSync(config, '# new comment\r\n');
    uninstall(home);
    assert.equal(fs.readFileSync(config, 'utf8'), original + '# new comment\r\n');
});

test('optional hook removal retains existing empty TOML tables with their original spelling', t => {
    for (const header of ['[hooks]', '  [hooks] # keep', '["hooks"]', '\ufeff[hooks]']) {
        const home = temp(t);
        const file = path.join(home, 'config.toml');
        fs.writeFileSync(file, header + '\r\n');
        assert.equal(install(home, undefined, { approvalOnly: true }).approval, true);
        assert.equal(uninstall(home).optional, true);
        assert.equal(fs.readFileSync(file, 'utf8'), header + '\r\n');
    }
});

test('integration round trips comments, trailing commas and the original final newline', t => {
    for (const original of [
        'notify = [\n "codex-computer-use.exe", # keep\n "turn-ended",\n] # end\n',
        'notify = [\r\n "codex-computer-use.exe",\r\n "turn-ended", # note\r\n]\r\n',
        'notify = ["codex-computer-use.exe", "turn-ended"]',
        'approval_policy = "on-request"'
    ]) {
        const home = temp(t);
        const file = path.join(home, 'config.toml');
        fs.writeFileSync(file, original);
        assert.equal(install(home).complete, true);
        assert.equal(uninstall(home).optional, true);
        assert.equal(fs.readFileSync(file, 'utf8'), original);
    }
});

test('respect an unrelated notifier', t => {
    const home = temp(t);
    const original = 'notify = ["custom.exe"]\n';
    const file = path.join(home, 'config.toml');
    fs.writeFileSync(file, original);
    assert.throws(() => install(home));
    assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('zero setup leaves TOML alone and the optional approval hook preserves another notifier', t => {
    const home = temp(t);
    const file = path.join(home, 'config.toml');
    assert.equal(inspect(home).issue, '');
    assert.equal(fs.existsSync(file), false);
    assert.equal(readSettings(home).monitor, true);
    const original = 'notify = ["custom.exe"]\napproval_policy = "on-request"\n';
    fs.writeFileSync(file, original);
    assert.equal(inspect(home).optional, true);
    const connect = () => install(home, undefined, { approvalOnly: true });
    const result = connect();
    assert.equal(result.approvalOnly, true);
    assert.equal(result.issue, '');
    const installed = fs.readFileSync(file, 'utf8');
    assert.ok(installed.startsWith(original));
    assert.doesNotMatch(installed, /PreToolUse|TurnComplete/);
    fs.unlinkSync(path.join(path.dirname(result.script), 'chime-events.ps1'));
    assert.equal(connect().issue, '');
    assert.equal(fs.readFileSync(file, 'utf8'), installed);
    assert.equal(uninstall(home).optional, true);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('remote monitoring preserves an older opt-out and removes the old switches on save', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    assert.equal(readSettings(dir).remoteMonitor, true);
    assert.ok(!Object.hasOwn(readSettings(dir), 'sources'));
    const sources = { vscode: false, desktop: true, cli: true, remote: false };
    fs.writeFileSync(file, JSON.stringify({ enabled: true, desktop: true, sources }));
    const initial = readSettings(dir);
    assert.equal(initial.remoteMonitor, false);
    assert.equal(initial.enabled, true);
    assert.ok(!Object.hasOwn(initial, 'sources'));
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).sources, sources);
    await Promise.all([
        updateSettings(dir, next => { next.monitor = false; }),
        updateSettings(dir, next => { next.language = 'en'; })
    ]);
    const saved = JSON.parse(fs.readFileSync(file));
    assert.equal(saved.desktop, true);
    assert.equal(saved.monitor, false);
    assert.equal(saved.remoteMonitor, false);
    assert.equal(saved.language, 'en');
    assert.ok(!Object.hasOwn(saved, 'sources'));
    await updateSettings(dir, next => { next.monitor = true; });
    assert.equal(readSettings(dir).remoteMonitor, false);
    await updateSettings(dir, next => { next.remoteMonitor = true; });
    assert.equal(readSettings(dir).remoteMonitor, true);
});

test('only validated remote monitor preferences override a legacy SSH choice', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    for (const [current, old, expected] of [
        [false, true, false], [true, false, true], [null, false, false], ['true', false, false],
        [undefined, 'false', true], [undefined, undefined, true], [undefined, false, false]
    ]) {
        fs.writeFileSync(file, JSON.stringify({ remoteMonitor: current, sources: { remote: old, vscode: false, future: 10 } }));
        const settings = readSettings(dir);
        assert.equal(settings.remoteMonitor, expected);
        assert.equal(settings.monitor, true);
        assert.equal(settings.enabled, true);
        assert.ok(!Object.hasOwn(settings, 'sources'));
    }
    await updateSettings(dir, next => { next.voice = true; });
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).sources, { future: 10 });
});

test('older settings gain quiet defaults and survive edits from different windows', async t => {
    const home = temp(t);
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({
        enabled: false, events: { question: { volume: 38 }, approval: { ring: false, volume: 71 } },
        projects: [{ path: home, events: { question: { ring: false, volume: 52, voice: true } } }]
    }));
    await Promise.all([
        updateSettings(home, settings => { settings.language = 'en'; }),
        updateSettings(home, settings => { settings.repeatSeconds = 60; })
    ]);
    const settings = readSettings(home);
    assert.equal(settings.events.question.volume, 38);
    assert.equal(settings.events.approval.volume, 0);
    assert.equal(settings.events.approval.lastVolume, 71);
    assert.deepEqual(settings.projects[0].events.question,
        { enabled: true, volume: 0, lastVolume: 52, sound: 'approval', voice: true });
    await updateSettings(home, next => { next.projects[0].events.question.volume = 25; });
    assert.equal(readSettings(home).projects[0].events.question.volume, 25);
    const stored = JSON.parse(fs.readFileSync(path.join(home, 'settings.json')));
    assert.equal(stored.events.approval.ring, undefined);
    assert.equal(stored.projects[0].events.question.lastVolume, undefined);
    assert.equal(settings.enabled, false);
    assert.equal(settings.repeatSeconds, 60);
    assert.equal(settings.language, 'en');
    assert.equal(settings.desktop || settings.voice || settings.focusQuiet, false);
});

test('ring toggles restore each level without changing event eligibility or channel overrides', () => {
    for (const volume of [1, 43, 100]) {
        for (const channels of [{}, { voice: true, desktop: false }, { voice: false, desktop: true }]) {
            const original = { enabled: false, sound: 'glass', volume, ...channels };
            const rule = { ...original };
            setEventRing(rule, null);
            assert.deepEqual(rule, original);
            setEventRing(rule, false);
            setEventRing(rule, false);
            assert.deepEqual(rule, { ...original, volume: 0, lastVolume: volume });
            setEventRing(rule, true);
            setEventRing(rule, true);
            assert.deepEqual(rule, original);
        }
    }
});

test('global and project ring levels survive edits and pack imports without reviving stale values', async t => {
    const home = temp(t);
    const file = path.join(home, 'settings.json');
    const pack = path.join(home, 'pack.json');
    const rule = { enabled: false, sound: 'glass', volume: 32, desktop: false };
    fs.writeFileSync(file, JSON.stringify({
        voice: true, desktop: true, events: { complete: { ...rule, future: 'global' } },
        projects: [{ path: home, events: { complete: { ...rule, volume: 67, future: 'project' } } }]
    }));
    await updateSettings(home, next => {
        setEventRing(next.events.complete, false);
        setEventRing(next.projects[0].events.complete, false);
    });
    const muted = readSettings(home);
    assert.deepEqual(muted.events.complete, { ...rule, volume: 0, lastVolume: 32 });
    assert.deepEqual(muted.projects[0].events.complete, { ...rule, volume: 0, lastVolume: 67 });
    fs.writeFileSync(pack, packSounds(muted.projects[0].events));
    const { events: imported } = unpackSounds(pack, home);
    assert.deepEqual(imported, muted.projects[0].events);
    await updateSettings(home, next => {
        Object.assign(next.events, imported);
        setEventRing(next.events.complete, true);
    });
    const saved = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(saved.events.complete, { ...rule, volume: 67, future: 'global' });
    assert.deepEqual(saved.projects[0].events.complete, { ...rule, volume: 0, lastVolume: 67, future: 'project' });
    assert.equal(saved.voice && saved.desktop, true);
});

test('zero without a valid remembered volume stays muted and reopens at 100', t => {
    const home = temp(t);
    const file = path.join(home, 'settings.json');
    const pack = path.join(home, 'pack.json');
    const template = JSON.parse(packSounds(readSettings(home).events));
    for (const lastVolume of [undefined, null, 0, 101, -2, 1.5, '34', true, {}]) {
        template.events.complete = { enabled: true, volume: 0, lastVolume, sound: 'complete' };
        fs.writeFileSync(file, JSON.stringify({ events: template.events }));
        fs.writeFileSync(pack, JSON.stringify(template));
        for (const rule of [readSettings(home).events.complete, unpackSounds(pack, home).events.complete]) {
            assert.deepEqual(rule, { enabled: true, volume: 0, sound: 'complete' });
            setEventRing(rule, true);
            assert.deepEqual(rule, { enabled: true, volume: 100, sound: 'complete' });
        }
    }
});

test('card appearance defaults to dark and survives reloads', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    assert.equal(readSettings(dir).cardTheme, 'dark');
    for (const cardTheme of [undefined, null, 'auto', 'LIGHT', true, ['light']]) {
        fs.writeFileSync(file, JSON.stringify({ cardTheme, cardWidth: 388, cardSeconds: 9 }));
        assert.equal(validPolicy('cardTheme', cardTheme), false);
        assert.equal(readSettings(dir).cardTheme, 'dark');
    }
    for (const theme of ['light', 'system', 'dark']) {
        assert.equal(validPolicy('cardTheme', theme), true);
        await updateSettings(dir, next => { next.cardTheme = theme; });
        const settings = readSettings(dir);
        assert.equal(settings.cardTheme, theme);
        assert.equal(settings.cardWidth, 388);
        assert.equal(settings.cardSeconds, 9);
    }
});

test('obsolete presentation settings are ignored on read and removed on the next save', async t => {
    const home = temp(t);
    const file = path.join(home, 'settings.json');
    assert.equal(validPolicy('presentation', true), false);
    assert.equal(validPolicy('presentationUntil', Date.now()), false);
    const future = { enabled: false };
    for (const presentationUntil of [undefined, Date.now() + 60000, 0, 'invalid']) {
        const original = JSON.stringify({ presentation: true, presentationUntil, future });
        fs.writeFileSync(file, original);
        const settings = readSettings(home);
        assert.equal(fs.readFileSync(file, 'utf8'), original);
        assert.equal(settings.enabled, true);
        assert.equal(settings.muteUntil, 0);
        const updated = await updateSettings(home, next => { next.language = 'en'; });
        const saved = JSON.parse(fs.readFileSync(file));
        for (const value of [settings, updated, saved]) {
            assert.ok(!Object.hasOwn(value, 'presentation'));
            assert.ok(!Object.hasOwn(value, 'presentationUntil'));
        }
        assert.deepEqual(saved.future, future);
    }
});

test('pauses and the master switch remain independent across saves and reloads', async t => {
    const home = temp(t);
    const now = Date.now();
    const project = { path: home, muteUntil: now + 1800000 };
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ mode: 'office', projects: [project] }));
    await Promise.all([
        updateSettings(home, next => { next.muteUntil = now + 900000; }),
        updateSettings(home, next => { next.enabled = false; })
    ]);
    const paused = readSettings(home);
    assert.equal(paused.enabled, false);
    assert.equal(paused.muteUntil, now + 900000);
    await updateSettings(home, next => { next.muteUntil = 0; });
    const resumed = readSettings(home);
    assert.equal(resumed.enabled, false);
    assert.equal(resumed.muteUntil, 0);
    assert.equal(resumed.mode, 'office');
    assert.equal(resumed.projects[0].muteUntil, project.muteUntil);
});

test('themes are portable and custom files are validated before importing', t => {
    const home = temp(t);
    const file = path.join(home, 'theme.json');
    const { events } = readSettings(home);
    for (const name of builtins) {
        const relative = ['complete', 'approval'].includes(name) ? 'codex-sound-' + name + '.wav' : 'sounds/' + name + '.wav';
        checkWave(path.resolve(__dirname, '..', relative));
    }
    events.complete.sound = path.resolve(__dirname, '../sounds/wood.wav');
    events.approval.ring = false;
    const pack = packSounds(events);
    assert.ok(!pack.includes('wood.wav'));
    assert.ok(!pack.includes('"ring"'));
    fs.writeFileSync(file, pack);
    const { events: imported } = unpackSounds(file, home);
    assert.equal(imported.approval.volume, 0);
    assert.equal(imported.approval.lastVolume, 100);
    assert.deepEqual(fs.readFileSync(imported.complete.sound), fs.readFileSync(events.complete.sound));
    const modified = JSON.parse(pack);
    modified.events.complete.sound = '../untrusted.wav';
    fs.writeFileSync(file, JSON.stringify(modified));
    assert.throws(() => unpackSounds(file, home));
});

test('upgrading preserves failure sound preferences and accepts three-event packs', async t => {
    const home = temp(t);
    const defaults = readSettings(home);
    assert.equal(Object.keys(defaults.events).length, 12);
    assert.equal(defaults.events.failed.sound, 'failed');
    assert.equal(defaults.events.failed.enabled, true);
    assert.equal(defaults.events.allDone.enabled, false);
    assert.equal(validPolicy('idleMinutes', 15), true);
    const original = { failureSound: false, repeatSeconds: 60, voice: true,
        events: { complete: { volume: 27 }, question: { sound: 'glass-pair' } } };
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify(original));
    const migrated = await updateSettings(home, settings => {
        settings.events.stalled.desktop = true;
        settings.events.stalled.voice = false;
    });
    assert.deepEqual(migrated.events.failed, { enabled: true, volume: 0, lastVolume: 27, sound: 'wood', voice: false });
    assert.equal(migrated.events.timeout.enabled, true);
    assert.equal(migrated.events.timeout.sound, 'glass-pair');
    assert.deepEqual(readSettings(home), migrated);
    const file = path.join(home, 'pack.json');
    fs.writeFileSync(file, packSounds(migrated.events));
    assert.deepEqual(unpackSounds(file, home).events, migrated.events);
    const { complete, approval, question } = defaults.events;
    const legacy = JSON.parse(packSounds({ complete, approval, question }));
    legacy.events.question.ring = false;
    legacy.events.question.volume = 71;
    fs.writeFileSync(file, JSON.stringify(legacy));
    assert.deepEqual(unpackSounds(file, home).events, { complete, approval, question: { ...question, volume: 0, lastVolume: 71 } });
    original.failureSound = true;
    original.events.complete.ring = false;
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify(original));
    const upgraded = readSettings(home);
    assert.equal(upgraded.events.complete.volume, 0);
    assert.equal(upgraded.events.complete.lastVolume, 27);
    assert.deepEqual(upgraded.events.failed, { enabled: true, volume: 27, sound: 'wood', voice: false });
});

test('saving unrelated preferences preserves per-prompt repeats for legacy global and project rules', async t => {
    const home = temp(t);
    const events = { approval: { volume: 83, sound: 'wood-pair' }, question: { volume: 25, ring: false } };
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({
        repeatSeconds: 60, events, projects: [{ path: home, events }]
    }));
    await updateSettings(home, settings => { settings.language = 'en'; });
    const migrated = readSettings(home);
    for (const profile of [migrated, migrated.projects[0]]) {
        assert.equal(profile.inheritTimeout, true);
        assert.equal(profile.events.approval.volume, 83);
        assert.equal(profile.events.question.volume, 0);
        assert.equal(profile.events.question.lastVolume, 25);
        assert.deepEqual(profile.events.timeout, profile.events.question);
    }
    await updateSettings(home, settings => {
        delete settings.inheritTimeout;
        settings.events.timeout.volume = 35;
    });
    assert.equal(readSettings(home).inheritTimeout, undefined);
    assert.equal(readSettings(home).projects[0].inheritTimeout, true);
});

test('legacy markers have no effect on pending requests and only resolution closes them', t => {
    const dir = temp(t);
    const id = require('node:crypto').randomUUID();
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const item = { id, client: 'vscode', turnVerified: true, vscodeOnly: true, at: Date.now(), reason: 'played', event: 'question' };
    fs.writeFileSync(path.join(dir, 'history.jsonl'), JSON.stringify(item));
    fs.writeFileSync(path.join(folder, id + '.ref'), '{"waiting":true,"vscodeOnly":true,"turnVerified":true}');
    const [initial] = history(dir);
    assert.equal(initial.pending, true);
    assert.equal('unread' in initial, false);
    fs.writeFileSync(path.join(folder, id + '.read'), '');
    assert.deepEqual(history(dir)[0], initial);
    fs.writeFileSync(path.join(folder, id + '.done'), '');
    assert.equal(history(dir)[0].pending, false);
});

test('pre-upgrade history is readable but a pending prompt needs matching verified receipts', t => {
    const dir = temp(t);
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const id = require('node:crypto').randomUUID();
    const row = { id, event: 'question', client: 'vscode', at: Date.now(), vscodeOnly: true };
    for (const [record, receipt] of [[true, undefined], [undefined, true], ['true', true], [true, false], [true, true]]) {
        fs.writeFileSync(path.join(dir, 'history.jsonl'), JSON.stringify({ ...row, turnVerified: record }));
        fs.writeFileSync(path.join(folder, id + '.ref'), JSON.stringify({
            client: 'vscode', waiting: true, vscodeOnly: true, turnVerified: receipt
        }));
        assert.equal(history(dir)[0].pending, record === true && receipt === true);
    }
});

test('invalid times are skipped and delivery problems cannot reopen resolved requests', t => {
    const dir = temp(t);
    const id = require('node:crypto').randomUUID();
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const entry = { id, client: 'vscode', turnVerified: true, vscodeOnly: true, at: Date.now(), reason: 'played', event: 'approval' };
    fs.writeFileSync(path.join(dir, 'history.jsonl'),
        JSON.stringify({ ...entry, at: 9e15 }) + '\n' + JSON.stringify(entry));
    fs.writeFileSync(path.join(folder, id + '.ref'), '{"waiting":true,"vscodeOnly":true,"turnVerified":true}');
    const receipt = path.join(folder, id + '.json');
    fs.writeFileSync(receipt, '{"outcome":"resolved","sound":"off","desktop":"off"}');
    const entries = history(dir);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].pending, false);
    assert.equal(entries[0].reason, 'resolved');
    assert.equal('cancelledBeforeDelivery' in entries[0], false);
    fs.writeFileSync(receipt, '{"outcome":"resolved","sound":"error","desktop":"ok"}');
    const [updated] = history(dir);
    assert.equal(updated.reason, 'partial');
    assert.equal(updated.pending, false);
});

test('updating legacy preferences retires the old switch without touching alerts or unknown keys', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    for (const autoRead of [true, false]) {
        fs.writeFileSync(file, JSON.stringify({ autoRead, repeatSeconds: 60, futureOption: 7 }));
        assert.equal(validPolicy('autoRead', autoRead), false);
        assert.equal('autoRead' in readSettings(dir), false);
        await updateSettings(dir, settings => { settings.language = 'en'; });
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.equal('autoRead' in saved, false);
        assert.equal(saved.repeatSeconds, 60);
        assert.equal(saved.futureOption, 7);
    }
});

test('only usable notification references expose a conversation link', t => {
    const dir = temp(t);
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder, { recursive: true });
    const session = randomUUID();
    const routes = [
        { session, id: randomUUID() },
        { session, id: randomUUID(), remote: true, remoteSession: randomUUID(), sourceId: randomUUID(), project: 'ssh:demo' },
        { session }, { session: 'broken', id: randomUUID() },
        { session, id: randomUUID(), remote: true }, { id: randomUUID() }
    ];
    const entries = routes.map((route, i) => {
        const id = route.id || randomUUID();
        fs.writeFileSync(path.join(folder, id + '.ref'), JSON.stringify({ route, client: route.remote ? 'remote' : 'vscode', vscodeOnly: true }));
        return { event: 'complete', reason: 'played', id, at: 1000 - i, vscodeOnly: true };
    });
    fs.writeFileSync(path.join(dir, 'history.jsonl'), entries.map(item => JSON.stringify(item)).join('\n'));
    assert.deepEqual(history(dir).map(item => item.canOpen), [true, true, false, false, false, false]);
});

test('the history log keeps one record per event in descending time order, including muted alerts', t => {
    const dir = temp(t);
    const now = Date.now();
    const events = Array.from({ length: 102 }, (_, i) => ({
        id: randomUUID(), at: now - i, event: 'complete', reason: i % 2 ? 'played' : 'muted',
        client: 'vscode', trigger: 'log', channels: { sound: i % 2 ? 'ok' : 'off' }
    }));
    fs.writeFileSync(path.join(dir, 'history.jsonl'), events.map(item => JSON.stringify(item)).join('\n'));
    const records = history(dir);
    assert.deepEqual(records.map(row => row.id), events.slice(-100).map(row => row.id));
    assert.equal(records[0].reason, 'muted');
    assert.equal(records[1].channels.sound, 'ok');
    assert.equal(records[0].canOpen, false);
});

test('edits preserve future options on disk while keeping only validated preferences in the UI', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    const events = { complete: { ring: false, voice: true, future: 1 }, futureType: { enabled: true } };
    fs.writeFileSync(file, JSON.stringify({ futureFlag: 42, events, projects: [{ path: dir, events, futureProject: true }] }));
    await updateSettings(dir, prefs => {
        delete prefs.events.complete.voice;
        prefs.events.complete.volume = 23;
        prefs.projects[0].displayName = 'saved';
    });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.futureFlag, 42);
    assert.equal(saved.projects[0].futureProject, true);
    assert.equal(saved.events.complete.future, 1);
    assert.equal(saved.events.complete.voice, undefined);
    assert.equal(saved.projects[0].events.complete.future, 1);
    assert.deepEqual(saved.events.futureType, { enabled: true });
    assert.equal(readSettings(dir).events.complete.volume, 23);
    assert.equal(readSettings(dir).futureFlag, undefined);
});

test('legacy customizations stay on disk for rollback without affecting notification settings', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    const sessions = { [randomUUID()]: { pinned: true, alias: 'old', muteUntil: Date.now() + 60000, future: 1 } };
    const project = { path: dir, displayName: 'Voice', color: '#aaccee' };
    fs.writeFileSync(file, JSON.stringify({ sessions, floating: true, projects: [project] }));
    const updated = await updateSettings(dir, prefs => { prefs.cardTheme = 'light'; });
    for (const value of [updated, readSettings(dir)]) {
        assert.equal(value.sessions, undefined);
        assert.equal(value.floating, undefined);
        assert.equal(value.projects[0].color, undefined);
        assert.equal(value.projects[0].displayName, 'Voice');
        assert.equal(value.cardTheme, 'light');
    }
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(saved.sessions, sessions);
    assert.equal('floating' in saved, false);
    assert.equal(saved.projects[0].color, project.color);
});

test('startup retires only empty read markers and unused legacy settings, without touching live requests', async t => {
    const dir = temp(t);
    await retireLegacyData(dir);
    assert.deepEqual(fs.readdirSync(dir), []);
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const id = randomUUID();
    const keep = [id + '.json', id + '.ref', id + '.done', id + '.pending', 'other.read', randomUUID() + '.read'];
    for (const name of keep) fs.writeFileSync(path.join(folder, name), name === 'other.read' ? '' : 'keep');
    fs.writeFileSync(path.join(folder, id + '.read'), '');
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ floating: true, sessions: {}, sources: { remote: false, future: true },
        enabled: false, voice: true, autoRead: true, projects: [{ path: dir, color: '' }] }));
    await retireLegacyData(dir);
    const saved = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(fs.readdirSync(folder).sort(), keep.sort());
    assert.deepEqual(saved.sources, { future: true });
    assert.equal(saved.remoteMonitor, false);
    assert.equal(saved.enabled, false);
    assert.equal(saved.voice, true);
    assert.equal('sessions' in saved || 'floating' in saved || 'autoRead' in saved || 'color' in saved.projects[0], false);
    const before = fs.statSync(file).ino;
    await retireLegacyData(dir);
    assert.equal(fs.statSync(file).ino, before);
});

test('sound packs round-trip inherited timeout rules and do not add inheritance to old packs', t => {
    const home = temp(t);
    const file = path.join(home, 'pack.json');
    const { events } = readSettings(home);
    events.approval.sound = 'wood';
    events.approval.voice = true;
    events.question.sound = 'glass';
    events.question.voice = false;
    fs.writeFileSync(file, packSounds(events, true));
    assert.deepEqual(unpackSounds(file, home), { events, inheritTimeout: true });
    fs.writeFileSync(file, packSounds(events));
    assert.deepEqual(unpackSounds(file, home), { events, inheritTimeout: false });
    const pack = JSON.parse(packSounds(events, true));
    delete pack.events.timeout;
    fs.writeFileSync(file, JSON.stringify(pack));
    assert.equal(unpackSounds(file, home).inheritTimeout, false);
});

test('remote monitoring transitions invalidate previous remote deliveries only', async t => {
    const dir = temp(t);
    t.mock.method(Date, 'now', () => 1780000000000);
    assert.equal(readSettings(dir).remoteAlertsSince, 0);
    assert.equal(validPolicy('remoteAlertsSince', 1), false);
    const change = (key, val) => updateSettings(dir, p => { p[key] = val; });
    let saved = await change('remoteMonitor', false);
    const first = saved.remoteAlertsSince;
    assert.equal(first, Date.now());
    assert.equal((await change('monitor', false)).remoteAlertsSince, first);
    assert.equal((await change('remoteMonitor', true)).remoteAlertsSince, first);
    saved = await change('monitor', true);
    assert.equal(saved.remoteAlertsSince, first + 1);
    assert.equal(saved.alertsSince, 0);
    assert.equal((await change('voice', true)).remoteAlertsSince, first + 1);
});

test('two hosts retry settings in input order and a failed edit cannot block later writes', async t => {
    const dir = temp(t);
    const lock = path.join(dir, 'settings.lock');
    const file = require.resolve('../settings');
    const current = require.cache[file];
    delete require.cache[file];
    const other = require('../settings');
    require.cache[file] = current;
    const sequence = [];
    fs.mkdirSync(lock);
    const first = updateSettings(dir, p => { p.voice = true; sequence.push('first'); });
    await new Promise(setImmediate);
    fs.rmdirSync(lock);
    const second = other.updateSettings(dir, p => { p.voice = false; sequence.push('second'); });
    await Promise.all([first, second]);
    assert.deepEqual(sequence, ['first', 'second']);
    assert.equal(readSettings(dir).voice, false);
    const rejected = updateSettings(dir, () => { throw new Error('test'); });
    const next = updateSettings(dir, p => { p.voiceVolume = 38; });
    await assert.rejects(rejected, /test/);
    assert.equal((await next).voiceVolume, 38);
    assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
});

test('bad history data is counted without hiding valid entries or reporting cancelled outputs as delivered', t => {
    const dir = temp(t);
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const row = () => ({ at: Date.now(), id: randomUUID(), client: 'vscode', reason: 'played', event: 'complete' });
    const bad = row(), silent = row(), delivered = row();
    const file = path.join(dir, 'history.jsonl');
    fs.writeFileSync(file, '{bad\n' + [bad, silent, delivered].map(r => JSON.stringify(r)).join('\n'));
    fs.writeFileSync(path.join(folder, bad.id + '.json'), '{bad');
    fs.writeFileSync(path.join(folder, bad.id + '.ref'), '[]');
    fs.writeFileSync(path.join(folder, silent.id + '.json'), '{"sound":"off","voice":"off","desktop":"off"}');
    fs.writeFileSync(path.join(folder, delivered.id + '.json'), '{"desktop":"fallback","voice":"off"}');
    const read = recordReader(dir);
    const { entries, invalidRecords } = read();
    assert.equal(invalidRecords, 2);
    assert.equal(entries.find(r => r.id === bad.id).reason, 'error');
    assert.equal(entries.find(r => r.id === silent.id).reason, 'silent');
    assert.equal(entries.find(r => r.id === delivered.id).reason, 'played');
    fs.writeFileSync(file, JSON.stringify(delivered));
    assert.equal(read().invalidRecords, 0);
});

test('upgrade keeps existing focus rules and validates new controls', t => {
    const dir = temp(t);
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"focusQuiet":true,"voiceRate":30,"cardSeconds":0}');
    const settings = readSettings(dir);
    assert.equal(settings.focusWait, true);
    assert.equal(settings.voiceRate, 0);
    assert.equal(settings.cardSeconds, 7);
    assert.equal(settings.showSummary, false);
    assert.equal(validPolicy('quietStart', '23:30'), true);
    assert.equal(validPolicy('quietStart', '24:01'), false);
    assert.equal(validPolicy('voiceComplete', '{project} - {event}'), true);
    assert.equal(validPolicy('cardWidth', 521), false);
});
