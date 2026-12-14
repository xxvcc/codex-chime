const { createHash } = require('node:crypto');

// Only count turns whose starts were observed by the current monitor. An old
// transcript can belong to a closed window and may never receive a final event.
function completionGroups() {
    const active = new Map();
    const finishes = [];
    let counts;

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
                active.set(threadId, { turnId, sourceId: event.sourceId });
                if (active.size > 1 && !counts) counts = { total: 0, completed: 0, failed: 0, cancelled: 0 };
            }
            let summary = null;
            if (event.terminal) {
                if (active.get(threadId)?.turnId === turnId) {
                    active.delete(threadId);
                    if (counts) {
                        counts.total++;
                        if (kind === 'complete') counts.completed++;
                        else if (kind === 'cancelled') counts.cancelled++;
                        else counts.failed++;
                        if (!active.size) {
                            if (!unobserved.size) summary = counts;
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
    return { observe, finishes };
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
        alerts.push({ kind: 'stalled', threadId, turnId, cwd, activityAt: lastActivity });
    }
    for (const id of reported.keys()) {
        if (!rows.get(id)?.running) reported.delete(id);
    }
    return alerts;
}

module.exports = { completionGroups, stalledTasks };
