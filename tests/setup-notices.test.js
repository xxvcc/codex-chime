const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setupNotices } = require('../setup-notices');

const remote = 'dev-server/offline';
const local = 'windows/runtime';
const delay = 30 * 60000;

function setup(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-issues-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
    const open = () => setupNotices(dir, randomUUID());
    return { dir, open, first: open(), peer: open(), tick: ms => t.mock.timers.tick(ms) };
}

test('idle checks avoid storage and a quiet probe does not consume a popup', t => {
    const { dir, first, peer } = setup(t);
    assert.equal(first.sync([], true), undefined);
    assert.deepEqual(fs.readdirSync(dir), []);
    const preview = first.sync([remote], false);
    assert.deepEqual(preview, { key: remote });
    first.snooze(preview);
    assert.equal(peer.sync([remote], true).key, remote);
    assert.equal(first.sync([remote], true), undefined);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'setup-notices.json'), 'utf8'), /dev-server|offline/);
});

test('each issue is claimed once across windows until its last reporter recovers', t => {
    const { first, peer, dir } = setup(t);
    const ticket = first.sync([remote, local], true);
    assert.equal(ticket.key, remote);
    assert.equal(peer.sync([remote, local], true).key, local);
    assert.equal(first.sync([remote, local], true), undefined);
    first.sync([], false);
    assert.equal(first.sync([remote], true), undefined);
    peer.sync([], true);
    first.sync([], false);
    assert.deepEqual(fs.readdirSync(dir), []);
    const next = first.sync([remote], true);
    assert.notEqual(next.token, ticket.token);
});

test('failed notice replacement leaves the previous claim intact and no temporary file', t => {
    const { first, peer, dir } = setup(t);
    const file = path.join(dir, 'setup-notices.json');
    assert.equal(first.sync([remote], true).key, remote);
    const original = fs.readFileSync(file, 'utf8');
    const fail = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
    assert.equal(peer.sync([remote, local], true), undefined);
    fail.mock.restore();
    assert.deepEqual(fs.readdirSync(dir), ['setup-notices.json']);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    assert.equal(peer.sync([remote, local], true).key, local);
});

test('a 30-minute reminder survives a reload, waits out quiet mode and fires once', t => {
    const { first, peer, open, tick } = setup(t);
    const ticket = first.sync([remote], true);
    first.snooze(ticket);
    first.dispose();
    const reloaded = open();
    tick(delay - 1);
    assert.equal(reloaded.sync([remote], true), undefined);
    tick(1);
    assert.deepEqual(reloaded.sync([remote], false), { key: remote });
    assert.deepEqual(peer.sync([remote], false), { key: remote });
    const reminder = reloaded.sync([remote], true);
    assert.notEqual(reminder.token, ticket.token);
    assert.equal(peer.sync([remote], true), undefined);
    tick(delay);
    assert.equal(peer.sync([remote], true), undefined);
});

test('recovery cancels a reminder and stale callbacks cannot reschedule a later incident', t => {
    const { first, tick } = setup(t);
    const stale = first.sync([remote], true);
    first.snooze(stale);
    first.sync([], false);
    const fresh = first.sync([remote], true);
    assert.notEqual(fresh.token, stale.token);
    first.snooze(stale);
    tick(delay);
    assert.equal(first.sync([remote], true), undefined);
});

test('a confirmed healthy reload clears only its own closed host incident', t => {
    const { first, peer, open } = setup(t);
    const ticket = first.sync([remote], true);
    first.snooze(ticket);
    first.dispose();
    const other = peer.sync(['other/offline'], true);
    const fresh = open();
    assert.equal(fresh.recovered('other'), true);
    assert.equal(fresh.sync(['other/offline'], true), undefined);
    assert.equal(fresh.recovered('dev-server'), true);
    const next = fresh.sync([remote, other.key], true);
    assert.equal(next.key, remote);
    assert.notEqual(next.token, ticket.token);
});

test('invalid notification state can be rebuilt under the same claim lock', t => {
    const { dir, first, peer } = setup(t);
    fs.writeFileSync(path.join(dir, 'setup-notices.json'), '{');
    assert.equal(first.sync([remote], true).key, remote);
    assert.equal(peer.sync([remote], true), undefined);
});

test('a short restart gap preserves claims and abandoned windows expire', t => {
    const { first, peer, open, tick } = setup(t);
    first.sync([remote], true);
    first.dispose();
    tick(15000);
    assert.equal(peer.sync([remote], true), undefined);
    tick(180000);
    assert.equal(open().sync([remote], true).key, remote);
});

test('contention defers a claim and lets snooze and recovery finish after the lock clears', t => {
    const { dir, first, tick } = setup(t);
    const lock = path.join(dir, 'setup-notices.json.lock');
    fs.mkdirSync(lock);
    assert.equal(first.sync([remote], true), undefined);
    fs.rmdirSync(lock);
    const ticket = first.sync([remote], true);
    fs.mkdirSync(lock);
    first.snooze(ticket);
    fs.rmdirSync(lock);
    tick(50);
    tick(delay);
    assert.equal(first.sync([remote], true).key, remote);
    fs.mkdirSync(lock);
    fs.utimesSync(lock, new Date(), new Date());
    first.sync([], false);
    fs.rmdirSync(lock);
    tick(50);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(first.sync([remote], true).key, remote);
});
