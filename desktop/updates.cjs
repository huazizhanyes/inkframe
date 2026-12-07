const semver = require('semver');

const repository = 'huazizhanyes/inkframe';
const repositoryUrl = 'https://github.com/' + repository;
const releaseDownloadsUrl = repositoryUrl + '/releases/latest';
const feishuDownloadUrl = 'https://my.feishu.cn/wiki/M9g1wuqkTi3VcXkmBgmcQGs8n42?from=from_copylink';

function releaseUrl(tag) {
  if (typeof tag !== 'string' || !semver.valid(tag) || semver.prerelease(tag)) {
    throw new Error('正式版本号无效。');
  }
  return repositoryUrl + '/releases/tag/' + encodeURIComponent(tag);
}

async function latestRelease(current, fetchRelease = fetch) {
  let response;
  try {
    response = await fetchRelease('https://api.github.com/repos/' + repository + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Inkframe/' + current },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('无法连接 GitHub，请稍后重试。');
  }
  if (response.status === 404) return { state: 'unreleased', current };
  if (!response.ok) throw new Error('GitHub 更新检查失败（HTTP ' + response.status + '）。');
  const release = await response.json().catch(() => null);
  const tag = release?.tag_name;
  if (typeof tag !== 'string' || !semver.valid(tag) || semver.prerelease(tag)
      || release.draft || release.prerelease) throw new Error('GitHub Release 的正式版本号无效。');
  return { state: semver.gt(tag, current) ? 'available' : 'current', current, tag };
}

module.exports = { repositoryUrl, releaseDownloadsUrl, feishuDownloadUrl, latestRelease, releaseUrl };
