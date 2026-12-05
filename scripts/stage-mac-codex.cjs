const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { Arch } = require('electron-builder');

const execute = promisify(execFile);
const version = '0.172.0';
const packages = {
  arm64: {
    target: 'aarch64-apple-darwin',
    sha512: 'B239wE7pGeOmjylfqLymDIwuL4QgQR7pQZc5phHpZ3t8UVkno9AS3dNPEprm7AzZHw3kf2I6Uf+uOFfjGegELQ==',
  },
  x64: {
    target: 'x86_64-apple-darwin',
    sha512: 'hrL9NQwH9E0WqK8Yofqe6fipE1XDSXx/C2fwSOagXdTRcjYXOrfQ9fSCKaKZXr/xm43ATdsRSjGGAn8IJhGmhA==',
  },
};

exports.default = async function stageMacCodex({ electronPlatformName, arch, packager }) {
  if (electronPlatformName !== 'darwin') return;
  const architecture = Arch[arch];
  const distribution = packages[architecture];
  if (!distribution) throw new Error('Unsupported macOS Codex architecture: ' + architecture);

  const staging = path.join(packager.projectDir, 'dist', 'codex-macos');
  await fs.mkdir(staging, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(staging, 'download-'));
  try {
    const archive = path.join(temporary, 'codex.tgz');
    const url = `https://registry.npmjs.org/@openai/codex/-/codex-${version}-darwin-${architecture}.tgz`;
    const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) throw new Error('Codex download failed: HTTP ' + response.status);
    const digest = createHash('sha512');
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, _encoding, done) {
        digest.update(chunk);
        done(null, chunk);
      },
    }), createWriteStream(archive));
    if (digest.digest('base64') !== distribution.sha512) throw new Error('Codex archive checksum mismatch');

    await execute('tar', ['-xf', archive, '-C', temporary]);
    const extracted = path.join(temporary, 'package');
    const vendor = path.join(extracted, 'vendor', distribution.target);
    const manifest = JSON.parse(await fs.readFile(path.join(vendor, 'codex-package.json'), 'utf8'));
    if (manifest.version !== version || manifest.target !== distribution.target) {
      throw new Error('Unexpected Codex package version or target');
    }
    await fs.access(path.join(vendor, 'bin', 'codex'));
    const licenseUrl = 'https://raw.githubusercontent.com/openai/codex/3d86e43b075adeba2193ec5c22ac92f55afd82e6/LICENSE';
    const licenseResponse = await fetch(licenseUrl, { signal: AbortSignal.timeout(60_000) });
    if (!licenseResponse.ok) throw new Error('Codex license download failed: HTTP ' + licenseResponse.status);
    const license = Buffer.from(await licenseResponse.arrayBuffer());
    if (createHash('sha256').update(license).digest('hex') !== 'd17f227e4df5da1600391338865ce0f3055211760a36688f816941d58232d8dc') {
      throw new Error('Codex license checksum mismatch');
    }
    await fs.writeFile(path.join(vendor, 'LICENSE'), license);
    await fs.copyFile(path.join(extracted, 'README.md'), path.join(vendor, 'README.md'));
    const destination = path.join(staging, architecture);
    await fs.rm(destination, { recursive: true, force: true });
    await fs.rename(vendor, destination);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
};
