const { load, JSON_SCHEMA } = require('js-yaml');
const semver = require('semver');

function dmgArchitecture(name, version) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N} ._+-]+$/u.test(name)) return null;
  return ['arm64', 'x64'].find(arch => name.endsWith('-' + version + '-macOS-' + arch + '.dmg'));
}

async function checkMacUpdate(base, current, arch, request = fetch) {
  const response = await request(new URL('latest-mac.yml', base), {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404) return { state: 'unreleased' };
  if (!response.ok) throw new Error('Mac 更新检查失败（HTTP ' + response.status + '）。');
  const info = load(await response.text(), { schema: JSON_SCHEMA });
  const version = info?.version;
  if (typeof version !== 'string' || !semver.valid(version) || semver.prerelease(version) || !Array.isArray(info.files)) {
    throw new Error('Mac 更新清单格式或版本号无效。');
  }
  if (!semver.gt(version, current)) return { state: 'current' };
  if (!info.files.length || info.files.some(file => !dmgArchitecture(file?.url, version))) {
    throw new Error('Mac 更新清单中的安装包文件名无效。');
  }
  const matches = info.files.filter(file => dmgArchitecture(file.url, version) === arch);
  if (!matches.length) return { state: 'unreleased' };
  if (matches.length !== 1) throw new Error('Mac 更新清单包含重复的架构。');
  const notes = typeof info.releaseNotes === 'string' ? info.releaseNotes.trim().slice(0, 1200) : '';
  return { state: 'mac-dmg', version, arch, ...(notes && { notes }), downloadUrl: new URL(encodeURIComponent(matches[0].url), base).href };
}

module.exports = { checkMacUpdate, dmgArchitecture };
