const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require('playwright');

async function check() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkframe-sada-ui-'));
  const projects = path.join(profile, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  const projectId = '725535aa-74fd-47a0-bcc2-216d46a7b3d1';
  fs.cpSync(path.resolve('project', projectId), path.join(projects, projectId), { recursive: true });
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ projectsFolder: projects }));
  let electron;
  try {
    electron = await _electron.launch({ args: ['.', '--user-data-dir=' + profile],
      env: { ...process.env, CODEX_HOME: path.join(profile, 'codex'), OPENAI_API_KEY: '', CODEX_API_KEY: '' }, timeout: 30000 });
    const page = await electron.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('heading', { name: 'sada' }).waitFor({ timeout: 20000 });
    assert.equal(await page.getByRole('button', { name: '制作走路动作' }).count(), 0);
    const preview = await page.evaluate(({ id, version }) => window.workbench['character-motion-preview']({ id, version }), {
      id: projectId, version: '57c72506-21de-4317-8eb2-7f1aa61b9232',
    });
    assert.equal(preview.frames.length, 16);
    assert.ok(preview.poses.every(pose => pose.startsWith('<svg')));
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ opened: true, entryHidden: true, motionApiAvailable: preview.frames.length }));
  } finally {
    await electron?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
