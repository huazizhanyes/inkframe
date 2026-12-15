const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { writeMacManifest } = require('../scripts/mac-update-manifest.cjs');
const { checkMacUpdate } = require('../desktop/mac-updates.cjs');

const base = 'https://updates.example.com/inkframe-updates/mac/';

test('Mac updater reads the generated release and opens the matching DMG', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-mac-feed-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const names = ['闪帧Ai画师-0.1.7-macOS-arm64.dmg', 'Inkframe-0.1.7-macOS-x64.dmg'];
  const files = names.map(name => path.join(dir, name));
  for (const file of files) await fs.writeFile(file, 'fixture');
  const manifest = await writeMacManifest(dir, '0.1.7', files);
  assert.equal(path.basename(manifest), 'latest-mac.yml');
  const request = async url => {
    assert.equal(url.href, base + 'latest-mac.yml');
    return new Response(await fs.readFile(manifest));
  };
  for (const [i, arch] of ['arm64', 'x64'].entries()) {
    assert.deepEqual(await checkMacUpdate(base, '0.1.6', arch, request), {
      state: 'mac-dmg', version: '0.1.7', arch, downloadUrl: base + encodeURIComponent(names[i]),
    });
  }
  for (const current of ['0.1.7', '0.2.0']) {
    assert.equal((await checkMacUpdate(base, current, 'arm64', request)).state, 'current');
  }
  await writeMacManifest(dir, '0.1.7', [files[0]]);
  assert.equal((await checkMacUpdate(base, '0.1.6', 'x64', request)).state, 'unreleased');
});

test('Mac updater distinguishes missing releases, network failures and invalid files', async () => {
  const check = request => checkMacUpdate(base, '0.1.5', 'arm64', request);
  assert.equal((await check(async () => new Response(null, { status: 404 }))).state, 'unreleased');
  await assert.rejects(check(async () => new Response(null, { status: 503 })), /HTTP 503/);
  for (const name of ['../Inkframe-0.1.7-macOS-arm64.dmg', 'https://example.com/Inkframe-0.1.7-macOS-arm64.dmg',
    'Inkframe-0.1.6-macOS-arm64.dmg']) {
    await assert.rejects(check(async () => Response.json({ version: '0.1.7', files: [{ url: name }] })), /文件名/);
  }
});
