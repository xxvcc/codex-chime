const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { inspect, install, uninstall } = require('../integration');
const { packSounds, unpackSounds } = require('../soundpack');
const { readSettings, updateSettings, setPresentation, checkWave, builtins, history, markRead, validPolicy } = require('../settings');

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

test('client switches migrate separately from card delivery and survive concurrent window edits', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    const fresh = { vscode: true, remote: true, desktop: false, cli: false };
    assert.deepEqual(readSettings(dir).sources, fresh);
    await updateSettings(dir, next => { next.desktop = true; });
    assert.deepEqual(readSettings(dir).sources, fresh);

    fs.writeFileSync(file, JSON.stringify({ desktop: true, sources: { future: false } }));
    const original = { ...fresh, desktop: true, cli: true };
    assert.deepEqual(readSettings(dir).sources, original);
    await Promise.all([
        updateSettings(dir, next => { next.sources.desktop = false; }),
        updateSettings(dir, next => { next.sources.remote = false; })
    ]);
    const current = readSettings(dir);
    assert.equal(current.desktop, true);
    assert.deepEqual(current.sources, { ...fresh, remote: false, cli: true });
    assert.equal(JSON.parse(fs.readFileSync(file)).sources.future, false);

    fs.writeFileSync(file, '{}');
    assert.deepEqual(readSettings(dir).sources, original);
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
    assert.deepEqual(settings.projects[0].events.question, { enabled: true, volume: 0, sound: 'approval', voice: true });
    await updateSettings(home, next => { next.projects[0].events.question.volume = 25; });
    assert.equal(readSettings(home).projects[0].events.question.volume, 25);
    assert.equal(settings.enabled, false);
    assert.equal(settings.repeatSeconds, 60);
    assert.equal(settings.language, 'en');
    assert.equal(settings.desktop || settings.voice || settings.focusQuiet, false);
});

test('card appearance defaults to dark and survives presentation mode and reloads', async t => {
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
        await updateSettings(dir, next => setPresentation(next, true));
        assert.equal(readSettings(dir).cardTheme, theme);
        await updateSettings(dir, next => setPresentation(next, false));
        const settings = readSettings(dir);
        assert.equal(settings.cardTheme, theme);
        assert.equal(settings.cardWidth, 388);
        assert.equal(settings.cardSeconds, 9);
    }
});

test('presentation is opt-in and old or invalid deadlines keep manual sessions private', t => {
    const home = temp(t);
    const file = path.join(home, 'settings.json');
    assert.equal(readSettings(home).presentation, false);
    for (const presentationUntil of [undefined, 0, -1, '1', 1.5, true, Number.MAX_SAFE_INTEGER]) {
        fs.writeFileSync(file, JSON.stringify({ presentation: true, presentationUntil }));
        const settings = readSettings(home);
        assert.equal(settings.presentation, true);
        assert.equal(settings.presentationUntil, 0);
    }
    assert.equal(validPolicy('presentationUntil', Date.now()), false);
    for (const minutes of ['15', 1, -30, 120, null]) {
        assert.throws(() => setPresentation({}, true, minutes));
    }
});

test('timed presentation survives reload and ends independently of snooze and other rules', async t => {
    const home = temp(t);
    const file = path.join(home, 'settings.json');
    const muteUntil = Date.now() + 3600000;
    for (const minutes of [15, 30, 60]) {
        const start = Date.now();
        await updateSettings(home, next => {
            next.mode = 'office';
            next.muteUntil = muteUntil;
            setPresentation(next, true, minutes);
        });
        const active = readSettings(home);
        assert.equal(active.presentation, true);
        assert.ok(active.presentationUntil >= start + minutes * 60000);
        assert.ok(active.presentationUntil <= Date.now() + minutes * 60000);
    }
    const stored = JSON.parse(fs.readFileSync(file));
    stored.presentationUntil = Date.now() - 1;
    fs.writeFileSync(file, JSON.stringify(stored));
    assert.equal(readSettings(home).presentation, false);
    await updateSettings(home, next => { next.language = 'en'; });
    const expired = JSON.parse(fs.readFileSync(file));
    assert.equal(expired.presentation, false);
    assert.equal(expired.presentationUntil, 0);
    assert.equal(expired.mode, 'office');
    assert.equal(expired.muteUntil, muteUntil);
});

