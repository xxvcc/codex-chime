const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createVSIX } = require('@vscode/vsce');

const project = path.resolve(__dirname, '..');
const manifest = require('../package.json');
const collector = require('../remote/package.json');

async function pack(cwd, metadata) {
    const filename = metadata.name + '-' + metadata.version + '.vsix';
    const packagePath = path.join(project, filename);
    process.chdir(cwd);
    await createVSIX({ cwd, packagePath, preRelease: !process.argv.includes('--stable'), useYarn: false });
    console.log('Created ' + filename);
}

async function main() {
    if (manifest.version !== collector.version) throw new Error('Remote and UI versions differ');
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-chime-preview-'));
    try {
        const files = ['LICENSE', 'media/icon.png', 'session-monitor.js', 'hooks.js', 'consent.js', 'node_modules/smol-toml/LICENSE',
            'node_modules/smol-toml/package.json', 'node_modules/smol-toml/dist/index.cjs'];
        const sources = ['extension.js', 'approval.py', 'approvals.js', 'storage.js', 'collector.js', 'README.md', 'package.json'];
        for (const file of files) fs.cpSync(path.join(project, file), path.join(stage, file));
        for (const file of sources) fs.copyFileSync(path.join(project, 'remote', file), path.join(stage, file));
        fs.writeFileSync(path.join(stage, '.vscodeignore'), '**/*.tmp\n');
        await pack(stage, collector);
        await pack(project, manifest);
    } finally {
        process.chdir(project);
        fs.rmSync(stage, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
