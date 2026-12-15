function genericUpdateProvider(value, variable = 'INKFRAME_UPDATE_URL') {
  if (typeof value !== 'string' || !value.trim()) return null;

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(variable + ' 必须是有效的 HTTPS 更新地址。');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(variable + ' 只能包含不带凭据、查询参数或片段的 HTTPS 地址。');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return { provider: 'generic', url: url.toString(), useMultipleRangeRequest: false };
}

module.exports = { genericUpdateProvider };
