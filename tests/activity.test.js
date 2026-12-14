const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { completionGroups, stalledTasks } = require('../activity');

function start(threadId) {
    return { threadId, turnId: threadId + '-turn', kind: 'started', running: true };
}

function end(task, kind = 'complete') {
    return { ...task, running: false, terminal: true, kind };
}

test('overlapping turns replace the last alert and share the same decision with notify', () => {
    const group = completionGroups();
    const [a, b, c] = ['a', 'b', 'c'].map(start);
    group.observe([a, b], [a, b], true);
    const early = group.observe([end(b, 'disconnected'), c], [a, c], true);
    assert.deepEqual(early.map(event => event.kind), ['disconnected', 'started']);
    const last = group.observe([end(a, 'cancelled'), end(c)], [], true);
    assert.deepEqual(last.map(event => event.kind), ['cancelled', 'allDone']);
    const counts = { total: 3, completed: 1, failed: 1, cancelled: 1 };
    assert.deepEqual(last[1].counts, counts);
    const key = createHash('sha256').update('c/c-turn').digest('base64');
    assert.deepEqual(group.finishes.at(-1), { key, counts });
    assert.equal(group.finishes[0].counts, null);
    const single = start('separate');
    assert.equal(group.observe([single, end(single)], [], true).at(-1).kind, 'complete');
});

test('disabling a client removes running and finished contributions without losing other groups', () => {
    const group = completionGroups();
    const a = { ...start('a'), client: 'desktop' };
    const b = { ...start('b'), client: 'vscode' };
    const c = { ...start('c'), client: 'remote' };
    const d = { ...start('d'), client: 'desktop' };
    group.observe([a, b, c, d, end(a), end(b)], [c, d], true);
    group.excludeDisabled({ desktop: false });
    const last = group.observe([end(c)], [], true);
    assert.equal(last[0].kind, 'allDone');
    assert.equal(last[0].client, 'remote');
    assert.equal(last[0].counts.total, 2);
    group.observe([a, b, end(a)], [b], true);
    group.excludeDisabled({ desktop: false });
    assert.equal(group.observe([end(b)], [], true)[0].kind, 'complete');
});

test('missing logs, restored sessions and disabled summaries cannot create a phantom group', () => {
    const group = completionGroups();
    const a = start('a');
    const b = start('b');
    group.observe([a, b], [a, b], true);
    group.observe([], [b], true);
    assert.equal(group.observe([end(b)], [], true)[0].kind, 'complete');
    group.observe([a], [a, { ...b, restored: true }], true);
    assert.equal(group.observe([end(a)], [b], true)[0].kind, 'complete');
    assert.equal(group.observe([a, b, end(a), end(b)], [], false).at(-1).kind, 'complete');
    assert.deepEqual(group.finishes, []);
});

test('a pending conversation can resume in a new turn and other live tasks block the summary', () => {
    const group = completionGroups();
    const a = start('a');
    const b = start('b');
    const resumed = { ...a, turnId: 'follow-up' };
    group.observe([a, b], [a, b], true);
    group.observe([end(b)], [{ ...a, running: false, questionIds: ['ask'] }], true);
    group.observe([resumed], [resumed], true);
    const [summary] = group.observe([end(resumed)], [], true);
    assert.equal(summary.kind, 'allDone');
    assert.equal(summary.counts.completed, 2);
    const last = group.observe([a, b, end(a), end(b)], [start('other')], true);
    assert.equal(last.at(-1).kind, 'complete');
});

test('the next independent start cannot suppress a summary in the same scan', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(start);
    const events = [a, b, end(a), end(b), c];
    // Each gap may or may not coincide with a watcher flush.
    for (let boundaries = 0; boundaries < 16; boundaries++) {
        const group = completionGroups();
        const running = new Map();
        const emitted = [];
        let batch = [];
        for (const [index, event] of events.entries()) {
            if (event.terminal) running.delete(event.threadId);
            else running.set(event.threadId, event);
            batch.push(event);
            if (index === events.length - 1 || (boundaries & (1 << index))) {
                emitted.push(...group.observe(batch, [...running.values()], true));
                batch = [];
            }
        }
        assert.deepEqual(emitted.map(e => e.kind), ['started', 'started', 'complete', 'allDone', 'started']);
        assert.equal(group.finishes.at(-1).counts.completed, 2);
        assert.equal(group.observe([end(c)], [], true)[0].kind, 'complete');
    }
});

test('one stall alert per idle period, excluding restored sessions and pending prompts', () => {
    const seen = new Map();
    const task = { ...start('a'), client: 'desktop', lastActivity: 100 };
    const row = { id: 'receipt', running: true, stale: true, pendingCount: 1 };
    const snapshot = { tasks: [row], routes: { receipt: { session: 'a' } } };
    const check = (enabled = true) => stalledTasks([task], snapshot, seen, () => enabled);
    assert.equal(check().length, 0);
    row.pendingCount = 0;
    task.restored = true;
    assert.equal(check().length, 0);
    task.restored = false;
    assert.equal(check(false).length, 0);
    const [alert] = check();
    assert.equal(alert.activityAt, 100);
    assert.equal(alert.client, 'desktop');
    assert.equal(check().length, 0);
    task.lastActivity = 200;
    row.stale = false;
    assert.equal(check().length, 0);
    row.stale = true;
    assert.equal(check()[0].activityAt, 200);
    row.running = false;
    assert.equal(check().length, 0);
    assert.equal(seen.size, 0);
});
