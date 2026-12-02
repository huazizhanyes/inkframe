import { spawn } from 'node:child_process';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const root = dirname(fileURLToPath(import.meta.url));

async function windowsExecutable() {
  const { build: { productName } } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const target = join(dirname(electron), productName + '.exe');
  const iconPath = join(root, 'resources', 'branding', 'icon.ico');
  const [runtime, icon, launcher, manifest, script] = await Promise.all([
    stat(electron), stat(iconPath), stat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    }), stat(join(root, 'package.json')), stat(fileURLToPath(import.meta.url)),
  ]);
  if (launcher && launcher.mtimeMs >= Math.max(runtime.mtimeMs, icon.mtimeMs, manifest.mtimeMs, script.mtimeMs)) return target;

  const executable = NtExecutable.from(await readFile(electron), { ignoreCert: true });
  const resources = NtExecutableResource.from(executable);
  const iconFile = Data.IconFile.from(await readFile(iconPath));
  const group = resources.entries.find(entry => entry.type === 14);
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, iconFile.icons.map(icon => icon.data));
  for (const version of Resource.VersionInfo.fromEntries(resources.entries)) {
    for (const language of version.getAllLanguagesForStringValues()) {
      version.setStringValues(language, { FileDescription: productName, ProductName: productName });
    }
    version.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(executable);
  const temporary = target + '.' + process.pid + '.tmp';
  try {
    await writeFile(temporary, Buffer.from(executable.generate()));
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  return target;
}

const executable = process.platform === 'win32' ? await windowsExecutable() : electron;
const child = spawn(executable, [root, ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
