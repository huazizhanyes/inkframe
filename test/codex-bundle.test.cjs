const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Arch } = require('electron-builder');
const { cliVersion } = require('../desktop/codex.cjs');
const { default: stageCodex, distributionFor } = require('../scripts/stage-codex.cjs');

test('all Windows and Mac package variants stage the pinned Codex for the target CPU', () => {
  for (const [config, section, platform] of [
    ['electron-builder', 'win', 'win32'], ['test-win', 'win', 'win32'], ['mac-builder', 'mac', 'darwin'],
  ]) {
    const build = require('../scripts/' + config + '.config.cjs');
    assert.equal(build.beforePack, './scripts/stage-codex.cjs');
    const location = build[section].extraResources.find(entry => entry.to === 'workbench/codex-cli');
    assert.equal(location?.from, 'dist/codex-' + platform + '/${arch}');
    for (const arch of ['x64', 'arm64']) {
      const { target, sha512 } = distributionFor(platform, arch);
      assert.equal(target, (arch === 'arm64' ? 'aarch64' : 'x86_64') +
        (platform === 'darwin' ? '-apple-darwin' : '-pc-windows-msvc'));
      assert.equal(Buffer.from(sha512, 'base64').length, 64);
    }
  }
  assert.throws(() => distributionFor('win32', 'ia32'), /Unsupported Codex architecture/);
});

test('a corrupt Codex cache stops packaging before extraction and preserves the last verified runtime', async t => {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-codex-staging-'));
  t.after(() => fs.rm(projectDir, { recursive: true, force: true }));
  const cache = path.join(projectDir, 'dist', 'cli-staging');
  const target = path.join(projectDir, 'dist', 'codex-win32', 'x64', 'bin');
  await fs.mkdir(cache, { recursive: true });
  await fs.mkdir(target, { recursive: true });
  const entrypoint = path.join(target, 'codex.exe');
  await fs.writeFile(entrypoint, 'previous runtime');
  await fs.writeFile(path.join(cache, 'codex-' + cliVersion + '-win32-x64.tgz'), 'incomplete archive');
  await assert.rejects(stageCodex({ electronPlatformName: 'win32', arch: Arch.x64, packager: { projectDir } }),
    /Codex archive checksum mismatch/);
  assert.equal(await fs.readFile(entrypoint, 'utf8'), 'previous runtime');
  assert.deepEqual(await fs.readdir(path.join(projectDir, 'dist', 'codex-win32')), ['x64']);
});
