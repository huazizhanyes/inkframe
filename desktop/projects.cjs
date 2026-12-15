const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createHash, randomUUID } = require('node:crypto');
const { checkImageSize } = require('./image-size.cjs');
const { isDrawable, rasterize } = require('./drawing-render.cjs');
const { createStaticFla } = require('./fla.cjs');
const { readSvg, previewSvg, layerDetails, selectLayers, exportDetails, svgExport, animateSvg, editLayers, checkLayerEdit, checkReferenceRepair, checkSkinBase } = require('./svg.cjs');

const { angles } = require('./drawing-plan.cjs');
const skills = {
  auto: null,
  head: 'layered-svg-head',
  faithful: 'layered-svg-faithful',
  expression: 'layered-svg-redraw',
  scene: 'layered-svg-scene',
  prop: 'layered-svg-prop',
  character: 'layered-svg-character',
};
const referenceLimit = 15 * 1024 * 1024;
const projectIdPattern = /^[\da-f-]{36}$/;
const trashEntryPattern = /^(\d{13})_([\da-f-]{36})$/;

function projectName(name) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('请输入项目名称。');
  return name.trim().slice(0, 60);
}

async function changeTrash(action, message) {
  try { return await action(); }
  catch (error) {
    if (['EACCES', 'EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error.code)) {
      throw new Error(message + '（' + error.code + '）。请关闭正在使用项目文件的程序，确认项目文件夹可写后重试。', { cause: error });
    }
    throw error;
  }
}

function artworkView(svg, info = svg ? readSvg(svg) : null) {
  const layers = info?.layers ?? [];
  if (info) {
    const groups = new Map(Array.from(info.root.childNodes)
      .filter(node => node.nodeType === 1 && node.localName === 'g')
      .map(node => [node.getAttribute('id'), node]));
    for (const layer of layers) layer.children = layerDetails(groups.get(layer.id), layer.id);
  }
  return { svg, layers, viewBox: info?.viewBox ?? null, preview: info && previewSvg(info),
    exportDetails: info && exportDetails(info) };
}

async function checkDrawable(info) {
  let visible;
  try {
    visible = await isDrawable(info, 512);
  } catch (cause) {
    throw new Error('SVG 渲染失败，无法保存成品。', { cause });
  }
  if (!visible) throw new Error('SVG 渲染结果为空白，无法保存成品。');
}

async function writeJson(file, data) {
  const staged = file + '.' + randomUUID() + '.tmp';
  await fs.writeFile(staged, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(staged, file);
}

async function fileInfo(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

class Projects {
  constructor(folder, resources, decodeImage) {
    this.folder = folder;
    this.resources = resources;
    this.decodeImage = decodeImage;
    this.workspaceRoot = path.join(folder, '.inkframe-work');
    this.thumbnails = new Map();
  }

  directory(id) {
    if (!projectIdPattern.test(id)) throw new Error('项目 ID 无效。');
    return path.join(this.folder, id);
  }

  workspaceDirectory(id) {
    if (!projectIdPattern.test(id)) throw new Error('项目 ID 无效。');
    return path.join(this.workspaceRoot, id);
  }

  async drawingWorkspace(id, work) {
    if (!/^turn-[\w-]+$/.test(work ?? '')) return null;
    for (const parent of [this.workspaceDirectory(id), path.join(this.directory(id), 'work')]) {
      const candidate = path.join(parent, work);
      const stat = await fs.lstat(candidate).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (stat?.isDirectory()) return candidate;
    }
    return null;
  }

  async list() {
    await fs.mkdir(this.folder, { recursive: true });
    const entries = await fs.readdir(this.folder, { withFileTypes: true });
    const projects = await Promise.all(entries.filter(item => item.isDirectory() && projectIdPattern.test(item.name))
      .map(item => this.get(item.name).catch(() => null)));
    return projects.filter(Boolean).sort((a, b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id));
  }

  async get(id) {
    const folder = this.directory(id);
    const project = JSON.parse(await fs.readFile(path.join(folder, 'project.json'), 'utf8'));
    if (!project.created) project.created = await this.legacyCreationTime(folder, project);
    return project;
  }

  async legacyCreationTime(folder, project) {
    const birth = (await fs.stat(folder)).birthtimeMs;
    const recorded = [project.updated, ...project.versions.map(version => version.date)]
      .map(value => Date.parse(value)).filter(Number.isFinite);
    if (birth > 0) recorded.push(birth);
    return new Date(recorded.length ? Math.min(...recorded) : 0).toISOString();
  }

  async trashFolder() {
    const folder = path.join(this.folder, '.inkframe-trash');
    await fs.mkdir(folder, { recursive: true });
    if (!(await fs.lstat(folder)).isDirectory()) throw new Error('回收站目录无效。');
    return folder;
  }

  async moveToTrash(id) {
    await changeTrash(async () => {
      const source = this.directory(id);
      if (!(await fs.lstat(source)).isDirectory()) throw new Error('项目目录无效。');
      const metadata = path.join(source, 'project.json');
      const project = JSON.parse(await fs.readFile(metadata, 'utf8'));
      if (!project.created) {
        project.created = await this.legacyCreationTime(source, project);
        await writeJson(metadata, project);
      }
      const folder = await this.trashFolder();
      const target = path.join(folder, Date.now() + '_' + id);
      for (let retry = 0; ; retry++) {
        try { await fs.rename(source, target); break; }
        catch (error) {
          if (retry === 3 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) {
            console.warn('project-trash', { id, step: 'rename', code: error.code });
            throw error;
          }
          await delay(120 * (retry + 1));
        }
      }
    }, '项目移入回收站失败');
  }

  async listTrash() {
    const folder = await this.trashFolder();
    const entries = await fs.readdir(folder, { withFileTypes: true });
    return Promise.all(entries.filter(entry => entry.isDirectory() && trashEntryPattern.test(entry.name))
      .sort((a, b) => b.name.localeCompare(a.name)).map(async entry => {
        const [date, id] = entry.name.split('_');
        const item = await fs.readFile(path.join(folder, entry.name, 'project.json'), 'utf8')
          .then(JSON.parse).catch(() => null);
        return { id, key: entry.name, deletedAt: Number(date), name: item?.name || '未命名项目',
          versionCount: item?.versions?.length ?? 0, canRestore: item?.id === id && Array.isArray(item.versions) };
      }));
  }

  async trashEntry(key, id) {
    if (trashEntryPattern.exec(key)?.[2] !== id || !projectIdPattern.test(id)) throw new Error('回收站项目无效。');
    const entry = path.join(await this.trashFolder(), key);
    if (!(await fs.lstat(entry)).isDirectory()) throw new Error('回收站项目目录无效。');
    return entry;
  }

  async restoreTrash(key, id) {
    const entry = await this.trashEntry(key, id);
    const project = JSON.parse(await fs.readFile(path.join(entry, 'project.json'), 'utf8'));
    if (project?.id !== id || !Array.isArray(project.versions)) throw new Error('项目记录损坏，无法还原。');
    const target = this.directory(id);
    const exists = await fs.lstat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (exists) throw new Error('项目库中已有同 ID 的项目。请先处理现有项目再还原。');
    if (!project.created) project.created = await this.legacyCreationTime(entry, project);
    await fs.rename(entry, target);
    return project;
  }

  async deleteTrash(key, id) {
    await changeTrash(async () => {
      await fs.rm(await this.trashEntry(key, id), { recursive: true, maxRetries: 2 });
    }, '永久删除未完成');
    try {
      const active = await fs.lstat(this.directory(id)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (active || (await this.listTrash()).some(item => item.id === id)) return;
      if (!(await fs.lstat(this.workspaceRoot)).isDirectory()) return;
      await fs.rm(this.workspaceDirectory(id), { recursive: true, force: true, maxRetries: 2 });
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('drawing-work-cleanup', { id, code: error.code });
    }
  }

  async save(project) {
    project.created ??= await this.legacyCreationTime(this.directory(project.id), project);
    project.updated = new Date().toISOString();
    await writeJson(path.join(this.directory(project.id), 'project.json'), project);
    return project;
  }

  async copyProjectsTo(folder) {
    const projects = await this.list();
    for (const { id } of projects) {
      const exists = await fs.lstat(path.join(folder, id)).then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
      if (exists) throw new Error('该目录已有同一项目。请选择「仅切换」或使用其他目录。');
    }
    const staging = await fs.mkdtemp(path.join(folder, '.inkframe-migration-'));
    const copied = [];
    try {
      const options = {
        recursive: true, force: false, errorOnExist: true,
        filter: async source => {
          if ((await fs.lstat(source)).isSymbolicLink()) throw new Error('项目中存在链接文件，无法复制项目。');
          return true;
        },
      };
      for (const { id, drawingRetry } of projects) {
        const target = path.join(staging, id);
        await fs.cp(this.directory(id), target, options);
        const work = await this.drawingWorkspace(id, drawingRetry?.work);
        if (work && path.dirname(work) === this.workspaceDirectory(id)) {
          // Include the in-progress files in the copy so it can recover independently.
          const destination = path.join(target, 'work', path.basename(work));
          await fs.mkdir(path.dirname(destination), { recursive: true });
          await fs.cp(work, destination, options);
        }
      }
      for (const { id } of projects) {
        const target = path.join(folder, id);
        await fs.rename(path.join(staging, id), target);
        copied.push(target);
      }
    } catch (error) {
      for (const target of copied) await fs.rm(target, { recursive: true, force: true });
      throw error;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
    return copied;
  }

  async create(type, name, reference) {
    if (!Object.hasOwn(skills, type)) throw new Error('项目类型无效。');
    const project = { id: randomUUID(), type, name: projectName(name), versions: [], reference: null, created: new Date().toISOString() };
    const folder = this.directory(project.id);
    await fs.mkdir(folder, { recursive: true });
    try {
      if (reference) return await this.importReferenceData(project, reference.data, reference.name);
      return await this.save(project);
    } catch (error) {
      await fs.rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  async rename(project, name) {
    const next = projectName(name);
    return next === project.name ? project : this.save({ ...project, name: next });
  }

  async importReference(project, file) {
    const info = await fs.stat(file);
    if (!info.isFile() || !info.size) throw new Error('请选择有效的图片文件。');
    if (info.size > referenceLimit) throw new Error('参考图超过 15 MB。');
    return this.importReferenceData(project, await fs.readFile(file), path.basename(file));
  }

  async importReferenceData(project, data, name) {
    if (!data.length) throw new Error('请选择有效的图片文件。');
    if (data.length > referenceLimit) throw new Error('参考图超过 15 MB。');
    const format = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? ['.png', 'image/png']
      : data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? ['.jpg', 'image/jpeg']
      : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP' ? ['.webp', 'image/webp']
      : null;
    if (!format) throw new Error('请选择 PNG、JPEG 或 WebP 参考图。');
    const [extension, mime] = format;
    checkImageSize(data);
    if (this.decodeImage && !await this.decodeImage(data.toString('base64'), mime)) {
      throw new Error('参考图无法解码，请检查图片是否完整。');
    }
    const reference = { file: randomUUID() + extension, name, mime };
    if (project.versions[0]) reference.importedAtVersion = project.versions[0].id;
    const folder = path.join(this.directory(project.id), 'references');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, reference.file), data);
    for (const version of project.versions) {
      if (!Object.hasOwn(version, 'reference')) version.reference = project.reference;
    }
    project.reference = reference;
    delete project.drawingPlan;
    return this.save(project);
  }

  referencePath(project, reference) {
    return path.join(this.directory(project.id), 'references', reference.file);
  }

  versionPath(project, version) {
    return path.join(this.directory(project.id), 'versions', version.id, 'result.svg');
  }

  historyFolder(id, groupId) {
    if (!projectIdPattern.test(groupId)) throw new Error('绘制记录无效。');
    return path.join(this.directory(id), 'history', groupId);
  }

  async drawingHistory(id) {
    const folder = path.join(this.directory(id), 'history');
    const names = await fs.readdir(folder).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return Promise.all(names.filter(name => projectIdPattern.test(name)).map(async name => {
      try {
        const group = JSON.parse(await fs.readFile(path.join(folder, name, 'record.json'), 'utf8'));
        if (group.id === name) return group;
      }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    })).then(groups => groups.filter(Boolean));
  }

  async nextVersionNumber(project) {
    const groups = await this.drawingHistory(project.id);
    return Math.max(0, ...project.versions.map(v => v.number), ...groups.map(g => g.number)) + 1;
  }

  async historyStorage(project, selection) {
    const { id, versions, drawingRetry } = project;
    const root = this.directory(id);
    const result = { total: 0, groups: [], freed: 0 };
    const cleanup = [];
    if (!(await fileInfo(root))?.isDirectory() || !(await fileInfo(path.join(root, 'history')))?.isDirectory()) return result;
    const hasVersions = (await fileInfo(path.join(root, 'versions')))?.isDirectory();
    const completed = new Map(versions.filter(v => v.historyId && projectIdPattern.test(v.id)).map(v => [v.historyId, v]));
    for (const group of await this.drawingHistory(id)) {
      const folder = this.historyFolder(id, group.id);
      const record = path.join(folder, 'record.json');
      if (!(await fileInfo(folder))?.isDirectory() || !(await fileInfo(record))?.isFile()) continue;
      const files = new Map();
      let bytes = 0;
      for (const { hash } of group.steps) {
        if (!/^[a-f0-9]{64}$/.test(hash) || files.has(hash)) continue;
        const file = path.join(folder, hash + '.svg');
        const info = await fileInfo(file);
        if (!info?.isFile()) continue;
        bytes += info.size;
        files.set(hash, file);
      }
      result.total += bytes;
      const version = completed.get(group.id);
      if (!bytes || !hasVersions || !version?.svgHash || drawingRetry?.historyId === group.id) continue;
      const final = this.versionPath(project, version);
      if (!(await fileInfo(path.dirname(final)))?.isDirectory() || !(await fileInfo(final))?.isFile()) continue;
      result.groups.push({ id: group.id, number: version.number, count: files.size, bytes,
        label: group.prompt || version.label || '首次绘制' });
      if (!selection?.has(group.id)) continue;
      if (createHash('sha256').update(await this.readArtwork(final, true)).digest('hex') !== version.svgHash) {
        throw new Error(`V${version.number} 成品内容已变化，已停止清理。`);
      }
      cleanup.push({ group, record, version, files, bytes });
    }
    if (selection && cleanup.length !== selection.size) throw new Error('历史记录已变化，请重新打开后选择。');
    for (const { group, record, version, files, bytes } of cleanup) {
      const removed = new Set();
      try {
        for (const [hash, file] of files) {
          await fs.unlink(file);
          removed.add(hash);
        }
      } finally {
        // Preserve the final step's review/model metadata. Its SVG is in versions/.
        const steps = group.steps.filter(step => step.hash === version.svgHash || !removed.has(step.hash));
        if (steps.length !== group.steps.length) await writeJson(record, { ...group, steps });
      }
      result.freed += bytes;
    }
    result.groups.sort((a, b) => b.number - a.number);
    return result;
  }

  async openHistory(project, groupId, parent, prompt, model) {
    const folder = this.historyFolder(project.id, groupId);
    try { return JSON.parse(await fs.readFile(path.join(folder, 'record.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const group = { id: groupId, number: await this.nextVersionNumber(project), parent, prompt, model,
      date: new Date().toISOString(), steps: [] };
    await fs.mkdir(folder, { recursive: true });
    await writeJson(path.join(folder, 'record.json'), group);
    return group;
  }

  async changeHistoryModel(id, group, model) {
    // Older records only stored a model on the group. Preserve the attribution of existing drafts.
    const steps = group.steps.map(step => ({ ...step, model: step.model ?? group.model }));
    const next = { ...group, model, steps };
    await writeJson(path.join(this.historyFolder(id, group.id), 'record.json'), next);
    return next;
  }

  async saveHistoryStep(id, group, svg, hash, review) {
    const folder = this.historyFolder(id, group.id);
    const steps = group.steps.slice();
    let index = steps.findIndex(step => step.hash === hash);
    if (index < 0) {
      readSvg(svg);
      const file = path.join(folder, hash + '.svg');
      const staged = file + '.' + randomUUID() + '.tmp';
      await fs.writeFile(staged, svg, 'utf8');
      await fs.rename(staged, file);
      index = steps.length;
      steps.push({ hash, model: group.model, date: new Date().toISOString(), label: index === 0 ? '初稿' : index === 1 ? '完善草稿' : '修订稿 ' + (index - 1) });
    } else if (!review) return group;
    if (review) steps[index] = { ...steps[index], reviews: [...(steps[index].reviews ?? []), review] };
    const next = { ...group, steps };
    await writeJson(path.join(folder, 'record.json'), next);
    return next;
  }

  async historyArtwork(id, groupId, hash) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('找不到这份稿件。');
    const folder = this.historyFolder(id, groupId);
    const group = JSON.parse(await fs.readFile(path.join(folder, 'record.json'), 'utf8'));
    const index = group.steps.findIndex(step => step.hash === hash);
    if (index < 0) throw new Error('找不到这份稿件。');
    const svg = await this.readArtwork(path.join(folder, hash + '.svg'), true);
    return { svg, suffix: '-V' + group.number + '-' + String(index + 1).padStart(2, '0') + '-' + group.steps[index].label };
  }

  referenceFor(project, version) {
    if (!version || project.versions[0]?.id === version.id && project.reference?.importedAtVersion === version.id) {
      return project.reference;
    }
    return Object.hasOwn(version, 'reference') ? version.reference : project.reference;
  }

  async setFinal(project, id) {
    if (!project.versions.some(version => version.id === id)) throw new Error('找不到要定稿的版本。');
    project.finalVersion = project.finalVersion === id ? null : id;
    return this.save(project);
  }

  async rememberThread(project, thread) {
    if (project.drawingThread && project.drawingThread.id !== thread.id) throw new Error('项目已绑定另一条 Codex 会话。');
    const next = { ...project, drawingThread: thread };
    await this.save(next);
    return Object.assign(project, next);
  }

  async saveDrawingRetry(project, retry) {
    const next = { ...project };
    if (retry) next.drawingRetry = retry;
    else delete next.drawingRetry;
    await this.save(next);
    if (!retry) delete project.drawingRetry;
    return Object.assign(project, next);
  }

  async snapshot(project, source, details, layer, startedAt) {
    const svg = await this.readArtwork(source, !!details.historyId);
    return this.saveArtwork(project, svg, details, layer, startedAt);
  }

  async readArtwork(source, preserve = false) {
    const info = await fs.lstat(source);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error('请输出 8 MB 以内的 SVG 文件。');
    const svg = await fs.readFile(source, 'utf8');
    return preserve ? svg : svg.replace(/^\uFEFF/, '');
  }

  async validateArtworkStructure(project, svg, parent, layer, generated) {
    const result = readSvg(svg);
    if (layer) {
      const base = project.versions.find(version => version.id === parent);
      if (!base) throw new Error('找不到局部修改的原始版本。');
      const original = readSvg(await fs.readFile(this.versionPath(project, base), 'utf8'));
      checkLayerEdit(original, result, layer);
    }
    if (generated && project.type === 'expression' && (!layer || layer === 'skin-base')) checkSkinBase(result);
    return result;
  }

  async validateArtwork(project, svg, parent, layer, generated) {
    const result = await this.validateArtworkStructure(project, svg, parent, layer, generated);
    await checkDrawable(result);
    if (this.decodeImage && !await this.decodeImage(Buffer.from(previewSvg(result) ?? svg).toString('base64'), 'image/svg+xml')) {
      throw new Error('成品无法在画布中解码，未保存新版本。');
    }
    return result;
  }

  async saveArtwork(project, svg, details, layer, startedAt, comparison) {
    const { layers } = await this.validateArtwork(project, svg, details.parent, layer, startedAt !== undefined);
    const version = { id: randomUUID(), number: details.number ?? await this.nextVersionNumber(project), date: new Date().toISOString(), ...details };
    if (version.historyId) version.svgHash = createHash('sha256').update(svg).digest('hex');
    const file = this.versionPath(project, version);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await Promise.all([
      fs.writeFile(file, svg, 'utf8'),
      writeJson(path.join(path.dirname(file), 'layers.json'), layers),
      comparison && fs.writeFile(path.join(path.dirname(file), 'comparison.png'), comparison),
    ]);
    if (startedAt !== undefined) version.elapsedMs = Math.max(0, Date.now() - startedAt);
    if (version.phaseMs) {
      const earlier = Object.values(version.phaseMs).reduce((total, ms) => total + ms, 0);
      version.phaseMs = { ...version.phaseMs, validating: Math.max(0, version.elapsedMs - earlier) };
    }
    const saved = { ...project, versions: [version, ...project.versions] };
    if (startedAt !== undefined) delete saved.drawingRetry;
    await this.save(saved);
    if (startedAt !== undefined) delete project.drawingRetry;
    return Object.assign(project, saved);
  }

  async editArtwork(project, versionId, edits, save) {
    const version = project.versions[0];
    if (!version || version.id !== versionId) throw new Error('当前作品已有新版本，请重新打开最新版本。');
    const source = await fs.readFile(this.versionPath(project, version), 'utf8');
    const svg = editLayers(source, edits, project.type === 'expression');
    if (save) {
      if (!edits.length || svg === source) return project;
      return this.saveArtwork(project, svg, {
        label: '图层编辑', model: null, parent: version.id, reference: this.referenceFor(project, version),
      });
    }
    const info = readSvg(svg);
    if (edits.length && edits.at(-1).type === 'delete') await checkDrawable(info);
    return artworkView(svg, info);
  }

  async thumbnail(project, versionId) {
    const version = project.versions.find(item => item.id === versionId);
    if (!version || !projectIdPattern.test(version.id)) return null;
    const source = this.versionPath(project, version);
    if (!this.thumbnails.has(source)) {
      this.thumbnails.set(source, this.cachedThumbnail(source).finally(() => this.thumbnails.delete(source)));
    }
    return this.thumbnails.get(source);
  }

  async cachedThumbnail(source) {
    const info = await fs.stat(source, { bigint: true });
    const stamp = `${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    const cache = path.join(path.dirname(source), 'thumbnail-128-v1.json');
    const stored = await fs.readFile(cache, 'utf8').then(JSON.parse).catch(() => null);
    const digest = data => createHash('sha256').update(data).digest('hex');
    let data = stored?.data;
    if (stored?.stamp !== stamp || typeof data !== 'string' || !data.startsWith('iVBORw0KGgo') || digest(data) !== stored.hash) {
      const svg = await this.readArtwork(source);
      data = (await rasterize(readSvg(svg), 128)).toString('base64');
      // A read-only project must still be viewable.
      await writeJson(cache, { stamp, data, hash: digest(data) }).catch(() => {});
    }
    return 'data:image/png;base64,' + data;
  }

  async view(project, versionId) {
    const version = project.versions.find(item => item.id === versionId);
    const image = this.referenceFor(project, version);
    const [reference, svg, comparison] = await Promise.all([
      image ? fs.readFile(this.referencePath(project, image)).then(data =>
        'data:' + image.mime + ';base64,' + data.toString('base64')) : null,
      version ? fs.readFile(this.versionPath(project, version), 'utf8') : null,
      version?.review ? fs.readFile(path.join(path.dirname(this.versionPath(project, version)), 'comparison.png'))
        .then(data => 'data:image/png;base64,' + data.toString('base64')).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        }) : null,
    ]);
    return { reference, referenceName: image?.name, comparison, comparisonVersion: comparison ? version.id : null, ...artworkView(svg) };
  }

  async originalArtwork(project, versionId) {
    const version = project.versions.find(item => item.id === versionId);
    if (!version) throw new Error('找不到要保存的绘制版本。');
    return fs.readFile(this.versionPath(project, version));
  }

  async recoveryArtwork(project) {
    const retry = project.drawingRetry;
    if (!retry) return null;
    const work = await this.drawingWorkspace(project.id, retry.work).catch(() => null);
    const sources = [
      work && path.join(work, 'visible.svg'),
      ...[retry.visible, retry.candidate].filter(name => /^turn-[\w-]+\.svg$/.test(name))
        .map(name => path.join(this.directory(project.id), 'recovery', name)),
    ];
    for (const source of sources.filter(Boolean)) {
      try {
        const svg = await this.readArtwork(source, true);
        return { svg, preview: previewSvg(readSvg(svg)) ?? svg };
      } catch { /* An older recovery record can point to an unavailable draft. */ }
    }
    if (retry.historyId) {
      const groups = await this.drawingHistory(project.id);
      const latest = groups.find(group => group.id === retry.historyId)?.steps.at(-1);
      if (latest) {
        const { svg } = await this.historyArtwork(project.id, retry.historyId, latest.hash);
        return { svg, preview: previewSvg(readSvg(svg)) ?? svg };
      }
    }
    return null;
  }

  async verifyRepair(project, svg, versionId, repair) {
    const source = readSvg((await this.originalArtwork(project, versionId)).toString('utf8'));
    checkReferenceRepair(source, readSvg(svg), repair.reference);
    this.exportArtwork(project, svg, repair.layer, repair.format, repair.fixedSize);
  }

  exportArtwork(project, svg, layer, format, fixedSize, target) {
    const info = readSvg(svg);
    const { root, layers } = info;
    if (layer && !layers.some(item => item.id === layer)) throw new Error('该图层不在当前版本中。');
    let data;
    if (format === 'fla') data = createStaticFla(info, project.name, path.basename(target, '.fla'));
    else if (format === 'animate-svg') data = animateSvg(info, layer, fixedSize);
    else if (fixedSize !== undefined) data = svgExport(info, layer, fixedSize);
    else data = layer ? selectLayers(root, new Set([layer])) : svg;
    return data;
  }

  async export(project, versionId, target, layer, format = 'svg', fixedSize) {
    const svg = (await this.originalArtwork(project, versionId)).toString('utf8');
    const data = this.exportArtwork(project, svg, layer, format, fixedSize, target);
    await fs.writeFile(target, data);
  }

  async stage(project, versionId, { includeReference = true, savedReference } = {}) {
    const base = project.versions.find(item => item.id === versionId);
    if (!base && (versionId || project.versions.length)) throw new Error('找不到要修改的版本。');
    const parent = this.workspaceDirectory(project.id);
    await fs.mkdir(this.workspaceRoot, { recursive: true });
    if (!(await fs.lstat(this.workspaceRoot)).isDirectory()) throw new Error('绘制工作目录无效。');
    await fs.mkdir(parent, { recursive: true });
    if (!(await fs.lstat(parent)).isDirectory()) throw new Error('绘制工作目录无效。');
    const cwd = await fs.mkdtemp(path.join(parent, 'turn-'));
    try {
      const name = skills[project.type];
      if (!name) throw new Error('请先识别或选择首稿类型。');
      const skillFolder = path.join(cwd, '.agents', 'skills', name);
      const source = path.join(this.resources, 'skills', name);
      if (project.type === 'character') {
        await fs.mkdir(skillFolder, { recursive: true });
        await fs.copyFile(path.join(source, 'SKILL.md'), path.join(skillFolder, 'SKILL.md'));
      } else await fs.cp(source, skillFolder, { recursive: true });
      if (base) await fs.copyFile(this.versionPath(project, base), path.join(cwd, 'base.svg'));
      const image = includeReference ? (savedReference === undefined ? this.referenceFor(project, base) : savedReference) : null;
      let reference = null;
      if (image) {
        reference = path.join(cwd, 'reference' + path.extname(image.file));
        await fs.copyFile(this.referencePath(project, image), reference);
      }
      const plan = image && project.drawingPlan?.file === image.file ? project.drawingPlan : null;
      let sheet = null;
      if (!base && project.type === 'character' && angles.includes(plan?.angle) && plan.angle !== 'other') {
        sheet = path.join(cwd, 'construction.png');
        await fs.copyFile(path.join(this.resources, 'character-views', plan.angle + '.png'), sheet);
      }
      return { cwd, name, sheet, plan, skillPath: path.join(skillFolder, 'SKILL.md'), reference, image, base };
    } catch (error) {
      await fs.rm(cwd, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async demo() {
    const projects = await this.list();
    const matching = projects.find(project => project.demo);
    if (matching) return matching;
    const project = await this.create('expression', '橘子微笑');
    await this.importReference(project, path.join(this.resources, 'demo', 'orange-reference.png'));
    project.demo = true;
    return this.snapshot(project, path.join(this.resources, 'demo', 'orange.svg'), { label: '内置示例', model: null });
  }
}

module.exports = { Projects, writeJson, referenceLimit };
