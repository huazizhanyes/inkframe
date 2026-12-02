import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, Film, Pause, Play, Plus, Save, Sparkles, Trash2, X } from 'lucide-react';

const api = window.workbench;
const formats = [['fla', 'Animate 工程（FLA）'], ['svg', '动态 SVG'], ['gif', '循环 GIF']];
const labels = ['定稿嘴型', '说话嘴型', '说话 · 眨眼'];
const errorText = error => String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const imageUrl = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

function findMouth(layers) {
  return layers.find(layer => /^(mouth|lips)$/i.test(layer.id))?.id
    ?? layers.find(layer => /(?:^|[-_])(?:mouth|lips?)(?:[-_]|$)|嘴|口型/i.test(layer.id + ' ' + layer.label))?.id ?? '';
}

export function MotionEditor({ project, version, layers, svg, model, connectionAction, close }) {
  const [drafts, setDrafts] = useState([]);
  const [draft, setDraft] = useState(null);
  const [name, setName] = useState('');
  const [layer, setLayer] = useState(() => findMouth(layers));
  const [blink, setBlink] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [resumeFailed, setResumeFailed] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState(0);
  const [format, setFormat] = useState('fla');
  const closeButton = useRef(null);
  const frameAtPlay = useRef(0);
  const draftVersion = draft?.version ?? version;
  const canGenerate = draftVersion === version && version === project.finalVersion;
  const source = project.versions.find(item => item.id === draftVersion);
  const frames = preview?.frames ?? [];
  const imageUrls = useMemo(() => (preview?.poses ?? (draftVersion === version && svg ? [svg] : [])).map(imageUrl), [preview, draftVersion, version, svg]);
  const activePose = frames[frame] ?? 0;
  const locked = loading || busy || generating;
  const dirty = !!draft && name.trim() !== draft.name;

  function show(next) {
    frameAtPlay.current = 0;
    setFrame(0);
    setPlaying(false);
    setPreview(null);
    setDraft(next);
    setName(next?.name ?? '');
    setLayer(next?.layer ?? findMouth(layers));
    setBlink(!!next?.eyes?.length);
    setPrompt('');
    setResumeFailed(false);
  }

  useEffect(() => {
    let active = true;
    closeButton.current?.focus();
    api['motion-list']({ id: project.id }).then(existing => {
      if (!active) return;
      setDrafts(existing);
      show(existing.find(item => item.version === version) ?? (version === project.finalVersion ? null : existing[0] ?? null));
    }).catch(error => { if (active) setError(errorText(error)); })
      .finally(() => { if (active) setLoading(false); });
    const unsubscribe = api.events(event => {
      if (!active || event.kind !== 'motion-finished') return;
      setGenerating(false);
      setStopping(false);
      if (event.status !== 'completed' || !event.draft) {
        if (event.status === 'interrupted') setStatus('已停止生成');
        else setError(event.message || 'Codex 未完成生成，可以重试。');
        return;
      }
      const next = event.draft;
      setDrafts(items => [next, ...items.filter(item => item.id !== next.id)]);
      show(next);
      setPlaying(true);
      setStatus('已生成并保存');
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!draft) return;
    let active = true;
    setPreview(null);
    api['motion-preview']({ id: project.id, draft: draft.id })
      .then(result => { if (active) setPreview(result); })
      .catch(error => { if (active) setError(errorText(error)); });
    return () => { active = false; };
  }, [draft?.id, draft?.artwork, project.id]);

  useEffect(() => {
    if (!playing || !frames.length) return;
    let request;
    const started = performance.now();
    const update = now => {
      setFrame((frameAtPlay.current + Math.floor(Math.max(0, now - started) * draft.fps / 1000)) % frames.length);
      request = requestAnimationFrame(update);
    };
    request = requestAnimationFrame(update);
    return () => cancelAnimationFrame(request);
  }, [playing, draft?.fps, frames.length]);

  async function perform(action) {
    if (locked) return;
    setBusy(true);
    setError('');
    setStatus('');
    try { await action(); } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }

  async function persist() {
    if (!dirty) return;
    const saved = await api['motion-save']({ id: project.id, draft: draft.id, name: name.trim() });
    setDrafts(items => items.map(item => item.id === saved.id ? saved : item));
    setDraft(saved);
    setName(saved.name);
  }

  function selectDraft(id) {
    perform(async () => {
      await persist();
      show(drafts.find(item => item.id === id) ?? null);
    });
  }

  function generate(fresh = false) {
    if (locked || !canGenerate || !layer) return;
    if (!model) { close(); connectionAction(); return; }
    setError('');
    setStatus('');
    setResumeFailed(false);
    setPlaying(false);
    setGenerating(true);
    (async () => {
      try {
        await persist();
        const result = await api['motion-generate']({ id: project.id, version, model, layer, blink,
          prompt, draftId: draft?.id, fresh });
        if (result?.resumeFailed) {
          setError(result.message);
          setResumeFailed(true);
          setGenerating(false);
        }
      } catch (error) {
        setError(errorText(error));
        setGenerating(false);
      }
    })();
  }

  function seek(next) { setPlaying(false); frameAtPlay.current = next; setFrame(next); }
  function toggle() { frameAtPlay.current = frame; setPlaying(!playing); }
  function goBack() { perform(async () => { await persist(); close(); }); }
  const ready = !!frames.length;
  return <div className="motion-overlay">
    <section className="motion-editor" role="dialog" aria-modal="true" aria-labelledby="motion-title" onKeyDown={event => {
      if (event.key === 'Escape' && !locked) goBack();
    }}>
      <header className="motion-header">
        <div className="motion-title"><Film size={19}/><h2 id="motion-title">动态表情</h2></div>
        <span className="motion-project">{project.name}{source && ' · 基于 v' + source.number}</span>
        <div className="motion-header-actions">
          {draft && <>
            <button className="button" disabled={locked || !dirty || !name.trim()} onClick={() => perform(async () => { await persist(); setStatus('已保存'); })}><Save size={15}/>保存</button>
            <button className="icon-btn motion-delete" type="button" aria-label="删除动态稿" title="删除动态稿" disabled={locked} onClick={() => perform(async () => {
              if (!await api['motion-remove']({ id: project.id, draft: draft.id })) return;
              const remaining = drafts.filter(item => item.id !== draft.id);
              setDrafts(remaining);
              show(version === project.finalVersion ? null : remaining[0] ?? null);
            })}><Trash2 size={16}/></button>
          </>}
          <button className="icon-btn motion-close" type="button" ref={closeButton} aria-label="关闭动态表情" title="关闭动态表情" disabled={locked} onClick={goBack}><X size={20}/></button>
        </div>
      </header>
      <div className="motion-body">
        <div className="motion-stage">
          <div className="motion-stage-bar"><span>{ready ? labels[activePose] : '定稿预览'}</span>{ready && <span>{frame + 1} / {frames.length}</span>}</div>
          <div className="motion-art">
            {imageUrls.length ? <div className="motion-paper">
              {imageUrls.map((url, index) => <img key={index} className={index === activePose ? 'visible-pose' : ''} src={url} draggable={false} alt={labels[index] + '预览'}/>)}
            </div> : <Film className="motion-empty-icon" size={38} strokeWidth={1.2}/>}
          </div>
          <div className="motion-transport">
            <button type="button" className="button primary motion-play" disabled={!ready} aria-label={playing ? '暂停预览' : '播放预览'} onClick={toggle}>
              {playing ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}
            </button>
            <div className="motion-timeline" aria-label="六帧时间轴">
              {Array.from({ length: 6 }, (_, index) => {
                const keyframe = ready && (index === 0 || frames[index] !== frames[index - 1]);
                return <button key={index} type="button" disabled={!ready} className={keyframe ? 'motion-key' : ''} aria-current={ready && frame === index ? 'step' : undefined}
                  aria-label={'第 ' + (index + 1) + ' 帧' + (keyframe ? '，关键帧' : '')} onClick={() => seek(index)}>
                  <span>{index + 1}</span>{keyframe && <b>{['定稿', '说话', '眨眼'][frames[index]]}</b>}
                </button>;
              })}
            </div>
          </div>
        </div>
        <aside className="motion-panel">
          {drafts.length > 0 && <div className="motion-draft-row">
            <label className="motion-select"><span>动态稿</span><select value={draft?.id ?? ''} disabled={locked} onChange={event => selectDraft(event.target.value)}>
              <option value="" disabled={version !== project.finalVersion}>新建动态稿</option>
              {drafts.map(item => <option key={item.id} value={item.id}>{item.name} · v{project.versions.find(version => version.id === item.version)?.number ?? '?'}</option>)}
            </select><ChevronDown size={13}/></label>
            {version === project.finalVersion && <button className="icon-btn" title="新建动态稿" aria-label="新建动态稿" disabled={!draft || locked} onClick={() => selectDraft('')}><Plus size={16}/></button>}
          </div>}
          {draft && <label className="motion-select"><span>名称</span><input aria-label="动态稿名称" value={name} disabled={locked} maxLength={40} onChange={event => setName(event.target.value)}/></label>}
          {draft && !draft.artwork && <p className="motion-placeholder muted">此稿使用旧版嘴型。用 Codex 重新生成后即可预览和导出。</p>}
          {canGenerate && <div className="motion-controls">
            <label className="motion-select">嘴型图层<select value={layer} disabled={locked} onChange={event => setLayer(event.target.value)}>
              <option value="" disabled>选择嘴型图层</option>
              {layers.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select><ChevronDown size={13}/></label>
            <label className="motion-check"><input type="checkbox" checked={blink} disabled={locked} onChange={event => setBlink(event.target.checked)}/>同时眨眼</label>
            <label className="motion-select">动作要求（选填）<textarea value={prompt} disabled={locked} rows={3} maxLength={2000}
              placeholder="例如：嘴张小一点，保留上唇高光" onChange={event => setPrompt(event.target.value)}/></label>
            {generating ? <div className="motion-generating" role="status"><span>Codex 正在绘制…</span><button type="button" className="button" disabled={stopping} onClick={() => {
              setStopping(true);
              api.stop().catch(error => { setStopping(false); setError(errorText(error)); });
            }}>{stopping ? '正在停止…' : '停止'}</button></div>
              : <button type="button" className="button primary" disabled={!layer || locked || (dirty && !name.trim())} onClick={() => generate()}>
                <Sparkles size={15}/>{!model ? '设置 Codex 模型' : draft?.artwork ? '重新生成' : '生成动态'}
              </button>}
            {resumeFailed && <button className="button" disabled={locked} onClick={() => generate(true)}>新建项目会话后生成</button>}
          </div>}
          {!canGenerate && !draft && !loading && <p className="motion-placeholder muted">请先将一个表情版本设为定稿。</p>}
          <div className="motion-feedback" aria-live="polite">
            {error && <p className="error-text" role="alert">{error}</p>}
            {status && <span>{status}</span>}
          </div>
          {draft?.artwork && <div className="motion-export">
            <label className="motion-select">导出格式<select value={format} disabled={locked} onChange={event => setFormat(event.target.value)}>
              {formats.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select><ChevronDown size={13}/></label>
            <button type="button" className="button primary" disabled={locked || !ready || !name.trim()} onClick={() => perform(async () => {
              await persist();
              if (await api['motion-export']({ id: project.id, draft: draft.id, format })) setStatus('已导出 ' + format.toUpperCase());
            })}><Download size={15}/>导出</button>
          </div>}
        </aside>
      </div>
    </section>
  </div>;
}
