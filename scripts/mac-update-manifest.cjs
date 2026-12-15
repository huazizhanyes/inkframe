const fs = require('node:fs/promises');
const path = require('node:path');
const { dump } = require('js-yaml');
const { dmgArchitecture } = require('../desktop/mac-updates.cjs');

async function writeMacManifest(outDir, version, images) {
  const files = [];
  const architectures = new Set();
  for (const file of images) {
    const name = path.basename(file);
    const arch = dmgArchitecture(name, version);
    if (!arch || architectures.has(arch) || !(await fs.stat(file)).isFile()) {
      throw new Error('Expected one versioned DMG per architecture: ' + name);
    }
    architectures.add(arch);
    files.push({ url: name });
  }
  if (!files.length) throw new Error('Please supply at least one DMG.');
  const manifest = path.join(outDir, 'latest-mac.yml');
  await fs.writeFile(manifest, dump({ version, files }));
  return manifest;
}

module.exports = { writeMacManifest };

if (require.main === module) {
  const [version, ...images] = process.argv.slice(2);
  writeMacManifest(path.dirname(images[0] || '.'), version, images)
    .then(console.log).catch(error => { console.error(error.message); process.exitCode = 1; });
}
