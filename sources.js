// The rollout header identifies the client that created the conversation.
// Desktop also uses source "vscode", so its originator takes precedence.
const clients = ['vscode', 'remote', 'desktop', 'cli'];

function sessionClient(meta) {
    if (meta?.originator === 'codex_work_desktop') return 'desktop';
    if (meta?.originator === 'codex_vscode') return 'vscode';
    if (meta?.source === 'cli' || meta?.source === 'exec') return 'cli';
    if (meta?.source === 'vscode' && !meta.originator) return 'vscode';
}

function sourceSettings(saved, existing) {
    // Earlier versions monitored all clients. A new installation starts with VS Code only.
    const sources = { vscode: true, remote: true, desktop: existing, cli: existing };
    for (const client of clients) {
        if (typeof saved?.[client] === 'boolean') sources[client] = saved[client];
    }
    return sources;
}

function sourceEnabled(sources, client) {
    return !clients.includes(client) || sources?.[client] !== false;
}

function receiptClient(item, ref = item) {
    if (ref?.route?.remote || item.trigger === 'remote') return 'remote';
    if (clients.includes(item.client)) return item.client;
    if (clients.includes(ref?.client)) return ref.client;
}

module.exports = { clients, sessionClient, sourceSettings, sourceEnabled, receiptClient };