test('manual exit and shortcut re-entry clear the old presentation deadline', async t => {
    const home = temp(t);
    await updateSettings(home, next => setPresentation(next, true, 15));
    const toggle = () => updateSettings(home, next => setPresentation(next, !next.presentation));
    const stopped = await toggle();
    assert.equal(stopped.presentation, false);
    assert.equal(stopped.presentationUntil, 0);
    const manual = await toggle();
    assert.equal(manual.presentation, true);
    assert.equal(manual.presentationUntil, 0);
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
    const imported = unpackSounds(file, home);
    assert.equal(imported.approval.volume, 0);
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
    assert.deepEqual(migrated.events.failed, { enabled: true, volume: 0, sound: 'wood', voice: false });
    assert.equal(migrated.events.timeout.enabled, true);
    assert.equal(migrated.events.timeout.sound, 'glass-pair');
    assert.deepEqual(readSettings(home), migrated);
    const file = path.join(home, 'pack.json');
    fs.writeFileSync(file, packSounds(migrated.events));
    assert.deepEqual(unpackSounds(file, home), migrated.events);
    const { complete, approval, question } = defaults.events;
    const legacy = JSON.parse(packSounds({ complete, approval, question }));
    legacy.events.question.ring = false;
    fs.writeFileSync(file, JSON.stringify(legacy));
    assert.deepEqual(unpackSounds(file, home), { complete, approval, question: { ...question, volume: 0 } });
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
    }
    await updateSettings(home, settings => {
        delete settings.inheritTimeout;
        settings.events.timeout.volume = 35;
    });
    assert.equal(readSettings(home).inheritTimeout, undefined);
    assert.equal(readSettings(home).projects[0].inheritTimeout, true);
});

test('read state and pending state are independent, including across reloads', t => {
    const dir = temp(t);
    const id = require('node:crypto').randomUUID();
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const item = { id, at: Date.now(), reason: 'played', event: 'question' };
    fs.writeFileSync(path.join(dir, 'history.jsonl'), JSON.stringify(item));
    fs.writeFileSync(path.join(folder, id + '.ref'), '{"waiting":true}');
    assert.equal(history(dir)[0].unread, true);
    markRead(dir, id);
    assert.equal(history(dir)[0].pending, true);
    assert.equal(history(dir)[0].unread, false);
    fs.writeFileSync(path.join(folder, id + '.done'), '');
    assert.equal(history(dir)[0].pending, false);
});

test('invalid times and cancelled deliveries do not create phantom unread alerts', t => {
    const dir = temp(t);
    const id = require('node:crypto').randomUUID();
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const entry = { id, at: Date.now(), reason: 'played', event: 'approval' };
    fs.writeFileSync(path.join(dir, 'history.jsonl'),
        JSON.stringify({ ...entry, at: 9e15 }) + '\n' + JSON.stringify(entry));
    fs.writeFileSync(path.join(folder, id + '.ref'), '{"waiting":true}');
    const receipt = path.join(folder, id + '.json');
    fs.writeFileSync(receipt, '{"outcome":"resolved","sound":"off","desktop":"off"}');
    const entries = history(dir);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].unread, false);
    assert.equal(entries[0].cancelledBeforeDelivery, true);
    fs.writeFileSync(receipt, '{"outcome":"resolved","desktop":"ok"}');
    assert.equal(history(dir)[0].unread, true);
    markRead(dir, id);
    assert.equal(history(dir)[0].unread, false);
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

test('session edits retain future options without restoring expired preferences or exposing unknown fields', async t => {
    const dir = temp(t);
    const file = path.join(dir, 'settings.json');
    const future = randomUUID();
    const expired = randomUUID();
    const bound = randomUUID();
    const binding = { windowId: randomUUID(), project: dir };
    const sessions = {
        [future]: { futureOnly: true },
        [expired]: { muteUntil: 1, pinned: false, futureValue: 2 },
        [bound]: { alias: 'old', binding: { ...binding, futureBinding: 3 }, futureValue: 4 },
        invalid: { pinned: true, futureOnly: true }
    };
    fs.writeFileSync(file, JSON.stringify({ sessions }));
    const updated = await updateSettings(dir, prefs => { prefs.cardTheme = 'light'; });
    const visible = { [bound]: { alias: 'old', binding } };
    assert.deepEqual(updated.sessions, visible);
    assert.deepEqual(readSettings(dir).sessions, visible);
    const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).sessions;
    assert.deepEqual(saved(), {
        [future]: sessions[future], [expired]: { futureValue: 2 }, [bound]: sessions[bound]
    });

    await updateSettings(dir, prefs => {
        delete prefs.sessions[future];
        prefs.sessions[bound].binding = { windowId: randomUUID(), project: dir };
    });
    assert.equal(saved()[future], undefined);
    assert.equal(saved()[bound].binding.futureBinding, undefined);
    await updateSettings(dir, prefs => { delete prefs.sessions[bound].binding; });
    assert.deepEqual(saved()[bound], { alias: 'old', futureValue: 4 });
    await updateSettings(dir, prefs => { delete prefs.sessions[bound]; });
    assert.deepEqual(saved(), { [expired]: { futureValue: 2 } });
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
