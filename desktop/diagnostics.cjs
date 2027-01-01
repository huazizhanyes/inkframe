const { DatabaseSync } = require('node:sqlite');
const os = require('node:os');
const { strToU8, zipSync } = require('fflate');
const { drawingFailure, drawingHttpStatus } = require('./drawing-retry.cjs');

const limit = 200;
const retention = 7 * 86400000;
const actions = {
  startup: '应用启动', renderer: '工作台', drawing: '绘制', 'drawing-plan': '首稿识别',
  run: '提交绘制', continue: '继续绘制', 'repair-export': '修复导出',
  status: '连接检测', redetect: '重新检测', provider: '切换连接', verify: '验证连接',
  login: '登录', 'cancel-login': '取消登录', models: '绘制模型',
  'provider-balance': '查询额度', 'image-models': '生图模型', 'image-config': '生图配置',
  'image-generate': '生图', restore: '高清重绘', upscale: '本地放大', expression: '表情',
  export: '导出作品', 'image-export': '保存图片', 'layer-save': '保存图层',
  'asset-library': '素材库', 'project-folder-pick': '项目迁移', 'update-check': '检查更新',
  'update-download': '下载更新', install: '安装工具', 'pick-cli': '选择绘制程序',
  create: '新建项目', 'create-from-image': '从图片建项目', reference: '导入参考图',
  'project-rename': '重命名项目', 'project-remove': '删除项目', view: '打开项目',
  'version-thumbnail': '加载版本预览', 'layer-preview': '预览图层编辑',
  'drawing-history': '绘制历史', 'history-preview': '打开历史版本', 'history-storage': '读取历史占用',
  'history-clean': '清理绘制历史', 'trash-list': '回收站', 'trash-restore': '恢复项目', 'trash-thumbnail': '回收站预览',
  'trash-delete': '删除项目', 'trash-clear': '清空回收站', 'queue-move': '调整队列',
  stop: '停止绘制', 'project-effort': '项目模型设置',
};
const states = {
  started: '开始', progress: '进行中', completed: '完成', failed: '失败', interrupted: '暂停', cancelled: '取消',
  retrying: '重试', fallback: '转本地', unsupported: '不支持', unavailable: '暂不可用',
  credentials: '未配置', detected: '已检测', ready: '可用', 'missing-cli': '未安装',
  'server-error': '启动失败', invalid: '验证失败', quota: '额度不足',
};
const causes = {
  quota: '额度不足', credentials: '凭据或权限', temporary: '网络或上游异常', timeout: '超时',
  rate: '请求受限', request: '接口或参数', oversize: '请求或上下文过大', storage: '本地读写', other: '其他错误',
  image: '图片无效', resolution: '像素未增加', background: '透明底异常', svg: 'SVG 校验',
  canvas: '画幅偏差过大', vision: '模型无法查看图片',
  duplicateId: 'SVG 标识重复', reference: 'SVG 引用缺失', arguments: '工具参数格式错误',
  unavailable: '渠道不可用', crash: '进程异常', unresponsive: '无响应',
};
const phases = ['queued', 'planning', 'connecting', 'drawing', 'drafting', 'rendering', 'reviewing',
  'checkingRevision', 'verifying', 'validating', 'retrying', 'reconnecting'];
const formats = ['svg', 'animate-svg', 'fla', 'shape-fla', 'psd', 'png'];
const protocols = ['images', 'responses', 'gemini', 'local'];
const transports = ['sse', 'json'];
const echoes = ['unknown', 'same', 'different'];
const providers = ['local', 'recommended', 'custom'];
const errorCodes = ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOENT', 'EBUSY', 'ECONNRESET',
  'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'];
const inList = (list, value) => list.includes(value) ? value : undefined;
const known = (labels, value) => typeof value === 'string' && Object.hasOwn(labels, value) ? value : undefined;
const number = (value, max = 2147483647) => Number.isInteger(value) && value >= 0 && value <= max ? value : undefined;

