'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { autoRead } = require('../auto-read');
const { history, readSettings, updateSettings } = require('../settings');
const { virtualId } = require('../remote-bridge');

function setup(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-read-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const folder = path.join(dir, 'receipts');
    fs.mkdirSync(folder);
    const notices = [];
    const tracker = autoRead(dir, (session, sourceId, id) => notices.push({ session, sourceId, id }));
    const session = randomUUID();
    const now = Date.now();

    function add(event, { thread = session, sourceId, at = now, turnId = randomUUID(), callId } = {}) {
        const id = randomUUID();
        const route = { session: thread, sourceId, remote: !!sourceId };
        const ref = { route, turn_id: turnId, tool_use_id: callId, waiting: ['question', 'approval'].includes(event) };
        const item = { id, event, at, reason: 'played' };
        fs.writeFileSync(path.join(folder, id + '.ref'), JSON.stringify(ref));
        fs.appendFileSync(path.join(dir, 'history.jsonl'), JSON.stringify(item) + '\n');
        return id;
    }

    function sync(action) {
        const refs = new Map();
        const entries = history(dir, refs);
        tracker.sync(readSettings(dir), entries, refs, action);
        return entries.filter(e => e.unread).map(e => e.id).sort();
    }
    return { dir, session, now, add, sync, notices, tracker };
}

test('returning to a conversation reads prior alerts only and leaves pending requests active', t => {
    const { dir, session, now, add, sync, notices } = setup(t);
    for (let i = 0; i < 46; i++) add('complete', { at: now - 1000 });
    const pending = add('approval');
    const sibling = add('complete', { thread: randomUUID() });
    const later = add('complete', { at: now + 1 });
    assert.deepEqual(sync({ view: { session, since: now } }), [sibling, later].sort());
    assert.equal(notices.length, 0);
    const receipt = history(dir).find(e => e.id === pending);
    assert.equal(receipt.pending, true);
    assert.equal(receipt.unread, false);
    assert.deepEqual(sync(), [sibling, later].sort());
});

test('a new completion has its own timer while an active conversation stays in view', t => {
    const { session, now, add, sync, notices } = setup(t);
    const restored = add('complete');
    sync();
    const fresh = add('complete');
    const waiting = add('question');
    sync();
    sync();
    assert.deepEqual(notices, [{ id: fresh, session, sourceId: undefined }]);
    assert.deepEqual(sync({ view: { session, since: now, id: fresh } }), [restored, waiting].sort());
});

test('a reply reads the exact question even if its alert is written later, on the matching host only', t => {
    const { dir, session, now, tracker, add, sync } = setup(t);
    const sourceId = randomUUID();
    const thread = virtualId(sourceId, session);
    const answer = { thread, sourceId, turnId: randomUUID(), callId: randomUUID() };
    const others = [
        add('question', { ...answer, sourceId: randomUUID() }),
        add('question', { ...answer, turnId: randomUUID() }),
        add('question', { ...answer, callId: randomUUID() }),
        add('approval', answer),
        add('question', { ...answer, thread: session, sourceId: undefined })
    ].sort();
    tracker.record({ ...answer, kind: 'answer', threadId: thread, at: now });
    assert.deepEqual(sync(), others);
    const matching = add('question', answer);
    assert.deepEqual(sync(), others);
    assert.equal(history(dir).find(e => e.id === matching).pending, true);
    assert.deepEqual(sync({ view: { session: thread, sourceId: randomUUID(), since: now } }),
        others);
});

test('a new user message acknowledges only earlier completions from previous turns', t => {
    const { session, now, tracker, add, sync } = setup(t);
    const turnId = randomUUID();
    add('complete', { at: now - 50 });
    const others = [
        add('complete', { at: now - 10, turnId }),
        add('complete', { at: now + 1 }),
        add('question', { at: now - 10 }),
        add('failed', { at: now - 20 })
    ];
    tracker.record({ kind: 'message', threadId: session, turnId, at: now });
    assert.deepEqual(sync(), others.sort());
});

test('auto-read defaults on, applies a visible ID list and honors opt-out and presentation mode', async t => {
    const { dir, session, now, tracker, add, sync, notices } = setup(t);
    assert.equal(readSettings(dir).autoRead, true);
    const first = add('question');
    const second = add('complete', { at: now - 100 });
    assert.deepEqual(sync({ ids: new Set([first, randomUUID()]) }), [second]);
    await updateSettings(dir, settings => { settings.autoRead = false; });
    tracker.record({ threadId: session, kind: 'message', at: now });
    assert.deepEqual(sync({ view: { session, since: now } }), [second]);
    await updateSettings(dir, settings => {
        settings.autoRead = true;
        settings.presentation = true;
    });
    assert.deepEqual(sync({ ids: new Set([second]) }), [second]);
    await updateSettings(dir, settings => { settings.presentation = false; });
    assert.deepEqual(sync(), [second]);
    assert.deepEqual(notices, []);
});
