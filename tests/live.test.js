const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { shareTasks, snapshot } = require('../live');

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-state-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const task = { threadId: randomUUID(), turnId: randomUUID(), cwd: 'F:\\Example\\api', file: 'private.jsonl',
        status: 'running', startedAt: 50, updatedAt: 100 };
    const live = { leader: true, monitor: { status: 'listening', lastEvent: 90 }, tasks: [task] };
    const settings = { language: 'zh', projects: [{ path: 'F:\\Example', displayName: '演示项目' }] };
    return { directory, task, live, settings };
}

test('a second window reads the same tasks without copying transcripts or question content', t => {
    const { directory, task, live, settings } = fixture(t);
    const primary = shareTasks(directory);
    const peer = shareTasks(directory);
    const first = primary.sync(live, settings, [], new Map());
    assert.equal(first.tasks[0].project, '演示项目');
    assert.deepEqual(peer.sync({ leader: false }), first);
    assert.doesNotMatch(JSON.stringify(first), /private\.jsonl|turnId/);
    task.status = 'cancelled';
    primary.sync(live, settings, [], new Map());
    assert.equal(peer.sync({ leader: false }).tasks[0].status, 'cancelled');
    peer.dispose();
    assert.equal(fs.existsSync(path.join(directory, 'live.json')), true);
    primary.dispose();
    assert.equal(fs.existsSync(path.join(directory, 'live.json')), false);
});

test('approval requires a pending receipt and is cleared by the corresponding terminal state', t => {
    const { directory, task, live, settings } = fixture(t);
    const entry = { id: randomUUID(), at: 110, event: 'approval', project: '来源窗口', pending: true, unread: true };
    const refs = new Map([[entry.id, { turn_id: task.turnId, route: { session: task.threadId } }]]);
    const state = () => snapshot(directory, live, settings, [entry], refs);
    assert.equal(state().tasks.length, 1);
    assert.equal(state().tasks[0].status, 'approval');
    entry.unread = false;
    assert.equal(state().tasks[0].status, 'approval');
    entry.pending = false;
    assert.equal(state().tasks[0].status, 'running');
    task.status = 'failed';
    entry.pending = true;
    assert.equal(state().tasks[0].status, 'failed');
    live.tasks = [];
    assert.equal(state().tasks[0].status, 'approval');
    entry.reason = 'resolved';
    assert.equal(state().tasks.length, 0);
});
