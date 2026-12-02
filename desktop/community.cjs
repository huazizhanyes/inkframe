const qrUrl = 'https://wechat-qun.hzzy.xyz/community-qr.png';
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const maxBytes = 2 * 1024 * 1024;

async function fetchCommunityQr() {
  // Give each refresh a distinct URL in case an intermediate proxy caches images.
  const url = new URL(qrUrl);
  url.searchParams.set('t', String(Date.now()));
  const response = await fetch(url, { signal: AbortSignal.timeout(7000), cache: 'no-store', redirect: 'error' })
    .catch(() => { throw new Error('无法连接二维码托管服务。'); });
  if (response.status === 404) throw new Error('群二维码更新中。');
  if (!response.ok || !response.body) throw new Error('暂时无法获取群二维码。');

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('二维码图片超过 2 MB。');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, size);
  if (!bytes.subarray(0, 8).equals(pngSignature)) throw new Error('二维码图片格式有误。');
  const width = bytes.length >= 24 ? bytes.readUInt32BE(16) : 0;
  const height = bytes.length >= 24 ? bytes.readUInt32BE(20) : 0;
  if (!width || !height || width > 4096 || height > 4096) throw new Error('二维码图片尺寸无效。');
  return bytes;
}

module.exports = { fetchCommunityQr };
