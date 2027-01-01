import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, FileCode2, FileImage, FolderTree, Layers3, Shapes, X, Download } from 'lucide-react';

const formats = {
  fla: { label: '分组 FLA', description: '保留对象分组，可整组移动和调整部件', icon: FolderTree },
  'shape-fla': { label: '形状 FLA', description: '直接编辑线条和填色，无绘制对象、分组或遮罩', icon: Shapes },
  'animate-svg': { label: 'Animate SVG', description: '展开裁切路径，导入已有 Animate 工程', icon: FileCode2 },
  psd: { label: '分层 PSD', description: '在 Photoshop 中单独编辑每个对象的像素', icon: Layers3 },
  png: { label: 'PNG 图片', description: '合并为一张图片，保留透明区域', icon: FileImage },
  svg: { label: 'SVG 1.1', description: '保留矢量结构，可选固定画布尺寸', icon: FileCode2 },
};
const groups = [
  { title: 'Adobe Animate', items: ['fla', 'shape-fla', 'animate-svg'] },
  { title: '图像与矢量', items: ['psd', 'png', 'svg'] },
];
const dimension = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3, useGrouping: false });

function previewSource(source, layerId, hideSkin) {
  if (!source) return null;
  if (layerId || hideSkin) {
    const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
    // Keep local <use>, mask and gradient targets resolvable in the preview.
    const defs = root.ownerDocument.createElementNS(root.namespaceURI, 'defs');
    for (const item of Array.from(root.children)) {
      if (item.localName === 'g' && (layerId ? item.id !== layerId : item.id === 'skin-base')) defs.append(item);
    }
    root.prepend(defs);
    source = new XMLSerializer().serializeToString(root);
  }
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
}

