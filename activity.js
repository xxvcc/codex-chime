const { createHash } = require('node:crypto');
const { taskClient } = require('./sources');

// Only count turns whose starts were observed by the current monitor. An old
// transcript can belong to a closed window and may never receive a final event.
function completionGroups() {
    const active = new Map();
    const finishes = [];
    let counts;

    // Stopping SSH midway through a group must leave local turns intact.
    function excludeRemote() {
        for (const [threadId, task] of active) {
            if (task.client === 'remote') active.delete(threadId);
        }
        if (!counts) return;
        counts.delete('remote');
        if (!active.size || (active.size === 1 && !counts.size)) counts = undefined;
    }

    function observe(events, tasks, enabled, draining) {
        if (!enabled) {
            active.clear();
            counts = undefined;
            finishes.length = 0;
            return events;
        }
        events = events.filter(taskClient);
        const ongoing = new Map(tasks.filter(task => taskClient(task) && !task.restored && (task.running || task.questionIds?.length))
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
                active.set(threadId, { turnId, sourceId: event.sourceId, client: event.client });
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
                // Only the local player has a native notify handler racing the log listener.
                if (!event.remote) {
                    const key = createHash('sha256').update(threadId + '/' + turnId).digest('base64');
                    finishes.push({ key, counts: summary });
                    if (finishes.length > 40) finishes.shift();
                }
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
    return { observe, finishes, excludeRemote };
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

// Live verification excludes pending approvals that the log alone cannot see.
function stalledTasks(tasks, stalled, reported) {
    const running = new Set();
    const alerts = [];
    for (const task of tasks) {
        const { threadId, turnId, cwd, lastActivity } = task;
        if (!task.running || !taskClient(task)) continue;
        running.add(threadId);
        if (task.restored || !lastActivity || stalled[threadId] !== lastActivity ||
            reported.get(threadId) === lastActivity) continue;
        reported.set(threadId, lastActivity);
        alerts.push({ kind: 'stalled', client: task.client, turnVerified: true, originWindowId: task.originWindowId,
            threadId, turnId, cwd, activityAt: lastActivity });
    }
    for (const id of reported.keys()) {
        if (!running.has(id)) reported.delete(id);
    }
    return alerts;
}

module.exports = { completionGroups, stalledTasks };
