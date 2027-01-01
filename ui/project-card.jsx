import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis, Pencil, Trash2 } from 'lucide-react';

export function ProjectCard({ item, category, fallback, selected, phase, proposal, disabled, select, rename, remove, actionsOpen, toggleActions }) {
  const cover = item.versions[0];
  const source = cover?.id ?? item.reference?.file;
  const row = useRef(null);
  const more = useRef(null);
  const menu = useRef(null);
  useLayoutEffect(() => {
    if (actionsOpen) menu.current.querySelector('button').focus({ preventScroll: true });
  }, [actionsOpen]);
  useLayoutEffect(() => {
    if (!actionsOpen) return;
    const anchor = row.current;
    const popup = menu.current;
    const list = anchor.closest('.project-list');
    function position() {
      const rect = anchor.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) return toggleActions(false);
      popup.style.left = Math.min(rect.right + 8, innerWidth - popup.offsetWidth - 8) + 'px';
      popup.style.top = Math.max(8, Math.min(rect.top + (rect.height - popup.offsetHeight) / 2,
        innerHeight - popup.offsetHeight - 8)) + 'px';
    }
    function dismiss(event) {
      if (!anchor.contains(event.target) && !popup.contains(event.target)) toggleActions(false);
    }
    position();
    document.addEventListener('pointerdown', dismiss, true);
    list.addEventListener('scroll', position);
    window.addEventListener('resize', position);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      list.removeEventListener('scroll', position);
      window.removeEventListener('resize', position);
    };
  }, [actionsOpen, toggleActions]);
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
  const status = phase === 'queued' ? '排队中' : phase === 'planning' ? '识别中' : phase ? '绘制中'
    : proposal ? (proposal.error ? '识别失败' : '待确认') : item.drawingRetry ? '已暂停' : cover?.review?.status === 'needs_work' ? '待精修'
    : cover?.adopted ? '已采用 · 未复核' : cover ? 'V' + cover.number : item.reference ? '已导入参考图' : '待导入';
  const src = thumbnail?.source === source && thumbnail?.src;
  return <div ref={row} className={'project-row' + (selected ? ' active' : '')} onBlur={event => {
    if (actionsOpen && !event.currentTarget.contains(event.relatedTarget) && !menu.current?.contains(event.relatedTarget)) toggleActions(false);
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
    {actionsOpen && createPortal(<div ref={menu} className="project-actions-popup" role="group" aria-label="项目操作">
      <button aria-label={'重命名 ' + item.name} onClick={rename}><Pencil size={13}/>改名</button>
      <button aria-label={'移除项目 ' + item.name} onClick={remove}><Trash2 size={13}/>移除</button>
    </div>, document.body)}
  </div>;
}
