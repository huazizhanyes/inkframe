// Run with two locally built, update-enabled Windows versions.
// node test/update-smoke.cjs <win-unpacked/app.exe> <newer-release-directory>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { _electron } = require('playwright');

async function main() {
  const exe = path.resolve(process.argv[2]);
  const release = path.resolve(process.argv[3]);
  const files = new Set(fs.readdirSync(release).filter(file => file === 'latest.yml' || /\.exe(?:\.blockmap)?$/.test(file)));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkframe-update-'));
  const server = http.createServer((request, response) => {
    const file = decodeURIComponent(new URL(request.url, 'http://localhost').pathname.slice(1));
    if (!files.has(file)) { response.writeHead(404).end(); return; }
    const target = path.join(release, file);
    response.writeHead(200, { 'Content-Length': fs.statSync(target).size });
    fs.createReadStream(target).pipe(response);
  });
  let electron;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    electron = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + profile],
      env: { ...process.env, LOCALAPPDATA: profile } });
    // Redirect only this test process's update session. Stop at the installer handoff
    // so the developer's installed application and registry entries are untouched.
    await electron.evaluate(({ app }, port) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
      const updater = load('electron-updater').autoUpdater;
      updater.netSession.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (request, callback) => {
        const remote = new URL(request.url);
        callback({ redirectURL: 'http://127.0.0.1:' + port + '/' + remote.pathname.split('/').pop() });
      });
      updater.quitAndInstall = (...args) => { app.installArguments = args; };
      updater.autoInstallOnAppQuit = false;
    }, server.address().port);
    const page = await electron.firstWindow();
    // The startup check might already have reached the placeholder feed before the redirect.
    await page.evaluate(async () => {
      await window.workbench['update-check']();
      await window.workbench['update-check']();
    });
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    const install = page.getByRole('button', { name: '立即重启并更新' });
    await install.waitFor({ timeout: 120000 });
    await assert.rejects(page.evaluate(() => window.workbench['update-install']({ unsavedChanges: true })), /图层修改/);
    await page.getByRole('button', { name: '稍后', exact: true }).click();
    await page.locator('.update-trigger.has-update').click();
    await install.click();
    assert.deepEqual(await electron.evaluate(({ app }) => app.installArguments), [true, true]);
    console.log('Verified packaged update discovery, installer download, deferred restart and NSIS handoff.');
  } finally {
    await electron?.close();
    server.close();
    await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