// Never persist error messages. They may contain request bodies or credentials.
function classify(error) {
  const message = String(error?.message ?? error ?? '').slice(0, 2048);
  const status = error?.status ?? drawingHttpStatus(message);
  const http = status >= 400 ? number(status, 599) : undefined;
  const code = inList(errorCodes, error?.code ?? error?.cause?.code);
  const reason = drawingFailure(message);
  const cause = http === 413 || reason === 'oversize' ? 'oversize'
    : http >= 500 ? 'temporary' : http === 402 || reason === 'quota' ? 'quota'
    : http === 401 || http === 403 ? 'credentials'
    : http === 408 || code === 'ETIMEDOUT' || /超时|timed?\s*out|timeout/i.test(message) ? 'timeout'
    : http === 429 ? 'rate' : http ? 'request'
    : /^(ENOSPC|EACCES|EPERM|EROFS|ENOENT|EBUSY)$/.test(code) ? 'storage'
    : code ? 'temporary' : /像素数没有增加/.test(message) ? 'resolution'
    : /透明区域.*黑底/.test(message) ? 'background'
    : /无法解码|有效的放大图片|图片尺寸/.test(message) ? 'image'
    : /SVG/i.test(message) ? 'svg' : reason;
  return { cause, http, code };
}

// Apply the same allowlist on ingestion and when reading older records.
function sanitize(row) {
  if (!row || !known(actions, row.action) || !known(states, row.state) ||
      !Number.isSafeInteger(row.time) || row.time < 0 || row.time > 8640000000000000) return;
  return { time: row.time, action: row.action, state: row.state, phase: inList(phases, row.phase),
    cause: known(causes, row.cause), http: row.http >= 400 ? number(row.http, 599) : undefined,
    code: inList(errorCodes, row.code),
    run: number(row.run), retries: number(row.retries, 10000), ms: number(row.ms),
    format: inList(formats, row.format), protocol: inList(protocols, row.protocol),
    provider: inList(providers, row.provider), transport: inList(transports, row.transport),
    modelEcho: inList(echoes, row.modelEcho), effortEcho: inList(echoes, row.effortEcho),
    toolCalls: number(row.toolCalls), reasoningItems: number(row.reasoningItems),
    reasoningFallback: row.reasoningFallback === true || undefined, separateImages: row.separateImages === true || undefined,
    streamEvents: number(row.streamEvents), streamDeltas: number(row.streamDeltas),
    streamChars: number(row.streamChars), streamAttempts: number(row.streamAttempts),
    streamSaved: number(row.streamSaved), streamSkipped: number(row.streamSkipped),
    streamRejected: number(row.streamRejected), patchPreviews: number(row.patchPreviews), inputImages: number(row.inputImages),
    toolImages: number(row.toolImages), imageBytes: number(row.imageBytes) };
}

