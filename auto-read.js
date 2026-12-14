'use strict';

const { markRead } = require('./settings');

function sameConversation(route, session, sourceId) {
    if (!session || route?.session !== session) return false;
    return route.remote ? !!sourceId && route.sourceId === sourceId : !sourceId;
}

function matchesView(entry, route, view) {
    if (!view || !sameConversation(route, view.session, view.sourceId)) return false;
    // Opening a conversation covers only the alerts that existed on entry.
    // A new completion on an already active tab has its own dwell timer.
    return view.id ? view.id === entry.id : entry.at <= view.since;
}

function matchesInteraction(entry, ref, interaction) {
    const { kind, threadId, sourceId, at, turnId, callId } = interaction;
    if (!sameConversation(ref.route, threadId, sourceId)) return false;
    if (kind === 'message') {
        return entry.event === 'complete' && entry.at < at && (!turnId || ref.turn_id !== turnId);
    }
    return kind === 'answer' && entry.event === 'question' && !!callId && !!turnId &&
        ref.tool_use_id === callId && ref.turn_id === turnId;
}

function autoRead(directory, notice) {
    let known;
    let interactions = [];

    // The answer can arrive before PowerShell has written the original alert.
    // Keep only recent identifiers in this window and match the original request.
    function record(event) {
        if (!Number.isSafeInteger(event.at) || !event.threadId) return;
        interactions.push(event);
        if (interactions.length > 100) interactions.shift();
    }

    function sync(settings, entries, references, { view, ids } = {}) {
        const previous = known;
        known = new Set(entries.map(entry => entry.id));
        if (!settings.autoRead || settings.presentation) {
            interactions = [];
            return;
        }
        const now = Date.now();
        interactions = interactions.filter(item => now - item.at <= 60000);
        for (const entry of entries) {
            if (!entry.unread) continue;
            const ref = references.get(entry.id);
            if (!ref) continue;
            if (ids?.has(entry.id) || matchesView(entry, ref.route, view) ||
                interactions.some(item => matchesInteraction(entry, ref, item))) {
                try {
                    markRead(directory, entry.id);
                    entry.unread = false;
                } catch { /* A temporary storage failure must not interrupt delivery. */ }
            } else if (entry.event === 'complete' && ref.route?.session && previous && !previous.has(entry.id) &&
                now >= entry.at && now - entry.at < 5000) {
                notice(ref.route.session, ref.route.sourceId, entry.id);
            }
        }
    }

    return { record, sync };
}

module.exports = { autoRead };
