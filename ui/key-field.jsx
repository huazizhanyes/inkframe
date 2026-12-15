import React, { useId, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export function KeyField(props) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  const label = visible ? '隐藏密钥' : '显示密钥';
  return <div className="field key-field">
    <label htmlFor={id}>API 密钥</label>
    <div><input {...props} id={id} type={visible ? 'text' : 'password'}
      onChange={event => { if (!event.target.value) setVisible(false); props.onChange(event); }} spellCheck={false} autoComplete="off"/>
      <button className="icon-btn" type="button" aria-label={label} aria-controls={id} title={props.value ? label : '可查看本次输入的密钥'}
        disabled={props.disabled || !props.value} onClick={() => setVisible(value => !value)}><Icon size={16}/></button>
    </div>
  </div>;
}
