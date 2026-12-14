const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomic, digest } = require('./remote-bridge');

const snoozeMs = 30 * 60000;
const leaseMs = 120000;
const heartbeatMs = 30000;

function readIssues(content) {
    let parsed;
    try { parsed = JSON.parse(content); } catch { return {}; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    for (const [key, issue] of Object.entries(parsed)) {
        if (!/^[0-9a-f]{64}$/.test(key) || !issue?.windows || typeof issue.windows !== 'object' ||
            Array.isArray(issue.windows) || !Object.values(issue.windows).every(Number.isFinite) ||
            (issue.until != null && !Number.isFinite(issue.until)) ||
            (issue.token != null && typeof issue.token !== 'string')) delete parsed[key];
    }
    return parsed;
}

// Only windows reporting a fault participate. The short lock serializes claims
// across extension hosts without waiting on the VS Code UI thread.
function setupNotices(directory, windowId) {
    const file = path.join(directory, 'setup-notices.json');
    const lock = file + '.lock';
    const owner = digest(windowId);
    let disposed = false;
    let registered = '';
    let checkAt = 0;
    let snoozeRetry;
    let clearRetry;

    function edit(change) {
        let acquired = false;
        try {
            fs.mkdirSync(directory, { recursive: true });
            const existing = fs.statSync(lock, { throwIfNoEntry: false });
            if (existing && Date.now() - existing.mtimeMs > 30000) fs.rmdirSync(lock);
            fs.mkdirSync(lock);
            acquired = true;
            const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}';
            const issues = readIssues(content);
            change(issues);
            if (!Object.keys(issues).length) fs.rmSync(file, { force: true });
            else if (JSON.stringify(issues) !== content) atomic(file, issues);
            return true;
        } catch {
            // A busy or unavailable store cannot grant an exclusive popup.
            return false;
        } finally {
            if (acquired) {
                try { fs.rmdirSync(lock); } catch { /* A later sync reclaims a stale lock. */ }
            }
        }
    }

    function sync(keys, allowPopup, attempts = 0) {
        clearTimeout(clearRetry);
        if (disposed || (!keys.length && !registered)) return;
        const now = Date.now();
        const stamp = keys.length ? JSON.stringify(keys) : '';
        if (registered === stamp && now < checkAt) return;
        const current = new Map(keys.map(key => [digest(key), key]));
        let ticket;
        let next = now + heartbeatMs;
        const committed = edit(issues => {
            for (const [id, issue] of Object.entries(issues)) {
                for (const [window, seen] of Object.entries(issue.windows)) {
                    const absent = window === owner ? !current.has(id) : now - seen > leaseMs;
                    if (absent) delete issue.windows[window];
                }
                if (!Object.keys(issue.windows).length && !(issue.keepUntil > now)) delete issues[id];
            }
            for (const [id, key] of current) {
                const issue = issues[id] ??= { windows: {} };
                issue.scope = digest(key.startsWith('Windows/') ? key : key.split('/')[0]);
                delete issue.keepUntil;
                const seen = issue.windows[owner];
                if (seen === undefined || now - seen >= heartbeatMs) issue.windows[owner] = now;
                if (issue.until > now) next = Math.min(next, issue.until);
                else if (!issue.token || issue.until) {
                    // A read-only probe lets the caller check system DND before claiming.
                    next = now;
                    if (ticket) continue;
                    ticket = { key };
                    if (allowPopup) {
                        issue.token = randomUUID();
                        delete issue.until;
                        ticket.token = issue.token;
                    }
                }
            }
        });
        if (!committed) {
            // Healthy windows stop polling, so a contended recovery needs its own retry.
            if (!keys.length && attempts < 5) clearRetry = setTimeout(() => sync([], false, attempts + 1), 50);
            return;
        }
        registered = stamp;
        checkAt = next;
        return ticket;
    }

    // A new window can confirm recovery even before it has reported any fault.
    // Only release closed windows' tickets for the verified scope.
    function recovered(scope) {
        if (disposed || !fs.existsSync(file)) return true;
        const match = digest(scope);
        return edit(issues => {
            for (const [id, issue] of Object.entries(issues)) {
                if (issue.scope !== match && id !== match && id !== digest(scope + '/offline')) continue;
                if (Object.values(issue.windows).every(at => Date.now() - at > leaseMs)) delete issues[id];
            }
        });
    }

    function snooze(ticket, attempts = 0) {
        if (disposed || !ticket?.token) return;
        const committed = edit(issues => {
            const issue = issues[digest(ticket.key)];
            if (issue?.token !== ticket.token || issue.until || !Object.hasOwn(issue.windows, owner)) return;
            issue.until = Date.now() + snoozeMs;
        });
        if (!committed && attempts < 5) {
            snoozeRetry = setTimeout(() => snooze(ticket, attempts + 1), 50);
        }
    }

    function dispose() {
        disposed = true;
        clearTimeout(snoozeRetry);
        clearTimeout(clearRetry);
        if (!registered) return;
        edit(issues => {
            for (const issue of Object.values(issues)) {
                if (!Object.hasOwn(issue.windows, owner)) continue;
                delete issue.windows[owner];
                // Closing a window does not establish recovery. Allow a reload to inherit a snooze.
                if (!Object.keys(issue.windows).length) issue.keepUntil = Math.max(Date.now(), issue.until || 0) + leaseMs;
            }
        });
    }

    return { sync, recovered, snooze, dispose };
}

module.exports = { setupNotices };
