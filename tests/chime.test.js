const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { install, uninstall } = require('../integration');
const { packSounds, unpackSounds } = require('../soundpack');
const { readSettings, updateSettings, checkWave, builtins } = require('../settings');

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

test('respect an unrelated notifier', t => {
    const home = temp(t);
    const original = 'notify = ["custom.exe"]\n';
    const file = path.join(home, 'config.toml');
    fs.writeFileSync(file, original);
    assert.throws(() => install(home));
    assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('older settings gain quiet defaults and survive edits from different windows', async t => {
    const home = temp(t);
    fs.writeFileSync(path.join(home, 'settings.json'), '{"enabled":false,"events":{"question":{"volume":38}}}');
    await Promise.all([
        updateSettings(home, settings => { settings.language = 'en'; }),
        updateSettings(home, settings => { settings.repeatSeconds = 60; })
    ]);
    const settings = readSettings(home);
    assert.equal(settings.events.question.volume, 38);
    assert.equal(settings.enabled, false);
    assert.equal(settings.repeatSeconds, 60);
    assert.equal(settings.language, 'en');
    assert.equal(settings.desktop || settings.voice || settings.focusQuiet, false);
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
    const pack = packSounds(events);
    assert.ok(!pack.includes('wood.wav'));
    fs.writeFileSync(file, pack);
    const imported = unpackSounds(file, home);
    assert.deepEqual(fs.readFileSync(imported.complete.sound), fs.readFileSync(events.complete.sound));
    const modified = JSON.parse(pack);
    modified.events.complete.sound = '../untrusted.wav';
    fs.writeFileSync(file, JSON.stringify(modified));
    assert.throws(() => unpackSounds(file, home));
});
