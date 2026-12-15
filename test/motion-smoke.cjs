const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, writeFile, rm } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { Projects } = require('../desktop/projects.cjs');

// Legacy expression projects must remain readable without reactivating the old editor.
async function check() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'inkframe-motion-'));
  const root = path.join(__dirname, '..');
  const store = new Projects(path.join(profile, 'projects'), path.join(root, 'resources'));
  let electron;
  try {
    const demo = await store.demo();
    const version = demo.versions[0];
    await store.save({ ...demo, finalVersion: version.id });
    const folder = path.join(store.directory(demo.id), 'motions');
    await mkdir(folder);
    const draft = path.join(folder, randomUUID() + '.json');
    const legacy = JSON.stringify({ version: version.id, name: '旧动态稿' });
    await writeFile(draft, legacy);
    const original = await readFile(store.versionPath(demo, version));
    electron = await _electron.launch({ args: [root, '--user-data-dir=' + profile],
      env: { ...process.env, CODEX_HOME: path.join(profile, 'codex'), OPENAI_API_KEY: '', CODEX_API_KEY: '' } });
    const page = await electron.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('.layer-row').first().waitFor();
    assert.equal(await page.getByRole('button', { name: /定稿|动态表情/ }).count(), 0);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.workbench).filter(k => k === 'finalize' || k.startsWith('motion-'))), []);
    assert.ok(await page.getByRole('button', { name: '导出 SVG', exact: true }).isEnabled());
    assert.equal(await readFile(draft, 'utf8'), legacy);
    assert.deepEqual(await readFile(store.versionPath(demo, version)), original);
    assert.equal((await store.get(demo.id)).finalVersion, version.id);
    assert.deepEqual(errors, []);
    console.log('Legacy project preserved; static expression layers and export available without motion/finalize controls.');
  } finally {
    await electron?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
