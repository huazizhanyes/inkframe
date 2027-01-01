import React, { useEffect, useState } from 'react';
import { Check, ImagePlus, NotebookText, Pencil, Plus, Trash2, X } from 'lucide-react';
import { checkImageSize } from '../desktop/image-size.cjs';
import { fiveViewSetting, styles, findStyle, stylePrompt, angles, moods, defaults, expressionPlan, restorePrompt } from '../desktop/studio-templates.cjs';
import './studio-tools.css';

const api = window.workbench;
const message = e => String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '');

export async function readReference(file) {
  if (file.size > 15 * 1024 * 1024 || !['image/png','image/jpeg','image/webp'].includes(file.type))
    throw new Error('每张参考图须为 15 MB 以内的 PNG、JPEG 或 WebP 图片。');
  checkImageSize(new Uint8Array(await file.arrayBuffer()));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ src: reader.result, name: file.name });
    reader.onerror = () => reject(new Error('读取参考图失败。'));
    reader.readAsDataURL(file);
  });
}

export function StyleChooser({ apply, current, expression }) {
  const [preview, setPreview] = useState(findStyle(current) || styles[0]);
  return <>
    <p className="tool-note">{expression ? '只应用五官画法，保留已选的视角和情绪。' :
      '画风可以搭配设定和参考图。请在输入框里描述想画的内容、构图和动作。'}悬停预览，点击选择。</p>
    <div className="style-list">{styles.map(style =>
      <button key={style.title} aria-pressed={current === style.title}
        onMouseEnter={() => setPreview(style)} onFocus={() => setPreview(style)}
        onClick={() => apply(style.title)}>
        <span className="style-strip">{style.colors.map(color => <i key={color} style={{ background: color }}/>)}</span>
        <b>{style.title}</b><small>{style.caption}</small>
      </button>)}</div>
    <div className="style-preview"><b>{preview.title} · 提示词预览</b>
      <p key={preview.title}>{stylePrompt(preview, expression)}</p></div>
  </>;
}

export function ExpressionChooser({ initial, apply, fiveViews }) {
  const [choice, setChoice] = useState(initial || defaults);
  const { direction, rows } = choice;
  const { count, layout } = expressionPlan(choice);
  const change = rows => setChoice({ ...choice, rows });
  const update = (index, cells) => change(rows.map((row, i) => index === i ? cells : row));
  return <div className="expression-chooser">
    <div className="tool-line"><strong>非正面朝向</strong>
      {['右','左'].map(side => <button key={side} aria-pressed={direction === side}
        onClick={() => setChoice({ ...choice, direction: side })}>朝画面{side}侧</button>)}
      <button className="tool-push" onClick={() => change(defaults().rows)}>常用七种</button>
      <button onClick={() => change(rows.map(() => []))}>清空</button>
    </div>
    <p className="tool-note">每行一个角度，点击情绪名称可整列勾选。只画眉眼鼻嘴，去掉头发、脸部轮廓和身体。</p>
    {fiveViews && <p className="tool-note">应用表情后将替换五视角设定图，保留画风和上传的参考图。</p>}
    <table><thead><tr><th>视角</th>{moods.map(mood => {
      const all = rows.every(row => row.includes(mood));
      return <th key={mood}><button aria-pressed={all} onClick={() => change(rows.map(row => all ?
        row.filter(value => value !== mood) : [...new Set([...row, mood])]))}>{mood}</button></th>;
    })}</tr></thead>
    <tbody>{angles.map((angle, i) => <tr key={angle}>
      <th><button title="全选或清空此视角" onClick={() => update(i, rows[i].length === moods.length ? [] : [...moods])}>{angle}</button></th>
      {moods.map(mood => <td key={mood}><label><input type="checkbox" aria-label={angle + '·' + mood} checked={rows[i].includes(mood)}
        onChange={e => update(i, e.target.checked ? [...rows[i], mood] : rows[i].filter(item => item !== mood))}/><Check size={16}/></label></td>)}
    </tr>)}</tbody></table>
    <div className="expression-layout"><b>排版预览</b>{layout.map(line => <p key={line}>{line}</p>)}
      {!count && <p>请勾选要生成的表情。</p>}</div>
    <footer><small>{count > 21 ? '单张表情较多，细节可能变小，建议减少勾选或提高分辨率。' : '建议用清晰正脸作第一张参考图，其他图片仅辅助视角和表情。'}</small>
      <button className="button primary" disabled={!count} onClick={() => apply(choice)}>应用 {count} 组表情</button></footer>
  </div>;
}

function PhotoInput({ reference, change, Image, busy, run }) {
  return <div className="tool-photo">
    {reference ? <Image reference={reference}/> : <ImagePlus size={30}/>}
    <label className="button">{reference ? '更换图片' : '选择图片'}
      <input hidden type="file" disabled={busy} accept="image/png,image/jpeg,image/webp"
        onChange={e => { const file = e.target.files[0]; e.target.value = ''; if (file) run(async () => change(await readReference(file))); }}/>
    </label>
    {reference && <button type="button" disabled={busy} className="icon-btn" aria-label="移除图片" onClick={() => change(null)}><X size={15}/></button>}
  </div>;
}

function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(fn) {
    setError(''); setBusy(true);
    try { await fn(); } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return { error, busy, run };
}

