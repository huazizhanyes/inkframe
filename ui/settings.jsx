import { KeyField } from './key-field.jsx';
import React, { useState } from 'react';
import { ArrowUpRight, Check, CircleAlert, Download, FolderOpen, RefreshCw, Search, Server, Terminal, X } from 'lucide-react';

export const defaultModels = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'];
export function modelLabel({ id, name }) {
  const match = /^(?:gpt-)?(\d+(?:\.\d+)?)-(astra|sol)$/i.exec(id);
  if (match) return match[1] + (match[2].toLowerCase() === 'sol' ? ' Sol' : ' Astra');
  return name || id;
}
const api = window.workbench;
const defaultRelay = 'https://sub2api.hzzy.top/';

const connectionStates = {
  'missing-cli': ['还未安装 Codex', '点击下方按钮，软件会下载并安装 Codex。'],
  'server-error': ['Codex 暂时无法启动', '请重新检测。若问题持续，可以重新安装 Codex。'],
  credentials: ['连接 Codex', '可使用推荐的 HZZY 中转站、自定义中转站或 ChatGPT 账号。'],
  detected: ['已检测到 Codex 配置', '可以开始绘制，也可以先验证连接。'],
  ready: ['Codex 已连接', '绘制和对话可用。'],
  unavailable: ['Codex 连接失败', '检查下方原因，再验证连接或更换配置。'],
};

function normalizedUrl(value) {
  try {
    const url = new URL(value);
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.href;
  } catch { return ''; }
}

function RelayForm({ provider, models, disabled, pending, connect, cancel }) {
  const recommended = provider.recommendedUrl || defaultRelay;
  const profile = provider.profiles?.[provider.kind];
  const [baseUrl, setBaseUrl] = useState(profile?.baseUrl ?? recommended);
  const [model, setModel] = useState(profile?.model ?? defaultModels[0]);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const address = normalizedUrl(baseUrl);
  const saved = Object.values(provider.profiles ?? {}).some(item => item.hasKey && item.baseUrl === address);

  async function submit(event) {
    event.preventDefault();
    setError('');
    const result = await connect({ kind: 'relay', baseUrl, key, model });
    if (result?.error) setError(result.error);
    else cancel();
  }

  return <form className="provider-form" onSubmit={submit}>
    <div className="relay-recommendation">
      <span className="connection-icon"><Server size={19}/></span>
      <span><b>HZZY 中转站 <span className="recommendation-tag">推荐</span></b><small>{recommended}</small></span>
      <button className="button" type="button" onClick={() => api['provider-site']()}>获取密钥<ArrowUpRight size={14}/></button>
    </div>
    <label className="field">API 基地址<input required autoFocus value={baseUrl} maxLength={1024} disabled={disabled} type="url"
      onChange={event => setBaseUrl(event.target.value)} placeholder="https://example.com/v1"/></label>
    <KeyField disabled={disabled} required={!saved}
      maxLength={4096} value={key} placeholder={saved ? '已保存 · 留空沿用' : '粘贴密钥'} onChange={event => setKey(event.target.value)}/>
    <details className="advanced-connection">
      <summary>高级设置</summary>
      <label className="field">验证模型 ID<input type="text" list="relay-models" maxLength={200} disabled={disabled} value={model}
        onChange={event => setModel(event.target.value)} placeholder="供应商提供的模型 ID"/></label>
      <datalist id="relay-models">{[...new Set([...models.filter(item => item.image).map(item => item.id), ...defaultModels])].map(id => <option value={id} key={id}/>)}</datalist>
    </details>
    <p className="privacy-note">可填其他中转站的 API 基地址。验证会通过 Codex 发送内置样例图，可能产生少量用量。</p>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="modal-actions">
      <button className="button" type="button" onClick={cancel} disabled={pending}>取消</button>
      <button className="button primary" disabled={disabled || !model.trim()}><Check size={15}/>{pending ? '正在验证…' : '验证并启用'}</button>
    </div>
  </form>;
}

