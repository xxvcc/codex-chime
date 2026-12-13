const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readSettings } = require('../settings');
const { replay } = require('../replay');

const windows = { skip: process.platform !== 'win32' };

test('replay uses the real suppression checks in an isolated Codex home', windows, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-replay-test-'));
    const original = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    t.after(() => {
        if (original === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = original;
        fs.rmSync(home, { recursive: true, force: true });
    });
    const settings = readSettings(home);
    settings.language = 'en';
    const run = scenario => replay({ scenario, settings, monitor: { status: 'listening' } });
    assert.match(await run('pending'), /Unanswered question/);
    assert.match(await run('duplicate'), /Duplicate suppressed/);
    settings.minSeconds = 60;
    assert.match(await run('complete'), /Short turn/);
    assert.match(await run('question'), /Rules allow Sound/);
    assert.deepEqual(fs.readdirSync(home), []);
});

test('replay reports the selected project policy, hook trust and failure sound', windows, async () => {
    const settings = readSettings(path.join(os.tmpdir(), 'chime-replay-example'));
    const scope = 'C:\\Example';
    settings.projects = [{ path: scope, displayName: '示例', events: {
        ...settings.events, complete: { ...settings.events.complete, volume: 0 }
    }}];
    const run = scenario => replay({ scenario, settings, scope });
    assert.match(await run('complete'), /示例.*通道/);
    settings.projects[0].events.complete.voice = true;
    assert.match(await run('complete'), /规则允许 语音/);
    settings.projects[0].events.complete.volume = 1;
    assert.match(await run('complete'), /规则允许 铃声 \+ 语音/);
    settings.approvalDelay = 2;
    assert.match(await run('approval'), /规则允许 铃声.*2 秒.*信任/);
    assert.match(await run('failed'), /规则允许 铃声/);
    settings.presentation = true;
    assert.match(await run('failed'), /静音/);
});
