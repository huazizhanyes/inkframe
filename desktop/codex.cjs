const { spawn, execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { Transform, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { name, productName, version } = require('../package.json');

const execute = promisify(execFile);
const isAstra63 = id => /^(?:gpt-)?6\.3-astra$/i.test(id);
const astraEfforts = ['low', 'medium', 'high', 'xhigh'];

// Some relay catalogs publish a generic text-only, effort=none placeholder.
// Codex filters images using its own catalog before the request reaches the relay.
function fixAstra(model) {
  if (!isAstra63(model.id)) return model;
  const supported = model.efforts?.some(e => astraEfforts.includes(e));
  return { ...model, image: true, efforts: supported ? model.efforts : astraEfforts };
}

async function imageCatalog(cwd, home, load) {
  const cached = await fs.readFile(path.join(home, 'models_cache.json'), 'utf8').then(JSON.parse).catch(() => null);
  const models = Array.isArray(cached?.models) && cached.models.some(m => isAstra63(m?.slug)) ? cached.models : await load();
  const astra = models.filter(m => isAstra63(m?.slug));
  if (!astra.length) return null;
  for (const item of astra) {
    item.input_modalities = ['text', 'image'];
    if (!item.supported_reasoning_levels?.some(level => astraEfforts.includes(level.effort))) {
      item.supported_reasoning_levels = astraEfforts.map(effort => ({ effort, description: effort }));
      item.default_reasoning_level = 'low';
    }
  }
  const data = JSON.stringify({ models });
  const file = path.join(cwd, 'drawing-models-' + createHash('sha256').update(data).digest('hex').slice(0, 16) + '.json');
  if (await fs.readFile(file, 'utf8').catch(() => null) === data) return file;
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, data, { mode: 0o600 });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
  return file;
}
const cliVersion = '0.180.0';
const developmentBundle = [cliVersion, process.platform, process.arch].join('-');
const windowsPackages = {
  x64: 'd2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==',
  arm64: 'Xgm/yL/aXoyP3AGMPKCGf7n0MK6svAjEr9KZCjodbGnhESTLEpxgw13Qotc4swycbqmRVLOTMvArq/jrVOFbcw==',
};

async function findExecutable(folder) {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  const binary = entries.find(entry => entry.isFile() && entry.name === 'codex.exe');
  if (binary) return path.join(folder, binary.name);
  for (const entry of entries.filter(entry => entry.isDirectory())) {
    const result = await findExecutable(path.join(folder, entry.name));
    if (result) return result;
  }
  return null;
}

async function locateCli(runtime, configured, resources) {
  const windows = process.platform === 'win32';
  const executableName = windows ? 'codex.exe' : 'codex';
  // The same executable handles ChatGPT and relay accounts. A system CLI
  // or a remembered download must not silently override the shipped one.
  if (resources) {
    // Development builds can coexist with an older, still-running workbench.
    for (const folder of [developmentBundle, '']) {
      const file = path.join(resources, 'codex-cli', folder, 'bin', executableName);
      try {
        const { stdout } = await execute(file, ['--version'], { windowsHide: true, timeout: 5000 });
        if (stdout.trim() === 'codex-cli ' + cliVersion) return { file, version: cliVersion, bundled: true };
      } catch {}
    }
  }
  const managed = path.join(runtime, 'codex-' + cliVersion);
  // A previously downloaded runtime should not shadow a later user installation.
  const downloaded = configured && path.resolve(configured).startsWith(managed);
  const candidates = [!downloaded && configured, process.env.CODEX_CLI_PATH, process.env.CODEX_APP_RUNTIME_CLI_PATH];
  if (windows && process.env.LOCALAPPDATA) {
    const bin = path.join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
    const installs = (await fs.readdir(bin, { withFileTypes: true }).catch(() => []))
      .filter(entry => entry.isDirectory()).map(entry => path.join(bin, entry.name, executableName));
    const versions = await Promise.all(installs.map(async file => ({ file, time: (await fs.stat(file).catch(() => null))?.mtimeMs || 0 })));
    candidates.push(path.join(bin, executableName), ...versions.sort((a, b) => b.time - a.time).map(v => v.file));
  }
  candidates.push(executableName);
  if (process.platform === 'darwin') {
    candidates.push('/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/Applications/Codex.app/Contents/Resources/codex',
      path.join(require('node:os').homedir(), 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex'));
  }
  if (windows) {
    // npm's codex.cmd wrapper is not an executable for execFile/spawn. Locate
    // the native binary in the standard global npm install instead.
    const triple = (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc';
    const npmRoots = [...(process.env.PATH || '').split(path.delimiter).filter(dir => /[\\/]npm$/i.test(dir)),
      process.env.APPDATA && path.join(process.env.APPDATA, 'npm')];
    for (const root of new Set(npmRoots.filter(Boolean))) {
      const pkg = path.join(root, 'node_modules', '@openai', 'codex');
      for (const base of [path.join(pkg, 'node_modules', '@openai', 'codex-win32-' + process.arch), pkg]) {
        candidates.push(path.join(base, 'vendor', triple, 'bin', executableName),
          path.join(base, 'vendor', triple, 'codex', executableName));
      }
    }
    candidates.push(downloaded && configured, await findExecutable(managed));
  }
  for (const file of new Set(candidates.filter(Boolean))) {
    try {
      const { stdout } = await execute(file, ['--version'], { windowsHide: true, timeout: 5000 });
      if (stdout.trim().startsWith('codex-cli ')) return { file, version: stdout.trim().split(' ')[1] };
    } catch {}
  }
  return null;
}

async function installCli(runtime, progress) {
  const hash = windowsPackages[process.arch];
  if (process.platform !== 'win32' || !hash) throw new Error('自动安装支持 Windows x64 和 ARM64。');
  let temporary;
  try {
    await fs.mkdir(runtime, { recursive: true });
    temporary = await fs.mkdtemp(path.join(runtime, 'download-'));
    const digest = createHash('sha512');
    let bytes = 0;
    let reported = 0;
    const archive = path.join(temporary, 'codex.tgz');
    progress({ phase: 'download' });
    try {
      const response = await fetch(
        'https://registry.npmjs.org/@openai/codex/-/codex-' + cliVersion + '-win32-' + process.arch + '.tgz',
        { signal: AbortSignal.timeout(600000) },
      );
      if (!response.ok || !response.body) throw new Error('下载请求失败。');
      const total = Number(response.headers.get('content-length'));
      await pipeline(Readable.fromWeb(response.body), new Transform({
        transform(chunk, _encoding, done) {
          digest.update(chunk);
          bytes += chunk.length;
          if (bytes - reported >= 1024 * 1024) {
            progress({ phase: 'download', bytes, total });
            reported = bytes;
          }
          done(null, chunk);
        },
      }), createWriteStream(archive));
    } catch (error) {
      if (['ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
      throw new Error('无法下载 Codex。请检查网络是否能访问官方 npm 下载源，再点击重试。');
    }
    progress({ phase: 'install' });
    if (digest.digest('base64') !== hash) throw new Error('Codex 安装包校验失败，请重新下载。');
    const extracted = path.join(temporary, 'extracted');
    await fs.mkdir(extracted);
    await execute('tar.exe', ['-xf', archive, '-C', extracted], { timeout: 240000, windowsHide: true });
    const executable = await findExecutable(extracted);
    if (!executable) throw new Error('发行包缺少 codex.exe。');
    const { stdout } = await execute(executable, ['--version'], { timeout: 15000, windowsHide: true });
    if (stdout.trim() !== 'codex-cli ' + cliVersion) throw new Error('Codex 版本校验失败。');
    let destination = path.join(runtime, 'codex-' + cliVersion);
    try {
      await fs.rename(extracted, destination);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
      destination += '-' + randomUUID();
      await fs.rename(extracted, destination);
    }
    return { file: path.join(destination, path.relative(extracted, executable)), version: cliVersion };
  } catch (error) {
    if (error.code === 'ENOSPC') throw new Error('磁盘空间不足。请释放空间后重试。');
    if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) {
      throw new Error('无法写入应用数据目录。请检查文件夹权限后重试。');
    }
    if (error.path === 'tar.exe') throw new Error('Windows 无法解包 Codex。请检查系统是否提供 tar.exe 后重试。');
    if (error.code || error.killed) throw new Error('Windows 无法安装或启动 Codex，请重试。');
    throw error;
  } finally {
    if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}

class Codex extends EventEmitter {
  constructor(file, cwd, prefix = [], env = process.env) {
    super();
    this.cwd = cwd;
    this.home = env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex');
    this.loadModels = async () => {
      const { stdout } = await execute(file, [...prefix, 'debug', 'models'], {
        cwd, env, windowsHide: true, timeout: 12000, maxBuffer: 8 * 1024 * 1024,
      });
      return JSON.parse(stdout).models;
    };
    this.pending = new Map();
    this.sequence = 0;
    this.child = spawn(file, [...prefix, 'app-server', '--listen', 'stdio://'], {
      cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.child.on('error', error => this.disconnect(error));
    this.child.stdin.on('error', error => this.disconnect(error));
    this.child.on('exit', code => this.disconnect(new Error('Codex 已退出 (' + code + ')')));
    const lines = createInterface({ input: this.child.stdout });
    lines.on('line', line => this.receive(line));
    this.ready = this.request('initialize', {
      clientInfo: { name, title: productName, version },
      capabilities: { experimentalApi: true, requestAttestation: false },
    }).then(() => this.send({ method: 'initialized' }));
  }

  send(message) {
    if (this.closed) throw this.closed;
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  request(method, params, timeout = 30000) {
    if (this.closed) return Promise.reject(this.closed);
    if ((method === 'thread/start' || method === 'thread/resume') && this.catalogPath) {
      params = { ...params, config: { ...params.config, model_catalog_json: this.catalogPath } };
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex 请求超时 (' + method + ')'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  receive(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && Object.hasOwn(message, 'id')) {
      this.respond(message).catch(error => this.disconnect(error));
      return;
    }
    if (message.method) {
      this.emit('notification', message.method, message.params ?? {});
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) pending.reject(Object.assign(new Error(message.error.message), { rpc: message.error }));
    else pending.resolve(message.result);
  }

  async respond({ id, method, params }) {
    if (method !== 'item/tool/call' || !this.callTool) {
      this.send({ id, error: { code: -32601, message: 'Interactive tool unavailable in Inkframe' } });
      return;
    }
    let result;
    try { result = await this.callTool(params); }
    catch (error) {
      result = { success: false, contentItems: [{ type: 'inputText', text: error.message }] };
    }
    if (!this.closed) this.send({ id, result });
  }

  disconnect(error) {
    if (this.closed) return;
    this.closed = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.emit('disconnect', error);
  }

  // Unlike model/list, debug models asks the CLI to refresh its catalog.
  // Use only for a local connection, never for a relay with a separate home.
  async refreshModels() {
    const models = (await this.loadModels())
      .filter(item => item.visibility === 'list' && typeof item.slug === 'string' && item.slug)
      .map(item => ({ id: item.slug, name: item.display_name || item.slug,
        image: !item.input_modalities || item.input_modalities.includes('image'),
        efforts: item.supported_reasoning_levels?.map(level => level.effort).filter(Boolean),
      }));
    if (!models.length) throw new Error('Codex 没有返回可用模型。');
    return models;
  }

  async models() {
    let cursor = null;
    const models = new Map();
    do {
      const page = await this.request('model/list', { cursor, limit: 50, includeHidden: false });
      for (const model of page.data) {
        if (model.hidden || !model.model) continue;
        models.set(model.model, {
          id: model.model,
          name: model.displayName || model.model,
          default: model.isDefault === true,
          image: !model.inputModalities || model.inputModalities.includes('image'),
          ...(Array.isArray(model.supportedReasoningEfforts) && {
            efforts: model.supportedReasoningEfforts.map(option => option.reasoningEffort).filter(Boolean),
          }),
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    const list = [...models.values()];
    if (list.some(m => isAstra63(m.id) && (!m.image || fixAstra(m).efforts !== m.efforts))) {
      this.catalogPath = await imageCatalog(this.cwd, this.home, this.loadModels).catch(() => null);
    } else this.catalogPath = null;
    return list.map(fixAstra);
  }

  stop() {
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.kill();
  }
}

module.exports = { Codex, installCli, locateCli, fixAstra, isAstra63, cliVersion, windowsPackages, developmentBundle };