export function SettingsChooser({ references, Image, apply, current, expression, updateCurrent }) {
  const [settings, setSettings] = useState([]);
  const [editing, setEditing] = useState(null);
  const [confirm, setConfirm] = useState('');
  const { error, busy, run } = useAction();
  const read = id => api['studio-person']({ op: 'read', id });
  useEffect(() => { run(async () => setSettings(await api['studio-person']())); }, []);
  async function save() {
    let src = editing.photo?.src;
    if (editing.photo?.id) src = await api['image-view'](editing.photo);
    setSettings(await api['studio-person']({ op: 'save', id: editing.id, name: editing.name,
      description: editing.description, data: src?.split(',')[1] }));
    setEditing(null);
    if (editing.id && editing.id === current) updateCurrent(await read(editing.id));
  }
  return <>
    {editing ? <form onSubmit={e => { e.preventDefault(); run(save); }}>
      <PhotoInput Image={Image} reference={editing.photo} busy={busy} run={run} change={photo => setEditing({ ...editing, photo })}/>
      <label>设定名称<input required maxLength={40} value={editing.name} placeholder="例如，雨夜街角" onChange={e => setEditing({ ...editing, name: e.target.value })}/></label>
      <label>设定描述<textarea maxLength={1500} value={editing.description} placeholder="例如，街角有一间红瓦小店，门口挂着暖黄色灯笼"
        onChange={e => setEditing({ ...editing, description: e.target.value })}/></label>
      <p className="tool-note">填写描述或上传一张参考图，设定会保存在本机。应用图片时会占用一个参考图名额。</p>
      <footer><button type="button" className="button" disabled={busy} onClick={() => setEditing(null)}>取消</button>
        <button className="button primary" disabled={busy || !editing.name.trim() || !(editing.photo || editing.description.trim())}>保存设定</button></footer>
    </form> : <>
      <div className="people-list">
        <div className="five-view-setting">
          <img src="five-view.jpg" alt="五视角排版示例，正面、正侧面、侧面、背侧面、背面"/>
          <span><b>{fiveViewSetting.name}<em>系统内置</em></b>
            <small>{fiveViewSetting.description}</small>
            {expression && <small>应用后将替换当前的三视角表情。</small>}
          </span>
          <button className="button" aria-pressed={current === fiveViewSetting.id} disabled={busy}
            onClick={() => run(() => apply(fiveViewSetting))}>{current === fiveViewSetting.id && <Check size={13}/>}应用</button>
        </div>
        {settings.map(setting => <div key={setting.id}>
          {setting.thumb ? <img src={setting.thumb} alt=""/> : <NotebookText size={23}/>}
          <span><b>{setting.name}</b><small>{setting.description || '图片参考'}</small></span>
          <button disabled={busy} title="编辑设定" aria-label="编辑设定" onClick={() => run(async () => {
            const data = await read(setting.id);
            setEditing({ ...setting, photo: data.src ? { src: data.src } : null }); setConfirm('');
          })}><Pencil size={15}/></button>
          <button disabled={busy} aria-label={confirm === setting.id ? '确认删除' : '删除设定'} onClick={() => {
            if (confirm !== setting.id) return setConfirm(setting.id);
            run(async () => {
              setSettings(await api['studio-person']({ op: 'remove', id: setting.id }));
              if (setting.id === current) updateCurrent(null);
              setConfirm('');
            });
          }}>{confirm === setting.id ? '确认删除' : <Trash2 size={15}/>}</button>
          <button className="button" aria-pressed={current === setting.id} disabled={busy} onClick={() => run(async () => apply(await read(setting.id)))}>
            {current === setting.id && <Check size={13}/>}应用</button>
        </div>)}
      </div>
      <footer><small>可保存人物、场景或道具等自定义设定。</small>
        <button className="button primary" disabled={busy} onClick={() => {
          setConfirm(''); setEditing({ name: '', description: '', photo: references[0] });
        }}><Plus size={14}/>新建设定</button></footer>
    </>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </>;
}

export function Enhance({ initial, Image, submit, pending, profile }) {
  const [reference, setReference] = useState(initial);
  const [local, setLocal] = useState(false);
  const [scale, setScale] = useState(2);
  const [resolution, setResolution] = useState('2K');
  const [extra, setExtra] = useState('');
  const { error, busy, run } = useAction();
  return <div className="enhance">
    <div className="tool-line"><button aria-pressed={!local} onClick={() => setLocal(false)}>AI 重绘修复</button>
      <button aria-pressed={local} onClick={() => setLocal(true)}>本地放大</button></div>
    <p className="tool-note">{local ? '按原比例放大像素，不补画细节，不调用生图渠道。' : '发送一张原图到当前生图渠道，修复模糊与断线。可能改变细节，实际尺寸以返回结果为准。'}</p>
    <PhotoInput Image={Image} reference={reference} change={setReference} busy={busy} run={run}/>
    <div className="tool-line"><strong>{local ? '放大倍数' : '目标清晰度'}</strong>
      {local ? [2, 4].map(n => <button aria-pressed={n === scale} key={n} onClick={() => setScale(n)}>{n}×</button>) :
        ['2K','4K'].map(n => <button aria-pressed={resolution === n} key={n} onClick={() => setResolution(n)}>{n}</button>)}</div>
    {!local && <label>补充修复要求（可选）<textarea maxLength={1500} placeholder="例如，保留原画线宽，重点修复眼睛和发丝" value={extra} onChange={e => setExtra(e.target.value)}/></label>}
    {error && <p className="error-text" role="alert">{error}</p>}
    <footer><small>{local ? '原图保留，另存 PNG' : (profile?.name || '未配置生图渠道') + ' · 单独生成新图'}</small>
      <button className="button primary" disabled={pending || busy || !reference} onClick={() => submit({
        mode: local ? 'upscale' : 'restore', scale: local ? scale : undefined, source: [reference],
        prompt: local ? '本地放大 ' + scale + '×' : restorePrompt(resolution, extra),
      })}>{pending ? '等待当前任务完成' : local ? '开始放大' : profile ? '开始重绘' : '设置生图渠道'}</button></footer>
  </div>;
}
