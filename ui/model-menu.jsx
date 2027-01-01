import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, LockKeyhole, Settings2 } from 'lucide-react';
import { defaultEffort, effortLabels, modelEfforts } from '../desktop/reasoning.cjs';
import { modelLabel } from './settings.jsx';

function ModelGlyph({ small = false }) {
  return <span className={'model-glyph' + (small ? ' small' : '')} aria-hidden="true">
    <img src="./openai.png" alt="" draggable="false"/>
  </span>;
}

export function ModelMenu({ relay, models, selected, effort, savedEfforts, loading, disabled, locked = false, choose, manage }) {
  const [activeModel, setActiveModel] = useState('');
  const [submenuSide, setSubmenuSide] = useState('right');
  const [submenuTop, setSubmenuTop] = useState(0);
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const modelMenu = useRef(null);
  const submenu = useRef(null);
  const modelButtons = useRef(new Map());
  const closeTimer = useRef(null);
  const focusSubmenu = useRef(false);
  const focusModel = useRef(false);
  const candidate = models.find(item => item.id === activeModel);
  const options = candidate ? modelEfforts(candidate) : [];
  const remembered = activeModel === selected?.id ? effort : savedEfforts?.[activeModel];
  const preferred = options.includes(remembered) ? remembered
    : options.includes(defaultEffort) ? defaultEffort : null;

  function clearCloseTimer() {
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }

  function close(restoreFocus = false) {
    clearCloseTimer();
    setOpen(false);
    setActiveModel('');
    if (restoreFocus) trigger.current.focus();
  }

  function openMenu() {
    setActiveModel(locked ? selected?.id ?? '' : '');
    setOpen(true);
  }

  function revealModel(id, focus = false) {
    if (focus && id === activeModel) {
      const checked = submenu.current?.querySelector('[aria-checked="true"]');
      (checked ?? submenu.current?.querySelector('button:not(:disabled)'))?.focus();
      return;
    }
    focusSubmenu.current = focus;
    setActiveModel(id);
  }

  useLayoutEffect(() => {
    if (disabled && open) {
      close();
      return;
    }
    if (!open) return;
    const activeButton = modelButtons.current.get(selected?.id);
    if (activeButton && document.activeElement === trigger.current) activeButton.focus();
  }, [open, disabled]);

  useLayoutEffect(() => {
    if (!candidate) {
      if (focusModel.current) {
        const id = focusModel.current;
        focusModel.current = false;
        modelButtons.current.get(id)?.focus();
      }
      return;
    }
    if (!submenu.current) return;
    if (!modelMenu.current) {
      if (document.activeElement === trigger.current) {
        const checked = submenu.current.querySelector('[aria-checked="true"]');
        (checked ?? submenu.current.querySelector('button:not(:disabled)'))?.focus();
      }
      return;
    }
    const button = modelButtons.current.get(candidate.id);
    const panelRect = modelMenu.current.getBoundingClientRect();
    const anchorRect = button?.getBoundingClientRect();
    const submenuRect = submenu.current.getBoundingClientRect();
    const availableBelow = window.innerHeight - panelRect.top - submenuRect.height - 10;
    const maxTop = Math.max(0, availableBelow);
    const desiredTop = anchorRect ? anchorRect.top - panelRect.top : 0;
    setSubmenuTop(Math.min(Math.max(desiredTop, 0), maxTop));
    setSubmenuSide(window.innerWidth - panelRect.right < submenuRect.width + 10 ? 'left' : 'right');
    if (focusSubmenu.current) {
      focusSubmenu.current = false;
      const checked = submenu.current.querySelector('[aria-checked="true"]');
      (checked ?? submenu.current.querySelector('button:not(:disabled)'))?.focus();
    }
  }, [activeModel, candidate]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!root.current.contains(event.target)) close();
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  function scheduleClose() {
    clearCloseTimer();
    closeTimer.current = setTimeout(() => close(), 180);
  }

  function moveFocus(event) {
    const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else items[(index + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus();
  }

  function navigateModels(event) {
    const id = event.target.closest('[data-model]')?.dataset.model;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowRight' && id) {
      event.preventDefault();
      revealModel(id, true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      moveFocus(event);
    }
  }

  function navigateEfforts(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowLeft' && !locked) {
      event.preventDefault();
      const id = activeModel;
      focusModel.current = id;
      setActiveModel('');
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      moveFocus(event);
    }
  }

  return <div className="model-menu" ref={root}
    onPointerEnter={clearCloseTimer} onPointerLeave={scheduleClose}
    onBlur={event => {
      if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
    }}>
    <button className="model-trigger" type="button" ref={trigger} disabled={disabled}
      aria-label={relay ? '中转站模型与推理' : 'Codex 模型与推理'} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? locked ? 'codex-model-effort-menu' : 'codex-model-menu' : undefined}
      title={selected ? [modelLabel(selected), effortLabels[effort], locked && '项目模型已锁定'].filter(Boolean).join(' · ') : undefined}
      onClick={() => open ? close() : openMenu()}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' && !open) {
          event.preventDefault();
          openMenu();
        } else if (event.key === 'Escape' && open) {
          event.preventDefault();
          close(true);
        }
      }}>
      <ModelGlyph/>
      <span className="model-trigger-label">{selected ? modelLabel(selected) : loading ? '读取模型…' : '选择模型与推理'}</span>
      {effort && <span className="model-trigger-effort">{effortLabels[effort]}</span>}
      {locked ? <LockKeyhole size={13} aria-label="项目模型已锁定"/> : <ChevronDown size={14} aria-hidden="true"/>}
    </button>
    {open && <div className={'model-popover' + (locked ? ' model-popover-locked' : '')}>
      {!locked && <div className="model-list" id="codex-model-menu" role="menu" aria-label={relay ? '选择中转站模型' : '选择 Codex 模型'}
        ref={modelMenu} onKeyDown={navigateModels}>
        <div className="model-menu-caption" role="presentation">选择模型</div>
        {models.map(item => <button key={item.id} className="model-option" type="button"
          ref={element => {
            if (element) modelButtons.current.set(item.id, element);
            else modelButtons.current.delete(item.id);
          }}
          role="menuitem" tabIndex={-1} data-model={item.id} aria-haspopup="menu"
          aria-current={item.id === selected?.id ? 'true' : undefined}
          onPointerEnter={event => {
            if (event.pointerType === 'mouse') revealModel(item.id);
          }}
          disabled={!modelEfforts(item).length} onClick={event => revealModel(item.id, event.detail === 0)}>
          <ModelGlyph small/>
          <span className="model-option-label">{modelLabel(item)}</span>
          {item.id === selected?.id && effort && <span className="model-option-effort">{effortLabels[effort]}</span>}
          <ChevronRight size={14} aria-hidden="true"/>
        </button>)}
        <div className="model-menu-divider" role="separator"/>
        <button className="model-option model-manage" type="button" role="menuitem" tabIndex={-1} onClick={() => {
          close();
          manage();
        }}>
          <Settings2 size={15} aria-hidden="true"/>管理显示模型…
        </button>
      </div>}
      {candidate && <div className="model-submenu" role="menu"
        id={locked ? 'codex-model-effort-menu' : undefined}
        aria-label={modelLabel(candidate) + ' 推理程度'} ref={submenu}
        data-side={submenuSide} style={{ top: submenuTop }}
        onKeyDown={navigateEfforts}>
        <div className="model-submenu-title">
          <ModelGlyph small/>
          <span>{modelLabel(candidate)}</span>
        </div>
        <div className="model-menu-caption" role="presentation">{locked ? '模型已锁定 · 推理程度' : '推理程度'}</div>
        {options.map(value => <button key={value} className="model-option" type="button"
          role="menuitemradio" tabIndex={-1} aria-checked={value === preferred} onClick={() => {
            choose(candidate.id, value);
            close(true);
          }}>
          <span className="model-option-label">{effortLabels[value]}</span>
          {value === preferred && <Check size={15} aria-hidden="true"/>}
        </button>)}
      </div>}
    </div>}
  </div>;
}
