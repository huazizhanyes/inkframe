import React, { useEffect, useRef, useState } from 'react';
import { Folder, FolderPlus, Grid2X2, Images, Layers3, Pencil, RefreshCw, RotateCcw, Search, Star, Trash2, Wrench, X } from 'lucide-react';
import { studioCaption } from '../desktop/studio-templates.cjs';
import './asset-library.css';

const api = window.workbench;
const classes = { character: '人物', head: '头像', expression: '表情', prop: '道具', scene: '场景', faithful: '原图精绘' };
const groups = [
  ['all', '全部素材', Grid2X2], ['images', '生图作品', Images],
  ['favorite', '我的收藏', Star], ['refine', '待精修', Wrench],
];
const message = error => String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

function Cover({ asset }) {
  const [src, setSrc] = useState('');
  const ref = useRef(null);
  const { image, item, version, trash } = asset;
  useEffect(() => {
    let current = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const request = trash ? api['trash-thumbnail']({ id: item.id, key: item.key })
        : image ? api['image-view']({ id: item.id, thumb: true }) :
        api['version-thumbnail']({ id: item.id, version: version?.id, reference: item.reference?.file });
      request.then(data => { if (current) setSrc(data); }).catch(() => {});
    }, { rootMargin: '100px' });
    observer.observe(ref.current);
    return () => { current = false; observer.disconnect(); };
  }, [item.id, item.key, trash, image, version?.id, item.reference?.file]);
  return <span ref={ref} className="asset-cover">{src ? <img src={src} alt=""/> : <Layers3 size={25}/>}</span>;
}

function organize(item, category, image, marks) {
  const key = (image ? 'image:' : 'project:') + item.id;
  const mark = marks[key] || {};
  const version = item.versions?.[0];
  const name = image ? studioCaption(item) || '生图作品' : item.name;
  const updated = image ? item.created : Date.parse(item.updated || version?.date || item.created);
  const needsReview = version?.review?.status === 'needs_work';
  return { key, item, category: image ? mark.category || category : category, image, version, name, updated,
    favorite: !!mark.favorite, folder: mark.folder, refine: mark.refine ?? needsReview, tags: mark.tags || [] };
}

