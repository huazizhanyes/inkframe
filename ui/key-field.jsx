import React, { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export function KeyField({ saved, getSavedKey, value, onChange, placeholder, ...props }) {
  const id = useId();
  const [showInput, setShowInput] = useState(false);
  const [revealed, setRevealed] = useState('');
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const reuse = saved && !value;
  const visible = reuse ? !!revealed : showInput;
  const Icon = visible ? EyeOff : Eye;
  const label = visible ? '隐藏密钥' : '显示密钥';
  useEffect(() => {
    function conceal() {
      request.current++;
      setRevealed('');
      setShowInput(false);
      setReading(false);
    }
    function visibility() { if (document.hidden) conceal(); }
    window.addEventListener('blur', conceal);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      request.current++;
      window.removeEventListener('blur', conceal);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  async function toggle() {
    if (!reuse) { setShowInput(!showInput); return; }
    if (revealed) { setRevealed(''); return; }
    const token = ++request.current;
    setReading(true);
    setFailed(false);
    try {
      // Revealing a stored key never puts it into the replacement form.
      const key = await getSavedKey();
      if (!key) throw new Error();
      if (request.current === token) setRevealed(key);
    } catch { if (request.current === token) setFailed(true); }
    finally { if (request.current === token) setReading(false); }
  }
  return <div className="field key-field">
    <label htmlFor={id}>API 密钥</label>
    <div><input {...props} id={id} value={reuse ? revealed : value} type={visible ? 'text' : 'password'}
      readOnly={reading || !!revealed} aria-describedby={reuse ? id + '-saved' : undefined}
      placeholder={reuse ? '••••••••••••••••' : placeholder}
      onChange={event => {
        if (!event.target.value) setShowInput(false);
        setFailed(false);
        onChange(event);
      }} spellCheck={false} autoComplete="off"/>
      {reuse && <span className="saved-key" id={id + '-saved'}>{visible ? '收起后可替换' : '已保存'}</span>}
      <button className="icon-btn" type="button" aria-label={label} aria-controls={id} title={label}
        disabled={props.disabled || reading || (!value && !(reuse && getSavedKey))} onClick={toggle}><Icon size={16}/></button>
    </div>
    {failed && <small className="error-text" role="alert">无法读取已保存的密钥，请重试或输入新密钥。</small>}
  </div>;
}
