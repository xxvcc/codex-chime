// Creation metadata identifies a candidate session, not the origin of its next turn.
const clients = ['vscode', 'remote'];

function sessionClient(meta) {
    if (meta?.source === 'vscode' && meta.originator === 'codex_vscode') return 'vscode';
}

function remoteMonitoring(settings) {
    return settings?.monitor !== false && settings?.remoteMonitor !== false;
}

// Network transport alone is not proof of the client that created a session.
function taskClient(task) {
    if (task.turnVerified !== true) return;
    const expected = task.remote ? 'remote' : 'vscode';
    if (task.client === expected) return expected;
}

// Older remote collectors included terminal sessions. Only new receipts
// can attest to the editor filter. Reject conflicting or missing clients.
function receiptClient(item, ref) {
    const client = item.client ?? ref?.client;
    if (ref?.client != null && ref.client !== client) return;
    if ([item.vscodeOnly, ref?.vscodeOnly].some(value => value !== undefined && value !== true)) return;
    const remote = item.trigger === 'remote' || item.route?.remote || ref?.route?.remote;
    if (client === 'vscode' && !remote) return client;
    if (client !== 'remote' || item.vscodeOnly !== true || (ref && ref.vscodeOnly !== true)) return;
    if ((item.route && !item.route.remote) || (ref?.route && !ref.route.remote)) return;
    return client;
}

module.exports = { clients, sessionClient, remoteMonitoring, taskClient, receiptClient };
