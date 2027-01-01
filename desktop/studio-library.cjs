const { randomUUID } = require('node:crypto');

const categories = ['character', 'head', 'expression', 'prop', 'scene', 'faithful'];

function updateLibrary(state, action) {
  const { folders, marks } = state;
  const { op, folder, keys, value } = action;
  if (folder && !folders.some(item => item.id === folder)) throw new Error('找不到该文件夹。');
  if (op === 'folder-save') {
    const name = String(value || '').trim();
    if (!name || name.length > 40) throw new Error('文件夹名称须为 1 至 40 个字。');
    if (folders.some(item => item.id !== folder && item.name === name)) throw new Error('文件夹已存在。');
    if (folder) folders.find(item => item.id === folder).name = name;
    else folders.push({ id: randomUUID(), name });
  } else if (op === 'folder-delete' && folder) {
    state.folders = folders.filter(item => item.id !== folder);
    for (const mark of Object.values(marks)) if (mark.folder === folder) delete mark.folder;
  } else {
    if (!Array.isArray(keys) || !keys.length || keys.some(key => !/^(image|project):[\w-]{1,100}$/.test(key)))
      throw new Error('请选择有效的素材。');
    for (const key of keys) {
      const mark = marks[key] ??= {};
      if (op === 'favorite' || op === 'refine') mark[op] = !!value;
      else if (op === 'move') mark.folder = folder || '';
      else if (op === 'category' && key.startsWith('image:') && categories.includes(value)) mark.category = value;
      else if (op === 'tags' || op === 'untag') {
        const tags = String(value || '').split(/[\s，,、]+/).filter(Boolean);
        if (!tags.length || tags.some(tag => tag.length > 24)) throw new Error('请填写标签，每个标签最多 24 个字。');
        mark.tags = op === 'tags' ? [...new Set([...(mark.tags || []), ...tags])]
          : (mark.tags || []).filter(tag => !tags.includes(tag));
        if (mark.tags.length > 40) throw new Error('每项素材最多 40 个标签。');
      } else throw new Error('无效的素材操作。');
    }
  }
  return state;
}

function registerLibrary(register, metadata, decode) {
  register('asset-library', async action => {
    // Synchronous read, merge and write in the main process. No project or gallery rewrites.
    const db = await metadata();
    const row = db.prepare("SELECT value FROM metadata WHERE name = 'assets'").get();
    const state = row ? JSON.parse(row.value) : { folders: [], marks: {} };
    if (action) {
      updateLibrary(state, action);
      db.prepare("INSERT OR REPLACE INTO metadata VALUES ('assets', ?)").run(JSON.stringify(state));
    }
    return state;
  });

  register('studio-person', async (action = {}) => {
    const db = await metadata();
    db.exec('CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT, description TEXT, photo BLOB, mime TEXT, thumb TEXT)');
    const { op, id } = action;
    if (op === 'read') {
      const person = db.prepare('SELECT * FROM people WHERE id = ?').get(id);
      if (!person) throw new Error('设定已被移除。');
      const { photo, mime, ...rest } = person;
      return { ...rest, src: photo ? 'data:' + mime + ';base64,' + Buffer.from(photo).toString('base64') : '' };
    }
    if (op === 'remove') db.prepare('DELETE FROM people WHERE id = ?').run(id);
    if (op === 'save') {
      const name = String(action.name || '').trim();
      const description = String(action.description || '').trim();
      if (!name || name.length > 40 || description.length > 1500 || !(description || action.data))
        throw new Error('请填写设定名称，并提供参考图或设定描述。');
      const { bytes, mime, thumb } = action.data ? decode(action.data) : {};
      if (id) {
        const result = db.prepare('UPDATE people SET name=?, description=?, photo=?, mime=?, thumb=? WHERE id=?')
          .run(name, description, bytes ?? null, mime ?? null, thumb ?? null, id);
        if (!result.changes) throw new Error('设定已被移除。');
      } else db.prepare('INSERT INTO people VALUES (?,?,?,?,?,?)')
        .run(randomUUID(), name, description, bytes ?? null, mime ?? null, thumb ?? null);
    }
    const people = db.prepare('SELECT id, name, description, thumb FROM people ORDER BY rowid DESC').all();
    // Upgrade old JPEG previews without loading every person's full photo together.
    for (const person of people) {
      if (!person.thumb?.startsWith('data:image/jpeg;')) continue;
      const { photo } = db.prepare('SELECT photo FROM people WHERE id = ?').get(person.id);
      if (!photo) continue;
      try {
        person.thumb = decode(Buffer.from(photo).toString('base64')).thumb;
        db.prepare('UPDATE people SET thumb = ? WHERE id = ?').run(person.thumb, person.id);
      } catch { /* Keep the previous preview when the original can't be decoded. */ }
    }
    return people;
  });
}

module.exports = { registerLibrary, updateLibrary };
