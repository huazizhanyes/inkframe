const { safeStorage } = require('electron');

async function readSecret(encoded) {
  const { result } = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'));
  return result;
}

async function storeSecret(value) {
  if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('当前系统无法加密保存密钥。');
  return (await safeStorage.encryptStringAsync(value)).toString('base64');
}

module.exports = { readSecret, storeSecret };
