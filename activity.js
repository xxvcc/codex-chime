const { createHash } = require('node:crypto');
const { sourceEnabled } = require('./sources');

// Only count turns whose starts were observed by the current monitor. An old
// transcript can belong to a closed window and may never receive a final event.
function completionGroups() {
    const active = new Map();
    const finishes = [];
    let counts;

    // A source can be switched off while its finished and running turns
    // still contribute to the same group. Retain the other clients' turns.
    function excludeDisabled(sources) {
        for (const [threadId, task] of active) {
            if (!sourceEnabled(sources, task.client)) active.delete(threadId);
        }
        if (!counts) return;
        for (const client of counts.keys()) {
            if (!sourceEnabled(sources, client)) counts.delete(client);
        }
        if (!active.size || (active.size === 1 && !counts.size)) counts = undefined;
    }

    function observe(events, tasks, enabled, draining) {
        if (!enabled) {
            active.clear();
            counts = undefined;
            finishes.length = 0;
            return events;
        }
        const ongoing = new Map(tasks.filter(task => !task.restored && (task.running || task.questionIds?.length))
            .map(task => [task.threadId, task.turnId]));
        // A later start in this scan must not block an earlier group. Starts
        // with an event are tracked chronologically by active below.
        const unobserved = new Map(ongoing);
        for (const event of events) {
            if (event.kind === 'started' && event.turnId === ongoing.get(event.threadId)) {
                unobserved.delete(event.threadId);
            }
        }
        const results = [];
        for (const event of events) {
            const { threadId, turnId, kind } = event;
            if (kind === 'started') {
                // An async question may resume on a new turn in the same conversation.
                active.set(threadId, { turnId, sourceId: event.sourceId, client: event.remote ? 'remote' : event.client });
                if (active.size > 1 && !counts) counts = new Map();
            }
            let summary = null;
            if (event.terminal) {
                const task = active.get(threadId);
                if (task && task.turnId === turnId) {
                    active.delete(threadId);
                    if (counts) {
                        const part = counts.get(task.client) || { completed: 0, failed: 0, cancelled: 0 };
                        if (kind === 'complete') part.completed++;
                        else if (kind === 'cancelled') part.cancelled++;
                        else part.failed++;
                        counts.set(task.client, part);
                        if (!active.size) {
                            if (!unobserved.size) summary = totals(counts);
                            counts = undefined;
                        }
                    }
                }
                // Native notify and the log listener can arrive in either order.
                const key = createHash('sha256').update(threadId + '/' + turnId).digest('base64');
                finishes.push({ key, counts: summary });
                if (finishes.length > 40) finishes.shift();
            }
            results.push(summary ? { ...event, kind: 'allDone', counts: summary, summary: undefined } : event);
        }
        // A deleted or rotated log cannot hold subsequent groups open.
        for (const [threadId, { turnId, sourceId }] of active) {
            // The snapshot can already show completions that will arrive
            // in the next 32-event frame. Keep only that host's group open.
            if (sourceId && draining?.has(sourceId)) continue;
            if (ongoing.get(threadId) !== turnId) {
                active.delete(threadId);
                counts = undefined;
            }
        }
        return results;
    }
    return { observe, finishes, excludeDisabled };
}

function totals(counts) {
    const result = { completed: 0, failed: 0, cancelled: 0 };
    for (const part of counts.values()) {
        result.completed += part.completed;
        result.failed += part.failed;
        result.cancelled += part.cancelled;
    }
    result.total = result.completed + result.failed + result.cancelled;
    return result;
}

// Live rows include pending approvals that the session log alone cannot see.
function stalledTasks(tasks, snapshot, reported, enabled) {
    const rows = new Map(snapshot.tasks.map(row => [snapshot.routes[row.id]?.session, row]));
    const alerts = [];
    for (const task of tasks) {
        const { threadId, turnId, cwd, lastActivity } = task;
        const row = rows.get(threadId);
        if (!row?.running || !row.stale || row.pendingCount || task.restored || !lastActivity) continue;
        if (reported.get(threadId) === lastActivity || !enabled(task, snapshot.routes[row.id])) continue;
        reported.set(threadId, lastActivity);
        alerts.push({ kind: 'stalled', client: task.client, threadId, turnId, cwd, activityAt: lastActivity });
    }
    for (const id of reported.keys()) {
        if (!rows.get(id)?.running) reported.delete(id);
    }
    return alerts;
}

module.exports = { completionGroups, stalledTasks };
