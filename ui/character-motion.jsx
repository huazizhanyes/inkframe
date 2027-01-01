import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Footprints, Pause, Play, Plus, Save, Trash2, X } from 'lucide-react';

const api = window.workbench;
const emptySettings = { stride: 58, lift: 48, speed: 12 };
const formats = [['fla', 'Adobe Animate FLA'], ['svg', '动态 SVG'], ['gif', '循环 GIF']];
const imageUrl = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
const readableError = error => String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function CharacterMotionEditor({ project, version, layers, svg, close }) {
  const [drafts, setDrafts] = useState([]);
  const [draftId, setDraftId] = useState('');
  const [name, setName] = useState('正面走路');
  const [settings, setSettings] = useState(emptySettings);
  const [preview, setPreview] = useState(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [format, setFormat] = useState('fla');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const requestId = useRef(0);
  const startFrame = useRef(0);
  const initialSvg = useMemo(() => imageUrl(svg), [svg]);
  const images = useMemo(() => preview?.poses?.map(imageUrl) ?? [], [preview]);
  const dirty = !draftId || drafts.find(item => item.id === draftId)?.name !== name.trim() ||
    Object.keys(settings).some(key => drafts.find(item => item.id === draftId)?.settings?.[key] !== settings[key]);

  useEffect(() => {
    let active = true;
    api['character-motion-list']({ id: project.id }).then(items => {
      if (!active) return;
      setDrafts(items);
      const current = items.find(item => item.version === version);
      if (current) {
        setDraftId(current.id);
        setName(current.name);
        setSettings(current.settings);
      }
    }).catch(reason => { if (active) setError(readableError(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [project.id, version]);

  useEffect(() => {
    const current = ++requestId.current;
    const timer = setTimeout(() => {
      api['character-motion-preview']({ id: project.id, version, settings }).then(result => {
        if (current !== requestId.current) return;
        setPreview(result);
        setFrame(value => Math.min(value, result.frames.length - 1));
      }).catch(reason => {
        if (current === requestId.current) setError(readableError(reason));
      });
    }, 100);
    return () => clearTimeout(timer);
  }, [project.id, version, settings]);

  useEffect(() => {
    if (!playing || !preview?.frames.length) return;
    const start = performance.now();
    startFrame.current = frame;
    let request;
    const update = now => {
      setFrame((startFrame.current + Math.floor((now - start) * preview.fps / 1000)) % preview.frames.length);
      request = requestAnimationFrame(update);
    };
    request = requestAnimationFrame(update);
    return () => cancelAnimationFrame(request);
  }, [playing, preview?.fps, preview?.frames.length]);

  function selectDraft(id) {
    const next = drafts.find(item => item.id === id);
    setDraftId(next?.id ?? '');
    setName(next?.name ?? '正面走路');
    setSettings(next?.settings ?? emptySettings);
    setFrame(0);
    setError('');
    setStatus('');
  }

  async function run(action) {
    if (busy || loading) return;
    setBusy(true);
    setError('');
    setStatus('');
    try { await action(); }
    catch (reason) { setError(readableError(reason)); }
    finally { setBusy(false); }
  }

  async function save() {
    const saved = await api['character-motion-save']({ id: project.id, version, draftId: draftId || undefined,
      name, settings });
    setDraftId(saved.id);
    setDrafts(items => [saved, ...items.filter(item => item.id !== saved.id)]);
    setName(saved.name);
    setSettings(saved.settings);
    return saved;
  }

  function exportMotion() {
    run(async () => {
      const saved = await save();
      const target = await api['character-motion-export']({ id: project.id, draft: saved.id, format });
      if (target) setStatus('已导出 ' + target);
    });
  }

  return <div className="character-motion-overlay">
    <section className="character-motion-dialog" role="dialog" aria-modal="true" aria-labelledby="character-motion-title"
      onKeyDown={event => { if (event.key === 'Escape' && !busy) close(); }}>
      <header className="character-motion-header">
        <div className="character-motion-title"><Footprints size={19}/><h2 id="character-motion-title">人物走路动作</h2>
          <span>{project.name} · v{project.versions.find(item => item.id === version)?.number ?? '?'}</span></div>
        <button className="icon-btn" type="button" aria-label="关闭动作编辑器" title="关闭" disabled={busy} onClick={close}><X size={19}/></button>
      </header>
      <div className="character-motion-body">
        <div className="character-motion-stage">
          <div className="character-motion-stagebar"><span>{playing ? '正面循环走路' : '动作预览'}</span>
            <span>{frame + 1} / {preview?.poses.length ?? 16}</span></div>
          <div className="character-motion-art">
            <img src={images[frame] ?? initialSvg} alt={project.name + ' 正面走路姿势'} draggable={false}/>
          </div>
          <div className="character-motion-transport">
            <button className="button primary" type="button" aria-label={playing ? '暂停预览' : '播放预览'}
              onClick={() => { startFrame.current = frame; setPlaying(value => !value); }}>
              {playing ? <Pause size={16}/> : <Play size={16}/>}</button>
            <input aria-label="动作帧" type="range" min="0" max={(preview?.poses.length ?? 16) - 1} value={frame}
              onPointerDown={() => setPlaying(false)} onChange={event => setFrame(Number(event.target.value))}/>
            <span>{preview?.fps ?? settings.speed} fps</span>
          </div>
        </div>
        <aside className="character-motion-controls">
          <label className="character-motion-field">动态稿
            <select value={draftId} disabled={loading || busy} onChange={event => selectDraft(event.target.value)}>
              <option value="">新建动态稿</option>
              {drafts.filter(item => item.version === version).map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="character-motion-field">动作名称
            <input value={name} maxLength={40} disabled={busy} onChange={event => setName(event.target.value)}/>
          </label>
          <label className="character-motion-range">步幅 <output>{settings.stride}</output>
            <input type="range" min="0" max="100" value={settings.stride} disabled={busy}
              onChange={event => setSettings(value => ({ ...value, stride: Number(event.target.value) }))}/>
          </label>
          <label className="character-motion-range">抬脚高度 <output>{settings.lift}</output>
            <input type="range" min="0" max="100" value={settings.lift} disabled={busy}
              onChange={event => setSettings(value => ({ ...value, lift: Number(event.target.value) }))}/>
          </label>
          <label className="character-motion-range">播放速度 <output>{settings.speed} fps</output>
            <input type="range" min="6" max="18" value={settings.speed} disabled={busy}
              onChange={event => setSettings(value => ({ ...value, speed: Number(event.target.value) }))}/>
          </label>
          <p className="character-motion-note">根据人物 SVG 的独立肢体图层生成循环关键帧。调节后可直接预览。</p>
          {error && <p className="error-text" role="alert">{error}</p>}
          {status && <p className="character-motion-status" role="status">{status}</p>}
          <div className="character-motion-actions">
            {draftId && <button className="icon-btn" type="button" title="删除动态稿" aria-label="删除动态稿" disabled={busy}
              onClick={() => run(async () => {
                if (!window.confirm('删除这个动态稿？')) return;
                await api['character-motion-remove']({ id: project.id, draft: draftId });
                setDrafts(items => items.filter(item => item.id !== draftId));
                selectDraft('');
              })}><Trash2 size={16}/></button>}
            <button className="button" type="button" disabled={busy || loading || !name.trim() || !dirty}
              onClick={() => run(async () => { await save(); setStatus('动态稿已保存'); })}><Save size={15}/>{busy ? '处理中…' : '保存动作'}</button>
            <label className="character-motion-format">导出为
              <select value={format} disabled={busy} onChange={event => setFormat(event.target.value)}>
                {formats.map(([id, label]) => <option value={id} key={id}>{label}</option>)}
              </select>
            </label>
            <button className="button primary" type="button" disabled={busy || loading || !name.trim()}
              onClick={exportMotion}><Download size={15}/>{format.toUpperCase()} 导出</button>
            <button className="button" type="button" disabled={busy} title="新建动作稿" onClick={() => selectDraft('')}><Plus size={15}/>新建</button>
          </div>
        </aside>
      </div>
    </section>
  </div>;
}