function createDiagnostics(file) {
  let db, insert;
  let events = [];
  function disconnect() {
    try { db?.close(); } catch {}
    db = null;
  }
  try {
    db = new DatabaseSync(file);
    db.exec('CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, time INTEGER, record TEXT)');
    db.prepare('DELETE FROM events WHERE time < ?').run(Date.now() - retention);
    events = db.prepare('SELECT record FROM events ORDER BY id DESC LIMIT ?').all(limit).reverse()
      .map(({ record }) => {
        try { return sanitize(JSON.parse(record)); } catch {}
      }).filter(Boolean);
    db.exec('CREATE TRIGGER IF NOT EXISTS trim_events AFTER INSERT ON events BEGIN ' +
      'DELETE FROM events WHERE id <= NEW.id - ' + limit + ' OR time < NEW.time - ' + retention + '; END');
    insert = db.prepare('INSERT INTO events(time, record) VALUES (?, ?)');
  } catch { disconnect(); }

  function record(action, state, details = {}, error) {
    try {
      const event = sanitize({ ...details, ...(error && classify(error)), action, state, time: Date.now() });
      if (!event) return;
      events.push(event);
      if (events.length > limit) events.shift();
      if (db) insert.run(event.time, JSON.stringify(event));
    } catch { disconnect(); } // Logging must never interrupt a drawing or an export.
  }
  function observe(name, handler) {
    if (!known(actions, name)) return handler;
    return async arg => {
      const start = Date.now();
      const details = { format: arg?.format, protocol: arg?.protocol };
      try {
        const result = await handler(arg);
        details.ms = Date.now() - start;
        if (name === 'status' && result?.state === 'ready') return result;
        if (['verify', 'status', 'provider-balance', 'provider'].includes(name)) {
          record(name, result?.state, { ...details, provider: result?.provider?.kind }, result?.error);
        } else if (['export', 'image-export', 'project-folder-pick'].includes(name)) {
          record(name, result?.reference ? 'failed' : result ? 'completed' : 'cancelled', details, result?.message);
        } else if (name.startsWith('update-')) {
          if (result?.error) record(name, 'failed', details, result.error);
        } else if (!['run', 'continue', 'repair-export', 'image-generate', 'asset-library'].includes(name)) {
          record(name, 'completed', details);
        }
        return result;
      } catch (error) {
        record(name, 'failed', { ...details, ms: Date.now() - start }, error);
        throw error;
      }
    };
  }
  function archive(info) {
    const now = Date.now();
    const history = events.filter(event => event.time >= now - retention && event.time <= now);
    const system = {
      version: /^\d+\.\d+\.\d+(?:-\w+(?:\.\d+)?)?$/.test(info.version) ? info.version : 'unknown',
      packaged: !!info.packaged, platform: process.platform, arch: process.arch,
      electron: process.versions.electron, node: process.versions.node,
      chrome: process.versions.chrome, os: os.release(),
      provider: inList(providers, info.provider), codexDetected: !!info.codexDetected,
      drawing: number(info.drawing), queued: number(info.queued), generating: !!info.generating,
      exporting: !!info.exporting, persistent: !!db,
    };
    const report = { schema: 1, createdAt: new Date(now).toISOString(), system, events: history };
    const lines = [
      '闪帧Ai画师 · 诊断摘要', '导出时间  ' + new Date(now).toLocaleString('zh-CN'),
      '版本  ' + system.version + '  ' + system.platform + ' ' + system.arch + '  Electron ' + system.electron,
      '绘制连接  ' + ({ local: '本机 Codex', recommended: '推荐中转站', custom: '自定义中转站' }[system.provider] || '未知'),
      '绘制中 ' + system.drawing + '   排队 ' + system.queued + '   生图中 ' + Number(system.generating) + '   导出中 ' + Number(system.exporting),
      ...(db ? [] : ['诊断存储不可用，记录可能不完整。']),
      '', '最近记录（本机时间，最新在前）',
      ...history.slice().reverse().map(e => [
        new Date(e.time).toLocaleString('zh-CN'), e.run && '#' + e.run, actions[e.action], e.phase,
        e.protocol, e.format, states[e.state], e.cause && causes[e.cause], e.http && 'HTTP ' + e.http, e.code,
        e.transport?.toUpperCase(), e.streamDeltas != null && '参数增量 ' + e.streamDeltas,
        e.streamSaved != null && '图层预览 ' + (e.streamSaved + (e.patchPreviews ?? 0)) + '/' + e.streamAttempts,
        e.patchPreviews && '其中临时修订 ' + e.patchPreviews,
        e.streamSkipped && '跳过 ' + e.streamSkipped, e.streamRejected && '失败 ' + e.streamRejected,
        e.inputImages != null && '输入图 ' + e.inputImages, e.toolImages != null && '工具截图 ' + e.toolImages,
        e.imageBytes != null && '图片合计 ' + e.imageBytes + ' B',
        e.toolCalls != null && '工具调用 ' + e.toolCalls, e.reasoningItems != null && '带回推理项 ' + e.reasoningItems,
        e.modelEcho === 'different' && '模型回显不同', e.effortEcho === 'different' && '推理强度回显不同',
        e.reasoningFallback && '推理项不兼容', e.separateImages && '工具截图单独附图',
        e.retries && '重试 ' + e.retries + ' 次', e.ms != null && e.ms + ' ms',
      ].filter(Boolean).join('  ')),
    ];
    return Buffer.from(zipSync({
      'summary.txt': strToU8('\uFEFF' + lines.join('\r\n')),
      'report.json': strToU8(JSON.stringify(report, null, 2)),
    }));
  }
  return { record, observe, archive, close: disconnect };
}

module.exports = { createDiagnostics, classify };
