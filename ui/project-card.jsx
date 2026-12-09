import React, { useEffect, useRef, useState } from 'react';
import { Ellipsis, Pencil, Trash2 } from 'lucide-react';

export function ProjectCard({ item, category, fallback, selected, phase, disabled, select, rename, remove, actionsOpen, toggleActions }) {
  const cover = item.versions.find(version => version.id === item.finalVersion) ?? item.versions[0];
  const source = cover?.id ?? item.reference?.file;
  const row = useRef(null);
  const more = useRef(null);
  const [thumbnail, setThumbnail] = useState(null);
  useEffect(() => {
    if (!source) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      window.workbench['version-thumbnail']({ id: item.id, version: cover?.id, reference: cover ? undefined : source })
        .then(src => { if (active) setThumbnail({ source, src }); }).catch(() => {});
    }, { root: row.current.closest('.project-list') });
    observer.observe(row.current);
    return () => { active = false; observer.disconnect(); };
  }, [item.id, source, cover?.id]);
  const status = phase ? '绘制中' : item.drawingRetry ? '已暂停' : cover ? 'V' + cover.number + (item.finalVersion ? ' · 定稿' : '') : item.reference ? '已导入参考图' : '待导入';
  const src = thumbnail?.source === source && thumbnail?.src;
  return <div ref={row} className={'project-row' + (selected ? ' active' : '')} onBlur={event => {
    if (actionsOpen && !event.currentTarget.contains(event.relatedTarget)) toggleActions(false);
  }} onKeyDown={event => {
    if (event.key === 'Escape' && actionsOpen) { toggleActions(false); more.current.focus(); }
  }}>
    <button className="project" aria-current={selected ? 'true' : undefined} disabled={disabled} title={item.name} onClick={select}>
      <img className={'project-icon' + (src ? ' artwork' : '')} src={src || fallback} alt="" draggable="false"/>
      <span className="project-copy"><span className="project-name">{item.name}</span>
        <small><span>{category}</span><span className={phase ? 'project-live' : ''}>{status}</span></small></span>
    </button>
    <button ref={more} className="project-more icon-btn" aria-expanded={actionsOpen} aria-label={'项目操作 ' + item.name}
      disabled={disabled || !!phase} title="项目操作" onClick={() => toggleActions(!actionsOpen)}><Ellipsis size={16}/></button>
    {actionsOpen && <div className="project-actions-inline">
      <button aria-label={'重命名 ' + item.name} onClick={rename}><Pencil size={13}/>改名</button>
      <button aria-label={'移除项目 ' + item.name} onClick={remove}><Trash2 size={13}/>移除</button>
    </div>}
  </div>;
}
