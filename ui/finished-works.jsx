import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Layers3, LoaderCircle, RotateCcw, Trash2, X } from 'lucide-react';

const cardWidth = 110;
const cardGap = 6;
const cardStep = cardWidth + cardGap;
const inset = 12;
const preloadCards = 2;
const cacheLimit = 64;

export function FinishedWorks({ items, selected, open, toggle, disabled, select, openTrash }) {
  const strip = useRef(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [range, setRange] = useState({ left: 0, width: 0 });
  const [thumbnails, setThumbnails] = useState(() => new Map());
  const works = useMemo(() => items.filter(item => item.versions.length).map(project => {
    const cover = project.versions.find(version => version.id === project.finalVersion) ?? project.versions[0];
    return { project, cover, key: project.id + '/' + cover.id };
  }), [items]);
  const start = Math.min(Math.floor(range.left / cardStep), Math.max(0, works.length - 1));
  const end = Math.min(works.length, Math.ceil((range.left + range.width) / cardStep));
  const first = Math.max(0, start - preloadCards);
  const visible = range.width ? works.slice(first, end + preloadCards) : [];
  const next = visible.length && [...works.slice(start, end), ...visible].find(work => !thumbnails.has(work.key));

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!open) return;
    const element = strip.current;
    function measure() { setRange({ left: element.scrollLeft, width: element.clientWidth }); }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener('scroll', measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [open, works.length]);

  useEffect(() => {
    if (!open || !next || inFlight.current) return;
    inFlight.current = true;
    window.workbench['version-thumbnail']({ id: next.project.id, version: next.cover.id })
      .catch(() => null).then(src => {
        inFlight.current = false;
        if (!mounted.current) return;
        setThumbnails(previous => {
          const cache = new Map(previous).set(next.key, src);
          if (cache.size > Math.max(cacheLimit, visible.length)) cache.delete(cache.keys().next().value);
          return cache;
        });
      });
  }, [open, next, thumbnails]);

  return <section className="finished-versions" aria-label="成品展示">
    <div className="finished-header">
      <button className="finished-toggle" aria-expanded={open} aria-controls="finished-strip" onClick={toggle}>
        <Layers3 size={14}/><b>全部作品</b><span>{works.length}</span><ChevronDown size={14}/>
      </button>
      <button className="finished-trash" onClick={openTrash}><Trash2 size={14}/>回收站</button>
    </div>
    <div className="finished-strip" id="finished-strip" ref={strip} hidden={!open} tabIndex={open && works.length ? 0 : undefined}
      aria-label="横向浏览作品">
      {open && (works.length ? <div className="finished-track" style={{ width: works.length * cardStep - cardGap + inset * 2 }}>
        {visible.map(({ project, cover, key }, index) => <button key={key} type="button" className="finished-card"
          style={{ left: inset + (first + index) * cardStep, width: cardWidth }}
          disabled={disabled} aria-pressed={selected === project.id} aria-label={'查看作品 ' + project.name}
          title={project.name} onClick={() => select(project, cover.id)}>
          <span className="finished-thumb">{thumbnails.get(key)
            ? <img src={thumbnails.get(key)} alt="" draggable={false}/>
            : <Layers3 size={16} aria-hidden="true"/>}</span>
          <span className="finished-caption"><b>{project.name}</b><span>{project.versions.length} 个版本</span></span>
        </button>)}
      </div> : <span className="muted">暂无已保存成品</span>)}
    </div>
  </section>;
}

const deletedDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export function TrashDialog({ entries, loading, error, managing, close, retry, restore, remove }) {
  return <section className="modal work-dialog trash-modal" role="dialog" aria-modal="true" aria-labelledby="trash-title"
    onKeyDown={event => { if (!managing && event.key === 'Escape') close(); }}>
    <header className="work-dialog-header">
      <div className="work-dialog-heading">
        <h2 id="trash-title">回收站</h2>
        {!loading && entries.length > 0 && <p>{entries.length} 个项目</p>}
      </div>
      <button type="button" className="icon-btn" aria-label="关闭" autoFocus disabled={managing} onClick={close}><X size={17}/></button>
    </header>
    {loading ? <div className="work-dialog-body trash-empty" role="status">
      <LoaderCircle size={23} className="trash-loading" aria-hidden="true"/><strong>正在读取回收站…</strong>
    </div> : error && !error.key ? <div className="work-dialog-body trash-empty">
      <p className="work-dialog-error error-text" role="alert">{error.message}</p>
      <button type="button" className="button" onClick={retry}>重试</button>
    </div> : entries.length ? <div className="work-dialog-body trash-list">
      {entries.map(item => <article className="trash-entry" key={item.key}>
        <div className="trash-entry-name"><strong>{item.name}</strong>
          <small>{item.versionCount} 个版本 · 删除于 {deletedDate.format(item.deletedAt)}</small>
        </div>
        <button className="button" disabled={managing || !item.canRestore} onClick={() => restore(item)}
          aria-label={'还原 ' + item.name}><RotateCcw size={14}/>还原</button>
        <button className="icon-btn trash-delete" disabled={managing} onClick={() => remove(item)}
          title="永久删除" aria-label={'永久删除 ' + item.name}><Trash2 size={15}/></button>
        {error?.key === item.key && <p className="work-dialog-error error-text" role="alert">{error.message}</p>}
        {!item.canRestore && <small className="trash-record-error">项目记录损坏，无法还原。</small>}
      </article>)}
    </div> : <div className="work-dialog-body trash-empty">
      <span className="work-dialog-icon"><Trash2 size={21} aria-hidden="true"/></span>
      <strong>回收站为空</strong>
      <p>移除的项目可以在这里还原。</p>
    </div>}
  </section>;
}
