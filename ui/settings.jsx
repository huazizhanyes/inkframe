import { KeyField } from './key-field.jsx';
import React, { useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, CircleAlert, Download, FolderOpen, Gift, KeyRound, LockKeyhole, RefreshCw, Search, Server, Settings2, Terminal, Wallet, X } from 'lucide-react';

export const defaultModels = ['gpt-6.3-astra', 'gpt-6.2-astra'];
export function relayModel(profile, models) {
  if (!profile?.model) return defaultModels[0];
  if (profile.model !== 'gpt-6.2-sol' || profile.explicitModel) return profile.model;
  // Only the active relay's catalog is known. Keep working on Sol-only relays.
  if (!models?.length) return defaultModels[0];
  const available = new Set(models.filter(item => item.image).map(item => item.id));
  return defaultModels.flatMap(id => [id, id.slice(4)]).find(id => available.has(id)) ?? profile.model;
}
export function modelLabel({ id, name }) {
  const match = /^(?:gpt-)?(\d+(?:\.\d+)?)-(astra|sol)$/i.exec(id);
  if (match) return match[1] + (match[2].toLowerCase() === 'sol' ? ' Sol' : ' Astra');
  return name || id;
}
const api = window.workbench;
const defaultRelay = 'https://sub2api.hzzy.top/';

const connectionStates = {
  'missing-cli': ['还未安装 Codex', '请安装 Codex CLI，或选择本机已有的 Codex 程序。'],
  'server-error': ['Codex 暂时无法启动', '请重新检测。若问题持续，可以重新安装 Codex。'],
  credentials: ['连接 Codex', '可配置中转站，或使用 ChatGPT 登录。'],
  detected: ['已检测到 Codex 配置', '验证连接后即可使用本机 Codex 绘制。'],
  ready: ['Codex 已连接', '绘制和对话可用。'],
  unavailable: ['Codex 连接失败', '检查下方原因，再验证本机 Codex 连接。'],
};

function normalizedUrl(value) {
  try {
    const url = new URL(value);
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.href;
  } catch { return ''; }
}

function RelayBalance({ wallet }) {
  return <div className="relay-balance">
    <span><Wallet size={14}/>可用额度</span>
    <strong aria-live="polite" title={wallet?.hint}>{wallet?.label ?? '—'}</strong>
    {wallet?.unit && wallet.unit !== '额度' && <small>{wallet.unit}</small>}
    {wallet && <button type="button" className="icon-btn" title={wallet.hint || '刷新额度'} aria-label="刷新额度"
      disabled={wallet.loading} onClick={wallet.refreshBalance}><RefreshCw size={14} className={wallet.loading ? 'connection-spinner' : ''}/></button>}
  </div>;
}

function TrialNotice({ wallet }) {
  if (wallet?.state !== 'ready' || wallet.amount !== 0) return null;
  return <div className="relay-trial" role="status">
    <Gift size={19}/><span>当前额度为 0，请联系站主领取体验金。</span>
    <button type="button" onClick={wallet.openSite}>前往中转站<ArrowUpRight size={14}/></button>
  </div>;
}