export function Settings({
  status, statusError, models, modelError, visible, toggleModel, resetModels, tab, setTab, pending, busy, refreshing,
  download, installError, installCodex, setup, connect, verify, refresh, projectFolder, changeProjectFolder, managing, layerLocked, imageSettings,
}) {
  const provider = status.provider ?? {};
  const active = provider.kind ?? 'local';
  const profile = provider.profiles?.[active];
  const [query, setQuery] = useState('');
  const [issue, setIssue] = useState('');
  const disabled = pending || busy || refreshing || managing;
  const activeLabel = active === 'local' ? '本机 Codex' : active === 'recommended' ? 'HZZY 中转站' : '自定义中转站';
  const filtered = models.filter(item => (modelLabel(item) + ' ' + item.id).toLowerCase().includes(query.trim().toLowerCase()));
  const unavailable = visible.filter(id => !models.some(item => item.id === id));
  const state = statusError ? 'check-error' : status.state;
  const missing = state === 'missing-cli';
  const startupError = state === 'server-error';
  const ready = state === 'ready';
  const checking = !state || (refreshing && !pending && !status.loginPending);
  const [heading, description] = checking ? ['正在检测 Codex', '正在检查本机安装和连接。']
    : statusError ? ['检测未完成', '可以再试一次。']
    : missing && !status.automaticInstall ? ['还未安装 Codex', '当前系统需先安装 Codex，安装后应用可以重新检测。']
    : startupError && !status.automaticInstall ? ['Codex 暂时无法启动', '请重新检测，或重新配置连接。']
    : connectionStates[state];
  const canVerify = ['detected', 'ready', 'unavailable'].includes(state);
  const canConfigure = !!status.cli && state !== 'check-error' && (!startupError || !!profile);
  const installButton = (missing || startupError) && status.automaticInstall;
  const StatusIcon = ready ? Check : state === 'unavailable' || startupError || statusError ? CircleAlert : Terminal;

  async function useLocal() {
    setIssue('');
    const result = await connect({ kind: 'local' });
    if (result?.error) setIssue(result.error);
  }

  if (tab === 'relay') return <RelayForm provider={provider} models={models} disabled={disabled} pending={pending} connect={connect}
    cancel={() => setTab('connection')}/>;

  return <>
    <div className="settings-tabs segmented" aria-label="设置页面">
      <button aria-pressed={tab === 'connection'} disabled={!!download} onClick={() => setTab('connection')}>Codex 连接</button>
      <button aria-pressed={tab === 'images'} disabled={!!download} onClick={() => setTab('images')}>图片生成</button>
      <button aria-pressed={tab === 'models'} disabled={!!download} onClick={() => setTab('models')}>模型</button>
      <button aria-pressed={tab === 'storage'} disabled={!!download} onClick={() => setTab('storage')}>存储</button>
    </div>
    {tab === 'images' ? imageSettings : tab === 'storage' ? <div className="storage-settings">
      <label className="field">项目存储位置<input readOnly value={projectFolder} spellCheck={false}/></label>
      <p className="muted">参考图、分层 SVG 和历史版本都保存在这里。</p>
      <button className="button primary" disabled={!projectFolder || pending || busy || managing || layerLocked} onClick={changeProjectFolder}>
        <FolderOpen size={15}/>{managing ? '正在处理…' : '选择文件夹'}
      </button>
    </div> : tab === 'connection' ? <>
      <div className={'connection-card' + (ready ? ' ready' : '')} role="status">
        <span className="connection-icon">{download ? <RefreshCw size={19} className="connection-spinner"/> : <StatusIcon size={20}/>}</span>
        <div>
          <h3>{download || (status.loginPending ? '等待完成 ChatGPT 登录' : heading)}</h3>
          <p>{download ? '完成后会自动进入下一步。' : status.loginPending ? '请在浏览器完成登录，返回后会自动检测。' : description}</p>
          {!download && state === 'credentials' && !status.loginPending &&
            <small>推荐中转站 · {provider.recommendedUrl || defaultRelay}</small>}
          {!download && state !== 'credentials' && status.cli && <small>{activeLabel} · CLI {status.cli.version}{ready && status.verifiedModel ? ' · ' + status.verifiedModel : ''}</small>}
          {!download && profile?.baseUrl && <small>{profile.baseUrl}</small>}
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
            {installButton && <button className={missing ? 'button primary' : 'button'} disabled={disabled} onClick={installCodex}>
              <Download size={15}/>{installError ? '重试安装' : startupError ? '重新安装 Codex' : '一键安装 Codex'}
            </button>}
            {missing && !status.automaticInstall && <button className="button" disabled={disabled}
              onClick={() => setup(api['cli-install-guide'])}>查看官方安装说明</button>}
            {(missing || startupError) && status.canPickCli && <button className="button" disabled={disabled}
              onClick={() => setup(api['pick-cli'])}>选择程序</button>}
            {canConfigure && <button className={state === 'credentials' ? 'button primary' : 'button'} disabled={disabled}
              onClick={() => { setIssue(''); setTab('relay'); }}>{profile || ready ? '更换配置' : '配置中转站'}</button>}
            {active === 'local' && state === 'credentials' && <button className="button" disabled={disabled}
              onClick={() => setup(api.login)}>使用 ChatGPT 登录</button>}
            {canVerify && <button className={state === 'unavailable' ? 'button primary' : 'button'} disabled={disabled}
              title="通过 Codex 发送内置样例图，可能产生少量用量"
              onClick={() => setup(verify)}><Check size={14}/>{pending ? '正在处理…' : ready ? '重新验证' : '验证连接'}</button>}
            {canConfigure && active !== 'local' && <button className="button" disabled={disabled} onClick={useLocal}>切回本机 Codex</button>}
          </>}
        </div>
        {canVerify && !ready && <p className="privacy-note">验证会通过 Codex 发送内置样例图，可能产生少量用量。</p>}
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
