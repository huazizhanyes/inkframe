const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { Arch } = require('electron-builder');

const execute = promisify(execFile);
const { cliVersion: version, windowsPackages, developmentBundle } = require('../desktop/codex.cjs');
const macPackages = {
  arm64: {
    target: 'aarch64-apple-darwin',
    sha512: '19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==',
  },
  x64: {
    target: 'x86_64-apple-darwin',
    sha512: 'ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA==',
  },
};

function distributionFor(platform, architecture) {
  if (!['x64', 'arm64'].includes(architecture)) throw new Error('Unsupported Codex architecture: ' + architecture);
  if (platform === 'darwin') return macPackages[architecture];
  if (platform !== 'win32') throw new Error('Unsupported Codex platform: ' + platform);
  const cpu = architecture === 'arm64' ? 'aarch64' : 'x86_64';
  return { target: cpu + '-pc-windows-msvc', sha512: windowsPackages[architecture] };
}

async function verifiedArchive(cache, name, expected, temporary) {
  const cached = path.join(cache, name);
  const file = path.join(temporary, name);
  const digest = createHash('sha512');
  const present = await fs.stat(cached).then(s => s.isFile(), () => false);
  let source;
  if (present) source = createReadStream(cached);
  else {
    const url = 'https://registry.npmjs.org/@openai/codex/-/' + name;
    const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) throw new Error('Codex download failed: HTTP ' + response.status);
    source = Readable.fromWeb(response.body);
  }
  await pipeline(source, new Transform({
    transform(chunk, _encoding, done) { digest.update(chunk); done(null, chunk); },
  }), createWriteStream(file));
  if (digest.digest('base64') !== expected) throw new Error('Codex archive checksum mismatch: ' + (present ? cached : name));
  if (!present) await fs.copyFile(file, cached);
  return file;
}

// openai/codex at rust-v0.180.0, bundled for offline builds.
async function verifiedLicense() {
  const text = await fs.readFile(path.join(__dirname, 'codex-LICENSE'), 'utf8');
  const license = Buffer.from(text.replaceAll('\r\n', '\n'));
  if (createHash('sha256').update(license).digest('hex') !== 'd17f227e4df5da1600391338865ce0f3055211760a36688f816941d58232d8dc') {
    throw new Error('Codex license checksum mismatch');
  }
  return license;
}

exports.distributionFor = distributionFor;
exports.default = async function stageCodex({ electronPlatformName: platform, arch, packager, development = false }) {
  const architecture = Arch[arch];
  const distribution = distributionFor(platform, architecture);
  const staging = path.join(packager.projectDir, 'dist', 'codex-' + platform);
  const cache = path.join(packager.projectDir, 'dist', 'cli-staging');
  await fs.mkdir(staging, { recursive: true });
  await fs.mkdir(cache, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(staging, 'download-'));
  try {
    const name = ['codex', version, platform, architecture].join('-') + '.tgz';
    const archive = await verifiedArchive(cache, name, distribution.sha512, temporary);
    await execute('tar', ['-xf', archive, '-C', temporary], { timeout: 240000, windowsHide: true });
    const extracted = path.join(temporary, 'package');
    const vendor = path.join(extracted, 'vendor', distribution.target);
    const manifest = JSON.parse(await fs.readFile(path.join(vendor, 'codex-package.json'), 'utf8'));
    if (manifest.version !== version || manifest.target !== distribution.target) {
      throw new Error('Unexpected Codex package version or target');
    }
    const exe = platform === 'win32' ? 'codex.exe' : 'codex';
    if (manifest.entrypoint !== 'bin/' + exe) throw new Error('Unexpected Codex entrypoint');
    await fs.access(path.join(vendor, 'bin', exe));
    await fs.access(path.join(vendor, 'codex-path'));
    await fs.access(path.join(vendor, 'codex-resources'));
    const license = await verifiedLicense();
    await fs.writeFile(path.join(vendor, 'LICENSE'), license);
    await fs.copyFile(path.join(extracted, 'README.md'), path.join(vendor, 'README.md'));
    const destination = development ? path.join(packager.projectDir, 'resources', 'codex-cli', developmentBundle)
      : path.join(staging, architecture);
    if (development) await fs.mkdir(path.dirname(destination), { recursive: true });
    else await fs.rm(destination, { recursive: true, force: true });
    await fs.rename(vendor, destination);
    console.log('Verified bundled Codex', version, distribution.target);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
};

if (require.main === module) {
  const projectDir = path.resolve(__dirname, '..');
  const executable = path.join(projectDir, 'resources', 'codex-cli', developmentBundle, 'bin',
    process.platform === 'win32' ? 'codex.exe' : 'codex');
  execute(executable, ['--version'], { windowsHide: true, timeout: 5000 }).then(({ stdout }) => {
    if (stdout.trim() !== 'codex-cli ' + version) throw new Error('Unexpected development CLI version');
    console.log('Development Codex already installed:', version);
  }, () => exports.default({ electronPlatformName: process.platform, arch: Arch[process.arch], packager: { projectDir },
    development: true })).catch(error => { console.error(error.message); process.exitCode = 1; });
}