function RelayForm({ provider, models, disabled, pending, connect, cancel, wallet }) {
  const recommended = provider.recommendedUrl || defaultRelay;
  const profile = provider.profiles?.[provider.kind];
  const [custom, setCustom] = useState(provider.kind === 'custom');
  const [customUrl, setCustomUrl] = useState(provider.profiles?.custom?.baseUrl ?? '');
  const baseUrl = custom ? customUrl : recommended;
  function siteModel(isCustom) {
    const kind = isCustom ? 'custom' : 'recommended';
    return relayModel(provider.profiles?.[kind], kind === provider.kind ? models : null);
  }
  const [model, setModel] = useState(() => siteModel(provider.kind === 'custom'));
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const address = normalizedUrl(baseUrl);
  const saved = Object.values(provider.profiles ?? {}).some(item => item.hasKey && item.baseUrl === address);
  const current = profile?.baseUrl === address && !key.trim() ? wallet : null;

  function selectSite(next) {
    if (next === custom) return;
    setCustom(next);
    setModel(siteModel(next));
    setKey('');
    setError('');
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    const result = await connect({ kind: 'relay', baseUrl, key, model });
    if (result?.error) setError(result.error);
    else cancel();
  }

  return <form className="provider-form" onSubmit={submit}>
    <div className="relay-switch" role="group" aria-label="选择中转站">
      <button type="button" disabled={disabled} aria-pressed={!custom} onClick={() => selectSite(false)}>
        <Server size={16}/>HZZY 中转站 <span className="recommendation-tag">推荐</span></button>
      <button type="button" disabled={disabled} aria-pressed={custom} onClick={() => selectSite(true)}>
        <Settings2 size={16}/>自定义中转站</button>
    </div>
    <div className="relay-summary">
      {custom ? <label className="field">API 基地址<input required autoFocus value={baseUrl} maxLength={1024} disabled={disabled} type="url"
        onChange={event => { setCustomUrl(event.target.value); setError(''); }} placeholder="https://example.com/v1"/></label>
        : <div className="relay-address"><b>{new URL(recommended).host}</b>
          <button type="button" onClick={() => api['provider-site']()}><KeyRound size={13}/>注册 / 获取密钥<ArrowUpRight size={13}/></button></div>}
      <RelayBalance wallet={current}/>
    </div>
    <TrialNotice wallet={current}/>
    <KeyField key={(custom ? 'custom:' : 'recommended:') + address} disabled={disabled} required={!saved} autoFocus={!custom} saved={saved}
      getSavedKey={() => api['provider-key']({ baseUrl: address })}
      maxLength={4096} value={key} placeholder="粘贴 API 密钥"
      onChange={event => { setKey(event.target.value); setError(''); }}/>
    <details className="advanced-connection">
      <summary><ChevronRight size={14}/>高级设置<span title={model}>{model}</span></summary>
      <small>Codex 通过 Responses 连接中转站，需支持图片输入和工具调用。</small>
      <label className="field">默认模型 ID<input type="text" list="relay-models" maxLength={200} disabled={disabled} value={model}
        onChange={event => setModel(event.target.value)} placeholder="供应商提供的模型 ID"/></label>
      <datalist id="relay-models">{[...new Set([...models.filter(item => item.image).map(item => item.id), ...defaultModels])].map(id => <option value={id} key={id}/>)}</datalist>
    </details>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="modal-actions">
      <small><LockKeyhole size={13}/>密钥在本机加密保存</small>
      <button className="button" type="button" onClick={cancel} disabled={pending}>取消</button>
      <button className="button primary" disabled={disabled || !model.trim() || (!saved && !key.trim()) || !baseUrl.trim()}>
        {pending ? <RefreshCw className="connection-spinner" size={15}/> : <Check size={15}/>}{pending ? '正在检查…' : '保存并启用'}</button>
    </div>
  </form>;
}

function Diagnostics() {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  async function save() {
    if (saving) return;
    setSaving(true);
    setSaved('');
    setError('');
    try { setSaved(await api['diagnostics-export']()); }
    catch { setError('诊断包保存失败，请检查剩余空间和文件夹写入权限。'); }
    finally { setSaving(false); }
  }
  return <section className="diagnostic-settings">
    <div className="connection-card">
      <span className="connection-icon"><LockKeyhole size={18}/></span>
      <div>
        <h3>本地诊断包</h3>
        <p>应用版本、系统环境、连接状态和最近 7 天内的任务记录（最多 200 条），包括任务阶段、耗时、重试次数和错误码。</p>
        <small>不含密钥、渠道地址、文件路径、提示词和图片。仅保存到本机，不会自动上传。</small>
      </div>
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="modal-actions">
      {saved && <><span role="status">已保存 {saved}</span>
        <button className="button" onClick={() => api['diagnostics-show']().catch(() => setError('无法打开所在文件夹。'))}>
          <FolderOpen size={15}/>定位文件</button></>}
      <button className="button primary" disabled={saving} onClick={save}>
        <Download size={15}/>{saving ? '正在导出…' : '导出诊断包'}</button>
    </div>
  </section>;
}

