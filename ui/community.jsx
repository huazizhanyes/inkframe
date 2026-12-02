import React, { useEffect, useState } from 'react';
import { QrCode, RefreshCw, X } from 'lucide-react';

const loadQr = () => window.workbench['community-qr']();

export function CommunityDialog({ close }) {
  const [attempt, setAttempt] = useState(0);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    loadQr().then(source => { if (active) setImage(source); }).catch(failure => {
      if (active) setError(failure.message.includes('群二维码更新中') ? '群二维码更新中' : '暂时无法加载群二维码');
    });
    return () => { active = false; };
  }, [attempt]);

  function refresh() {
    setImage('');
    setError('');
    setAttempt(previous => previous + 1);
  }

  return <section className="modal community-modal" role="dialog" aria-modal="true" aria-labelledby="community-title"
    onKeyDown={event => { if (event.key === 'Escape') close(); }}>
    <div className="modal-title">
      <h2 id="community-title">许愿池</h2>
      <button className="icon-btn" type="button" title="关闭" aria-label="关闭" autoFocus onClick={close}><X size={16}/></button>
    </div>
    <div className="community-grid">
      <section className="community-panel" aria-labelledby="appreciation-title">
        <h3 id="appreciation-title">微信赞赏</h3>
        <div className="community-qr">
          <img src="./appreciation-qr.jpg" alt="微信赞赏码"/>
        </div>
      </section>
      <section className="community-panel" aria-labelledby="group-title">
        <h3 id="group-title">加入交流群</h3>
        <div className="community-qr" aria-busy={!image && !error}>
          {image ? <img src={image} alt="闪帧 Ai 交流群二维码" onError={() => { setImage(''); setError('暂时无法加载群二维码'); }}/>
            : <div className="community-placeholder" role={error ? 'alert' : 'status'}>
              <QrCode size={32} aria-hidden="true"/>
              <span>{error || '正在获取群二维码…'}</span>
            </div>}
        </div>
        <div className="community-footer">
          <button className="button" type="button" onClick={refresh} disabled={!image && !error}>
            <RefreshCw size={13}/>{error ? '重试' : '刷新二维码'}
          </button>
        </div>
      </section>
    </div>
  </section>;
}