export function AssetLibrary({ items, projectType, types, openProject, openImage, manageTrash, locked, blocked, revision }) {
  const [library, setLibrary] = useState({ folders: [], marks: {} });
  const [images, setImages] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('new');
  const [chosen, setChosen] = useState(new Set());
  const [editor, setEditor] = useState(null);
  const [tag, setTag] = useState('');
  const [retry, reload] = useState(0);
  const [trash, setTrash] = useState({ loading: true, items: [] });
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    api['trash-list']().then(items => { if (live) setTrash(previous => ({ items, failed: previous.failed })); })
      .catch(e => { if (live) setTrash({ items: [], error: message(e) }); });
    return () => { live = false; };
  }, [refresh, items.length]);
  const grid = useRef(null);
  useEffect(() => {
    let live = true;
    api['asset-library']().then(data => { if (live) setLibrary(data); }).catch(e => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [retry]);
  useEffect(() => {
    let live = true;
    api['image-studio']().then(data => { if (live) setImages(data.works); }).catch(e => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [revision, retry]);

  const { folders, marks } = library;
  const assets = [
    ...items.map(item => organize(item, projectType(item), false, marks)),
    ...images.map(item => organize(item, item.mode === 'expression' || item.expression ? 'expression' : '', true, marks)),
  ];
  const matches = (asset, group) => group === 'all' || (group === 'images' ? asset.image :
    group === 'favorite' ? asset.favorite : group === 'refine' ? asset.refine :
    Object.hasOwn(classes, group) ? asset.category === group : asset.folder === group);
  const current = folders.find(item => item.id === section);
  const title = current?.name || classes[section] || groups.find(g => g[0] === section)?.[1];
  const query = search.trim().toLowerCase();
  const visible = assets.filter(asset => matches(asset, section) && (!query || [
    asset.name, classes[asset.category], asset.item.reference?.name, ...asset.tags,
  ].join(' ').toLowerCase().includes(query))).sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
    : sort === 'old' ? a.updated - b.updated : b.updated - a.updated);
  const selected = visible.filter(asset => chosen.has(asset.key));
  const keys = selected.map(asset => asset.key);
  const all = keys.length > 0 && keys.length === visible.length;
  const allFavorite = selected.every(asset => asset.favorite);
  const allRefine = selected.every(asset => asset.refine);
  function reset() { setChosen(new Set()); setTag(''); setEditor(null); }
  function navigate(id) { setSection(id); setSearch(''); reset(); grid.current?.scrollTo(0, 0); }
  function newFolder() {
    if (section === 'trash') navigate('all');
    setEditor({ op: 'folder-save', value: '' });
  }
  function toggle(key) {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key); else next.add(key);
    setChosen(next);
  }
  async function change(action) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const data = await api['asset-library']({ keys, ...action });
      setLibrary(data);
      if (action.op === 'folder-save') navigate(action.folder || data.folders.at(-1).id);
      else if (action.op === 'folder-delete') navigate('all');
      else if (!action.keys || section === action.op) reset();
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  function link([id, name, Icon]) {
    return <button key={id} aria-current={section === id ? 'page' : undefined} title={name} onClick={() => navigate(id)}>
      <Icon size={16}/><span>{name}</span><small>{assets.filter(a => matches(a, id)).length}</small></button>;
  }
  return <main className="asset-library" inert={blocked} aria-label="我的素材库">
    <aside><h2>我的素材库</h2>{groups.map(link)}
      <button aria-current={section === 'trash' ? 'page' : undefined} aria-label="回收站" onClick={() => navigate('trash')}>
        <Trash2 size={16}/><span>回收站</span><small>{trash.loading || trash.error ? '—' : trash.items.length}</small></button>
      <h3>素材分类</h3>{Object.entries(classes).map(([id, name]) => link([id, name, types[id][1]]))}
      <h3>文件夹<button className="icon-btn" aria-label="新建文件夹" title="新建文件夹"
        onClick={newFolder}><FolderPlus size={16}/></button></h3>
      {folders.map(f => link([f.id, f.name, Folder]))}
      {!folders.length && <button className="asset-create" onClick={newFolder}>＋ 创建文件夹</button>}
    </aside>
    {section === 'trash' ? <TrashShelf data={trash} locked={locked} manage={manageTrash}
      update={setTrash} reload={() => { setTrash({ loading: true, items: [] }); setRefresh(n => n + 1); }}/> : <section className="asset-shelf">
      <header><h2>{title}</h2><small>{visible.length} 项</small>
        {current && <><button className="icon-btn" aria-label="重命名文件夹" onClick={() => setEditor({ op: 'folder-save', folder: section, value: title })}><Pencil size={15}/></button>
          <button className="icon-btn" aria-label="删除文件夹" onClick={() => setEditor({ op: 'folder-delete', folder: section })}><Trash2 size={15}/></button></>}
        <label className="asset-search"><Search size={15}/><input type="search" aria-label="搜索素材" placeholder="搜索名称、提示词或标签" value={search}
          onChange={e => { setSearch(e.target.value); reset(); grid.current?.scrollTo(0, 0); }}/></label>
        <select aria-label="素材排序" value={sort} onChange={e => setSort(e.target.value)}>
          <option value="new">最近更新</option><option value="old">最早更新</option><option value="name">名称排序</option></select>
      </header>
      {editor && <form className="asset-tools" onSubmit={e => { e.preventDefault(); change(editor); }}>
        {editor.op === 'folder-delete' ? <span>删除此文件夹？其中的素材会保留。</span> :
          <input autoFocus required maxLength={40} aria-label="文件夹名称" placeholder="输入文件夹名称" value={editor.value}
            onChange={e => setEditor({ ...editor, value: e.target.value })}/>}
        <button disabled={busy} className="button primary">{editor.op === 'folder-delete' ? '确认删除' : '保存文件夹'}</button>
        <button type="button" onClick={() => setEditor(null)}>取消</button></form>}
      <div className="asset-tools">
        <label><input type="checkbox" disabled={!visible.length} checked={all} onChange={() => setChosen(new Set(all ? [] : visible.map(a => a.key)))}/>全选</label>
        {keys.length ? <fieldset disabled={busy}>
          <b>已选 {keys.length} 项</b>
          <button onClick={() => change({ op: 'favorite', value: !allFavorite })}>{allFavorite ? '取消收藏' : '收藏'}</button>
          <button onClick={() => change({ op: 'refine', value: !allRefine })}>{allRefine ? '移出待精修' : '标为待精修'}</button>
          <select aria-label="移到文件夹" value="" onChange={e => change({ op: 'move', folder: e.target.value === '-' ? '' : e.target.value })}>
            <option value="" disabled>移到文件夹</option><option value="-">移出文件夹</option>
            {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
          {selected.every(asset => asset.image) && <select aria-label="生图分类" value="" onChange={e => change({ op: 'category', value: e.target.value })}>
            <option value="" disabled>生图分类</option>{Object.entries(classes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>}
          <input aria-label="标签" placeholder="多个标签用空格分隔" value={tag} onChange={e => setTag(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && tag.trim()) change({ op: 'tags', value: tag }); }}/>
          <button disabled={!tag.trim()} onClick={() => change({ op: 'tags', value: tag })}>添加标签</button>
          <button disabled={!tag.trim()} onClick={() => change({ op: 'untag', value: tag })}>移除标签</button>
          <button aria-label="取消选择" onClick={reset}><X size={15}/></button>
        </fieldset> : <small>点击预览图打开作品，勾选多项可批量整理</small>}
      </div>
      {error && <div className="chat-alert" role="alert">{error}<button onClick={() => { setError(''); reload(n => n + 1); }}>刷新</button></div>}
      <div className="asset-grid" ref={grid}>
        {visible.map(asset => <article key={asset.key} data-selected={chosen.has(asset.key)}>
          <button className="asset-open" title={asset.name} disabled={!asset.image && locked}
            onClick={() => keys.length ? toggle(asset.key) : asset.image ? openImage(asset.item) : openProject(asset.item)}>
            <Cover key={asset.version?.id || asset.item.reference?.file} asset={asset}/>
            <strong>{asset.name}</strong><small>{[classes[asset.category], asset.image ? '生图 · ' + asset.item.width + ' × ' + asset.item.height :
              asset.version ? 'V' + asset.version.number : asset.item.reference ? '参考图' : '新项目', asset.refine && '待精修'].filter(Boolean).join(' · ')}</small>
          </button>
          <input type="checkbox" aria-label={'选择 ' + asset.name} checked={chosen.has(asset.key)} onChange={() => toggle(asset.key)}/>
          <button className="asset-star" aria-label={asset.favorite ? '取消收藏' : '收藏'} aria-pressed={asset.favorite} disabled={busy}
            onClick={() => change({ op: 'favorite', keys: [asset.key], value: !asset.favorite })}><Star size={16} fill={asset.favorite ? 'currentColor' : 'none'}/></button>
          {!!asset.tags.length && <div className="asset-tags" title={asset.tags.join(' · ')}>{asset.tags.map(value => <button key={value}
            onClick={() => { setSearch(value); reset(); }}>{value}</button>)}</div>}
        </article>)}
        {!visible.length && <p>{query ? '没有匹配的素材' : current ? '在全部素材中勾选作品，选择「移到文件夹」即可添加。' : '暂无素材'}</p>}
      </div>
    </section>}
  </main>;
}

const deletedDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function TrashShelf({ data, locked, manage, update, reload }) {
  const { items, loading, error, failed = [] } = data;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('new');
  const [selected, setSelected] = useState(new Set());
  const [actionError, setActionError] = useState('');
  const search = query.trim().toLowerCase();
  const visible = items.filter(item => item.name.toLowerCase().includes(search))
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      : sort === 'old' ? a.deletedAt - b.deletedAt : b.deletedAt - a.deletedAt);
  const chosen = visible.filter(item => selected.has(item.key));
  const all = visible.length > 0 && chosen.length === visible.length;
  function retry() { setActionError(''); setSelected(new Set()); reload(); }
  async function run(action, entries) {
    if (locked) return;
    setActionError('');
    try {
      const result = await manage(action, entries);
      if (!result) return;
      update({ items: result.remaining, failed: result.failed });
      setSelected(new Set(result.failed.map(entry => entry.key)));
      if (!result.remaining.length) setQuery('');
    } catch (e) { setActionError(message(e)); }
  }
  return <section className="asset-shelf trash-shelf" aria-label="回收站" aria-busy={!!loading}>
    <header><h2>回收站</h2><small>{search ? visible.length + ' / ' : ''}{items.length} 个项目</small>
      <button className="icon-btn" aria-label="刷新回收站" disabled={locked || loading} onClick={retry}><RefreshCw size={14}/></button>
      <label className="asset-search"><Search size={15}/><input type="search" aria-label="搜索已删除项目" placeholder="搜索已删除项目"
        value={query} onChange={e => { setQuery(e.target.value); setSelected(new Set()); }}/></label>
      <select aria-label="回收站排序" value={sort} onChange={e => setSort(e.target.value)}>
        <option value="new">最近删除</option><option value="old">最早删除</option><option value="name">名称排序</option>
      </select>
      {!!items.length && !search && <button className="button trash-clear" disabled={locked} onClick={() => run('clear', items)}>
        <Trash2 size={14}/>清空回收站</button>}
    </header>
    {!!items.length && <div className="asset-tools">
      <label><input type="checkbox" checked={all} disabled={locked || !visible.length}
        ref={el => { if (el) el.indeterminate = !!chosen.length && !all; }}
        onChange={() => setSelected(new Set(all ? [] : visible.map(item => item.key)))}/>全选</label>
      {chosen.length ? <fieldset disabled={locked}>
        <b>已选 {chosen.length} 项</b>
        <button disabled={chosen.some(item => !item.canRestore)} onClick={() => run('restore', chosen)}>还原所选</button>
        <button className="trash-delete" onClick={() => run('delete', chosen)}>永久删除所选</button>
        <button aria-label="取消选择" onClick={() => setSelected(new Set())}><X size={15}/></button>
      </fieldset> : <small>还原时会保留项目中的所有版本</small>}
    </div>}
    {(error || actionError) && <div role="alert" className="chat-alert">{error || actionError}
      <button disabled={locked} onClick={retry}>刷新</button></div>}
    {loading ? <div className="trash-empty" role="status">正在读取回收站…</div> : error ? null :
      !visible.length ? <div className="trash-empty">
        <span>{search ? <Search size={24}/> : <Trash2 size={24}/>}</span>
        <strong>{search ? '没有匹配的项目' : '回收站为空'}</strong>
        <small>{search ? '试试其他项目名称' : '移除的绘制项目可以在这里还原'}</small>
      </div> : <div className="trash-list">
        {visible.map(item => {
          const failure = failed.find(entry => entry.key === item.key);
          return <article key={item.key} className="trash-entry" data-selected={selected.has(item.key)}>
            <input type="checkbox" aria-label={'选择 ' + item.name} checked={selected.has(item.key)} disabled={locked}
              onChange={() => {
                const next = new Set(selected);
                if (next.has(item.key)) next.delete(item.key); else next.add(item.key);
                setSelected(next);
              }}/>
            {item.hasCover && item.canRestore ? <Cover asset={{ item, trash: true }}/>
              : <span className="asset-cover"><Layers3 size={20}/></span>}
            <div className="trash-description"><strong title={item.name}>{item.name}</strong>
              <small>{Object.hasOwn(classes, item.type) && classes[item.type] + ' · '}
                {item.versionCount ? item.versionCount + ' 个版本' : item.hasCover ? '仅参考图' : '暂无版本'} · 删除于 {deletedDate.format(item.deletedAt)}</small>
              {!item.canRestore && <small className="error-text">项目记录损坏，无法还原。</small>}
              {failure && <div role="alert"><small className="error-text">{failure.message}</small></div>}
            </div>
            <button className="button trash-restore" aria-label={'还原 ' + item.name} disabled={locked || !item.canRestore}
              onClick={() => run('restore', [item])}><RotateCcw size={14}/>还原</button>
            <button className="button trash-delete" aria-label={'永久删除 ' + item.name} disabled={locked}
              onClick={() => run('delete', [item])}><Trash2 size={14}/>永久删除</button>
          </article>;
        })}
      </div>}
  </section>;
}
