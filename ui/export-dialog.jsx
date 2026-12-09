import React, { useEffect, useRef, useState } from 'react';
import { CircleAlert, Download, FileCode2, X } from 'lucide-react';

const formats = {
  svg: { label: 'SVG 1.1', description: '保留原始绘图结构，适合浏览器和通用矢量软件。', fixed: false },
  'animate-svg': { label: 'Adobe Animate', description: '展开复用图形，将轮廓转换为可编辑的直线和曲线。', fixed: true },
};
const dimension = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3, useGrouping: false });

export function ExportDialog({ project, version, layer, details, busy, error, close, save, saveOriginal, repair, onOptionsChange }) {
  const [format, setFormat] = useState('svg');
  const [sizes, setSizes] = useState({});
  const confirm = useRef(null);
  const fixedSize = sizes[format] ?? formats[format].fixed;
  const effects = format === 'animate-svg' ? details?.effects ?? [] : [];

  useEffect(() => {
    if (!busy && document.activeElement === document.body) confirm.current?.focus();
  }, [busy]);

  return <section className="modal work-dialog export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-title"
    aria-busy={busy} onKeyDown={event => { if (!busy && event.key === 'Escape') close(); }}>
    <header className="work-dialog-header">
      <span className="work-dialog-icon"><FileCode2 size={20} aria-hidden="true"/></span>
      <div className="work-dialog-heading">
        <h2 id="export-title">{layer ? '导出图层' : '导出 SVG'}</h2>
        <p title={[project, version, layer].filter(Boolean).join(' · ')}>{[project, version, layer].filter(Boolean).join(' · ')}</p>
      </div>
      <button type="button" className="icon-btn" aria-label="关闭" disabled={busy} onClick={close}><X size={17}/></button>
    </header>
    <form onSubmit={event => { event.preventDefault(); save(format, fixedSize); }}>
      <div className="work-dialog-body">
        <fieldset className="export-formats" disabled={busy} aria-describedby="export-format-description">
          <legend>导出格式</legend>
          <div className="export-segments">
            {Object.entries(formats).map(([id, option]) => <label key={id}>
              <input type="radio" name="export-format" value={id} checked={format === id} autoFocus={id === 'svg'}
                onChange={() => { setFormat(id); onOptionsChange(); }}/>
              <span>{option.label}</span>
            </label>)}
          </div>
          <p id="export-format-description">{formats[format].description}</p>
        </fieldset>
        <label className="export-size">
          <span><strong>固定画布尺寸</strong>
            <small>{fixedSize && details?.dimensions ? details.dimensions.map(value => dimension.format(value)).join(' × ') + ' px'
              : fixedSize ? '写入明确的宽度和高度' : '使用可缩放画布'}</small>
          </span>
          <input type="checkbox" role="switch" checked={fixedSize} disabled={busy} aria-label="固定画布尺寸"
            onChange={event => {
              const checked = event.target.checked;
              setSizes(previous => ({ ...previous, [format]: checked }));
              onOptionsChange();
            }}/>
        </label>
        {effects.length > 0 && <p className="export-note">
          <CircleAlert size={16} aria-hidden="true"/>
          <span>原稿包含{effects.join('、')}，请在 Animate 中核对导入效果。</span>
        </p>}
        {error && <p className="work-dialog-error error-text" role="alert">{error}</p>}
      </div>
      <footer className="work-dialog-footer">
        {repair && <button type="button" className="button" disabled={busy} onClick={repair}>从 {version} 修复导出</button>}
        <button type="button" className="button" disabled={busy} onClick={saveOriginal}>另存原始 SVG</button>
        <button type="button" className="button" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="button primary" disabled={busy} ref={confirm}><Download size={15}/>{busy ? '正在导出…' : '导出'}</button>
      </footer>
    </form>
  </section>;
}
