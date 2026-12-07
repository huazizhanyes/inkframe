import React, { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, GripVertical, Layers3, Trash2 } from 'lucide-react';

function Tool({ icon: Icon, label, ...props }) {
  return <button className="icon-btn" type="button" aria-label={label} title={label} {...props}><Icon size={15}/></button>;
}

export function LayerRows({ layers, selected, hidden, solo, expanded, toggleExpanded, toggleHidden, select,
  editable, protectedId, onEdit }) {
  const [dragged, setDragged] = useState('');
  const [destination, setDestination] = useState(null);
  const selectedRow = useRef(null);
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, expanded]);
  const ordered = layers.slice().reverse();
  function canMove(id, target, above) {
    return !!id && id !== target && id !== protectedId && (target !== protectedId || above);
  }
  function endDrag() {
    setDragged('');
    setDestination(null);
  }
  function rows(items, depth, parentHidden) {
    return items.map((layer, index) => {
      const key = layer.id ?? layer.key;
      const open = expanded.has(key);
      const isHidden = depth === 0 && solo ? selected !== key : hidden.has(key);
      const dimmed = parentHidden || isHidden;
      const protectedLayer = key.split('/')[0] === protectedId;
      const landing = destination?.id === key ? (destination.above ? ' drop-above' : ' drop-below') : '';
      return <React.Fragment key={key}>
        <div ref={selected === key ? selectedRow : null} data-layer-key={key}
          className={'layer-row' + (selected === key ? ' selected' : '') + (dimmed ? ' layer-hidden' : '') + landing}
          style={{ '--depth': depth }}
          onDragOver={editable && layer.id ? event => {
            const rect = event.currentTarget.getBoundingClientRect();
            const above = event.clientY < rect.top + rect.height / 2;
            if (!canMove(dragged, key, above)) {
              setDestination(null);
              return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDestination(current => current?.id === key && current.above === above ? current : { id: key, above });
          } : undefined}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              setDestination(current => current?.id === key ? null : current);
            }
          }}
          onDrop={editable && layer.id ? event => {
            if (!dragged) return;
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            const above = event.clientY < rect.top + rect.height / 2;
            if (canMove(dragged, key, above)) onEdit({ type: 'move', id: dragged, target: key, above });
            endDrag();
          } : undefined}>
          {layer.children?.length ? <Tool icon={open ? ChevronDown : ChevronRight}
            label={(open ? '折叠 ' : '展开 ') + layer.label} aria-expanded={open} onClick={() => toggleExpanded(key)}/>
            : <span className="layer-spacer"/>}
          {layer.id && editable && !protectedLayer && <Tool icon={GripVertical} className="icon-btn layer-grip"
            label={'拖动 ' + layer.label} draggable
            onDragStart={event => {
              event.dataTransfer.setData('text/plain', key);
              event.dataTransfer.effectAllowed = 'move';
              setDragged(key);
            }}
            onDragEnd={endDrag}
            onKeyDown={event => {
              if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
              event.preventDefault();
              const above = event.key === 'ArrowUp';
              const target = items[index + (above ? -1 : 1)]?.id;
              if (target && canMove(key, target, above)) onEdit({ type: 'move', id: key, target, above });
            }}/>}
          <button type="button" className={'layer-name' + (layer.id ? '' : ' layer-detail')}
            aria-pressed={selected === key} title={layer.label} onClick={() => select(key)}>
            {layer.id && <Layers3 size={15}/>}<span>{layer.label}</span>
          </button>
          <Tool icon={isHidden ? EyeOff : Eye} label={(isHidden ? '显示 ' : '隐藏 ') + layer.label}
            onClick={() => toggleHidden(key, depth)}/>
          {editable && !protectedLayer && <Tool icon={Trash2} className="icon-btn layer-delete"
            label={'删除 ' + layer.label} onClick={() => onEdit({ type: 'delete', key })}/>}
        </div>
        {open && layer.children?.length > 0 && rows(layer.children.slice().reverse(), depth + 1, dimmed)}
      </React.Fragment>;
    });
  }
  return rows(ordered, 0, false);
}