export function ExportDialog({ project, version, layer, layerId, layerCount, details, preview, hasSkinBase, busy, progress, cancel, error, close, save, saveOriginal, repair, onOptionsChange }) {
  const [format, setFormat] = useState('fla');
  const [fixedSvg, setFixedSvg] = useState(false);
  const [scale, setScale] = useState(1);
  const [excludeSkinBase, setExcludeSkinBase] = useState(false);
  const confirm = useRef(null);
  const alert = useRef(null);
  const fixedSize = format !== 'svg' || fixedSvg;
  const raster = format === 'psd' || format === 'png';
  const hideSkin = !!hasSkinBase && raster && excludeSkinBase;
  const src = useMemo(() => previewSource(preview, layerId, hideSkin), [preview, layerId, hideSkin]);
  const size = details?.dimensions?.map(value => dimension.format(raster ? Math.max(1, Math.round(value * scale)) : value)).join(' × ');
  const layers = layerId ? 1 : layerCount - Number(hideSkin);
  const effects = details?.effects ?? [];
  const selected = formats[format];

  useEffect(() => {
    if (!busy && !confirm.current?.closest('form')?.contains(document.activeElement)) confirm.current?.focus({ preventScroll: true });
  }, [busy]);

  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  function changeFormat(id) {
    setFormat(id);
    onOptionsChange();
  }

  return <section className="modal work-dialog export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-title"
    aria-busy={busy} onKeyDown={event => { if (event.key === 'Escape') { if (progress) cancel(); else if (!busy) close(); } }}>
    <header className="work-dialog-header">
      <span className="work-dialog-icon"><Download size={20} aria-hidden="true"/></span>
      <div className="work-dialog-heading">
        <h2 id="export-title">{layer ? '导出图层' : '导出作品'}</h2>
        <p title={[project, version, layer].filter(Boolean).join(' · ')}>{[project, version, layer].filter(Boolean).join(' · ')}</p>
      </div>
      <button type="button" className="icon-btn" aria-label="关闭" disabled={busy} onClick={close}><X size={17}/></button>
    </header>
    <form onSubmit={event => { event.preventDefault(); if (!busy) save(format, fixedSize, raster ? scale : 1, hideSkin); }}>
      <div className="work-dialog-body export-body">
        <div className="export-choices">
          {groups.map(group => <fieldset key={group.title} className="export-choice-group" disabled={busy}>
            <legend>{group.title}</legend>
            {group.items.map(id => {
              const option = formats[id];
              const Icon = option.icon;
              return <label key={id} className={'export-choice' + (format === id ? ' selected' : '')}>
                <input type="radio" aria-label={option.label} aria-describedby={'format-' + id}
                  name="export-format" value={id} checked={format === id} onChange={() => changeFormat(id)}/>
                <span className="export-choice-icon"><Icon size={18} aria-hidden="true"/></span>
                <span className="export-choice-copy">
                  <strong>{option.label}{id === 'fla' && <span className="export-default-tag">默认</span>}</strong>
                  <small id={'format-' + id}>{option.description}</small>
                </span>
                {format === id && <Check size={17} className="export-check" aria-hidden="true"/>}
              </label>;
            })}
          </fieldset>)}
        </div>
        <div className="export-inspector">
          <div className="export-preview">{src && <img src={src} alt={layer ? '当前图层预览' : '当前作品预览'}/>}</div>
          <div className="export-caption">
            <span>{layer ? '单个图层' : format === 'png' ? '合并图像' : layers + ' 个对象图层'}</span>
            {size && <span>{size} px</span>}
          </div>
          {raster && <div className="export-options">
            <label className="export-size"><strong>导出倍率</strong>
              <select aria-label="导出倍率" value={scale} disabled={busy} onChange={event => { setScale(Number(event.target.value)); onOptionsChange(); }}>
                <option value={1}>1×</option><option value={2}>2×</option>
              </select>
            </label>
            {hasSkinBase && <label className="export-size"><strong>隐藏肤色底图层</strong>
              <input type="checkbox" role="switch" checked={excludeSkinBase} disabled={busy}
                onChange={event => { setExcludeSkinBase(event.target.checked); onOptionsChange(); }}/></label>}
          </div>}
          {format === 'psd' && <p className="export-note"><Layers3 size={15} aria-hidden="true"/>
            <span>每个对象独立成层，保留原位置和透明度。裁切效果已写入像素，无需遮罩。</span></p>}
          {format === 'svg' && <label className="export-size">
            <span><strong>固定画布尺寸</strong><small>{fixedSvg ? '写入明确的宽度和高度' : '使用可缩放画布'}</small></span>
            <input type="checkbox" role="switch" checked={fixedSvg} disabled={busy} aria-label="固定画布尺寸"
              onChange={event => { setFixedSvg(event.target.checked); onOptionsChange(); }}/>
          </label>}
          {groups[0].items.includes(format) && effects.length > 0 && <p className="export-note">
            <AlertCircle size={15} aria-hidden="true"/><span>原稿包含{effects.join('、')}，建议在 Animate 中核对叠色与边界。
              {effects.includes('文字') && '文字将转为轮廓。'}{effects.includes('遮罩') && '渐变遮罩可能需要分段近似。'}</span></p>}
        </div>
        {error && <p className="work-dialog-error error-text" ref={alert} role="alert">{error}</p>}
      </div>
      <footer className="work-dialog-footer">
        {progress && <div className="export-progress" role="status">
          <span>{progress.total ? progress.completed === progress.total ? '正在合成 PSD…'
            : '已处理 ' + progress.completed + ' / ' + progress.total + ' 个图层' : '正在渲染图像…'}</span>
          <progress aria-label="图像导出进度" max={progress.total} value={progress.completed}/>
        </div>}
        {repair && <button type="button" className="button" disabled={busy} onClick={repair}>从 {version} 修复导出</button>}
        {!progress && <button type="button" className="button export-original" disabled={busy} onClick={saveOriginal}>另存原始 SVG</button>}
        {progress ? <button type="button" className="button" onClick={cancel}>取消导出</button>
          : <button type="button" className="button" disabled={busy} onClick={close}>取消</button>}
        <button type="submit" className="button primary" disabled={busy} ref={confirm}><Download size={15}/>{busy ? '正在导出…' : '导出 ' + selected.label}</button>
      </footer>
    </form>
  </section>;
}