export function Settings({
  status, statusError, wallet, models, modelError, visible, toggleModel, resetModels, tab, setTab, pending, busy, refreshing,
  download, installError, installCodex, setup, connect, verify, refresh, projectFolder, changeProjectFolder, managing, layerLocked, imageSettings,
}) {
  const provider = status.provider ?? {};
  const relayUiEnabled = provider.relayEnabled === true;
  const active = provider.kind ?? 'local';
  const profile = provider.profiles?.[active];
  const defaultModel = relayModel(profile, models);
  const [query, setQuery] = useState('');
  const [issue, setIssue] = useState('');
  const disabled = pending || busy || refreshing || managing;
  const engine = status.cli?.bundled ? '内置 Codex' : '本机 Codex';
  const activeLabel = !relayUiEnabled || active === 'local' ? engine : active === 'custom' ? '自定义中转站' : 'HZZY 中转站';
  const filtered = models.filter(item => (modelLabel(item) + ' ' + item.id).toLowerCase().includes(query.trim().toLowerCase()));
  const unavailable = visible.filter(id => !models.some(item => item.id === id));
  const state = statusError ? 'check-error' : status.state;
  const missing = state === 'missing-cli';
  const startupError = state === 'server-error';
  const ready = state === 'ready';
  const checking = !state || (refreshing && !pending && !status.loginPending);
  const [heading, description] = checking ? ['正在检测连接', '正在检查绘制配置。']
    : statusError ? ['检测未完成', '可以再试一次。']
    : missing && !status.automaticInstall ? ['还未安装 Codex', '请安装 Codex CLI，或选择本机已有的 Codex 程序。']
    : startupError && !status.automaticInstall ? ['Codex 暂时无法启动', '请重新检测，或重新安装本机 Codex。']
    : connectionStates[state];
  const canVerify = ['detected', 'ready', 'unavailable'].includes(state);
  const canConfigure = relayUiEnabled && state !== 'check-error';
  const installButton = (missing || startupError) && status.automaticInstall;
  const StatusIcon = ready ? Check : state === 'unavailable' || startupError || statusError ? CircleAlert : Terminal;

  async function useLocal() {
    setIssue('');
    const result = await connect({ kind: 'local' });
    if (result?.error) setIssue(result.error);
  }

  if (tab === 'relay' && relayUiEnabled) return <RelayForm provider={provider} wallet={wallet} models={models} disabled={disabled} pending={pending} connect={connect}
    cancel={() => setTab('connection')}/>;

  return <>
    <div className="settings-tabs segmented" aria-label="设置页面">
      <button aria-pressed={tab === 'connection'} disabled={!!download} onClick={() => setTab('connection')}>绘制连接</button>
      <button aria-pressed={tab === 'images'} disabled={!!download} onClick={() => setTab('images')}>图片生成</button>
      <button aria-pressed={tab === 'models'} disabled={!!download} onClick={() => setTab('models')}>模型</button>
      <button aria-pressed={tab === 'storage'} disabled={!!download} onClick={() => setTab('storage')}>存储</button>
      <button aria-pressed={tab === 'diagnostics'} onClick={() => setTab('diagnostics')}>诊断</button>
    </div>
    {tab === 'diagnostics' ? <Diagnostics/> : tab === 'images' ? imageSettings : tab === 'storage' ? <div className="storage-settings">
      <label className="field">项目存储位置<input readOnly value={projectFolder} spellCheck={false}/></label>
      <p className="muted">参考图、分层 SVG 和历史版本保存在这里。请选择安装目录之外的文件夹，更换时可以复制已有项目。</p>
      <button className="button primary" disabled={!projectFolder || pending || busy || managing || layerLocked} onClick={changeProjectFolder}>
        <FolderOpen size={15}/>{managing ? '正在处理…' : '选择文件夹'}
      </button>
    </div> : tab === 'connection' && profile && relayUiEnabled && ready ? <div className="relay-account">
      <div className="relay-summary connection-card">
        <div className="relay-address">
          <h3>{activeLabel}<span>{engine} {status.cli?.version}</span></h3>
          <button type="button" title={profile.baseUrl} onClick={wallet.openSite}>
            <span>{profile.baseUrl}</span><ArrowUpRight size={14}/></button>
        </div>
        <RelayBalance wallet={wallet}/>
      </div>
      <TrialNotice wallet={wallet}/>
      {['quota', 'invalid'].includes(wallet.state) && <p className="privacy-note">{wallet.hint}</p>}
      <div className="relay-model">
        <span>默认模型</span><b>{defaultModel}</b>
        <small>{status.verifiedModel === defaultModel ? '绘制已验证'
          : modelError ? '暂用默认模型，首次绘制时确认' : '首次绘制时确认'}</small>
      </div>
      <details className="advanced-connection">
        <summary><ChevronRight size={14}/>绘制能力测试</summary>
        <div className="relay-test">
          <small>会发送一张内置样例图，可能消耗少量额度。</small>
          <button className="button" disabled={disabled} onClick={() => setup(verify)}>
            <Check size={14}/>{pending ? '处理中…' : '测试绘制能力'}</button>
        </div>
      </details>
      {issue && <p className="error-text" role="alert">{issue}</p>}
      <div className="modal-actions">
        <button className="button" disabled={disabled} onClick={useLocal}><Terminal size={15}/>切回本机 Codex</button>
        <button className="button primary" disabled={disabled} onClick={() => { setIssue(''); setTab('relay'); }}><Settings2 size={15}/>更换配置</button>
      </div>
    </div> : tab === 'connection' ? <>
      <div className={'connection-card' + (ready ? ' ready' : '')} role="status">
        <span className="connection-icon">{download ? <RefreshCw size={19} className="connection-spinner"/> : <StatusIcon size={20}/>}</span>
        <div>
          <h3>{download || (status.loginPending ? '等待完成 ChatGPT 登录' : heading)}</h3>
          <p>{download ? '完成后会自动进入下一步。' : status.loginPending ? '请在浏览器完成登录，返回后会自动检测。' : description}</p>
          {relayUiEnabled && !download && state === 'credentials' && !status.loginPending &&
            <small>{engine} · 推荐中转站 {provider.recommendedUrl || defaultRelay}</small>}
          {!download && state !== 'credentials' && status.cli && <small>{activeLabel} · CLI {status.cli.version}{ready && status.verifiedModel ? ' · ' + status.verifiedModel : ''}</small>}
          {!download && profile?.baseUrl && <small>{activeLabel} · {status.verifiedModel || profile.model} · {profile.baseUrl}</small>}
        </div>
      </div>
      {!checking && !download && <>
        {(statusError || (installButton && installError) || status.error || issue) &&
          <p className="error-text" role="alert">{statusError || (installButton && installError) || status.error || issue}</p>}
        <div className="connection-actions">
          {status.loginPending ? <button className="button" disabled={disabled}
            onClick={() => setup(api['cancel-login'])}>取消登录</button> : <>
            {(startupError || state === 'check-error' || (missing && !status.automaticInstall)) &&
              <button className="button primary" disabled={disabled} onClick={() => setup(api.redetect)}><RefreshCw size={13}/>重新检测</button>}
            {installButton && <button className="button" disabled={disabled} onClick={installCodex}>
              <Download size={15}/>{installError ? '重试安装' : startupError ? '重新安装 Codex' : '一键安装 Codex'}
            </button>}
            {missing && !status.automaticInstall && <button className="button" disabled={disabled}
              onClick={() => setup(api['cli-install-guide'])}>查看官方安装说明</button>}
            {(missing || startupError) && status.canPickCli && <button className="button" disabled={disabled}
              onClick={() => setup(api['pick-cli'])}>选择程序</button>}
            {canConfigure && <button className={missing || state === 'credentials' ? 'button primary' : 'button'} disabled={disabled}
              onClick={() => { setIssue(''); setTab('relay'); }}>{profile || ready ? '更换配置' : '配置中转站'}</button>}
            {active === 'local' && state === 'credentials' && <button className="button" disabled={disabled}
              onClick={() => setup(api.login)}>使用 ChatGPT 登录</button>}
            {canVerify && <button className={state === 'unavailable' ? 'button primary' : 'button'} disabled={disabled}
              title="通过当前连接发送内置样例图，可能产生少量用量"
              onClick={() => setup(verify)}><Check size={14}/>{pending ? '正在处理…' : ready ? '重新验证' : '验证连接'}</button>}
            {canConfigure && active !== 'local' && <button className="button" disabled={disabled} onClick={useLocal}>切回本机 Codex</button>}
          </>}
        </div>
        {canVerify && !ready && <p className="privacy-note">验证会通过当前连接发送内置样例图，可能产生少量用量。</p>}
      </>}
    </> : <>
      <div className="model-tools">
        <label className="model-search"><Search size={16}/><input aria-label="搜索模型" placeholder="搜索模型名称或 ID" value={query} onChange={event => setQuery(event.target.value)}/>
          {!!query && <button className="icon-btn" aria-label="清空搜索" onClick={() => setQuery('')}><X size={14}/></button>}
        </label>
        <button className="button" disabled={disabled} onClick={() => { setQuery(''); refresh(true); }}><RefreshCw size={14} className={refreshing ? 'connection-spinner' : ''}/>{refreshing ? '刷新中…' : '刷新模型'}</button>
      </div>
      <div className="model-caption"><span>{activeLabel} · {models.length} 个模型 · 已选 {models.filter(item => item.image && visible.includes(item.id)).length} 个</span>
        <button className="button" onClick={resetModels}>恢复默认</button>
      </div>
      {modelError && <p className="error-text">{modelError}</p>}
      {models.length > 0 && unavailable.length > 0 && <p className="unavailable-models">当前目录缺少 {unavailable.map(id => modelLabel({ id })).join('、')}</p>}
      <div className="model-list">
        {filtered.map(item => <label key={item.id} className="model-row">
          <span><b>{modelLabel(item)}</b><small>{item.id}{item.image ? '' : ' · 仅文本'}</small></span>
          <input type="checkbox" aria-label={'在工具栏显示 ' + modelLabel(item)} checked={visible.includes(item.id)}
            disabled={!item.image && !visible.includes(item.id)} onChange={() => toggleModel(item.id)}/>
        </label>)}
        {!filtered.length && !modelError && <div className="panel-empty">{query ? '没有匹配的模型' : '暂无模型'}</div>}
      </div>
    </>}
  </>;
}
