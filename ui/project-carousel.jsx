import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Volume2, VolumeX } from 'lucide-react';
import './project-carousel.css';

const colors = { auto: '#8565eb', character: '#3d82d3', head: '#b15ed3', expression: '#e15b83',
  prop: '#d18b34', scene: '#169a88', faithful: '#4b72d7' };

export function ProjectCarousel({ types, value, description, onChange, compact = false }) {
  const ids = Object.keys(types);
  const current = ids.indexOf(value);
  const [sound, setSound] = useState(() => localStorage.getItem('inkframe.carouselSound') !== 'off');
  const context = useRef(null);
  useEffect(() => () => { context.current?.close().catch(() => {}); }, []);

  function clickTone(direction) {
    try {
      const audio = context.current ??= new AudioContext();
      if (audio.state === 'suspended') audio.resume().catch(() => {});
      const start = audio.currentTime;
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      tone.frequency.setValueAtTime(direction > 0 ? 560 : 740, start);
      tone.frequency.exponentialRampToValueAtTime(direction > 0 ? 840 : 490, start + 0.07);
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(0.035, start + 0.008);
      volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
      tone.connect(volume).connect(audio.destination);
      tone.start(start);
      tone.stop(start + 0.13);
    } catch { /* Audio is optional. */ }
  }
  function move(offset) {
    if (!offset) return;
    onChange(ids[(current + offset + ids.length) % ids.length]);
    if (sound) clickTone(offset);
  }
  const Sound = sound ? Volume2 : VolumeX;
  const muteLabel = sound ? '关闭切换音效' : '开启切换音效';
  return <section aria-label={compact ? '首稿类型' : '项目类型'} aria-roledescription="轮播" className={'project-carousel' + (compact ? ' compact' : '')}
    style={{ '--slide-color': colors[value] }} onKeyDown={event => {
      if (!event.target.matches(':disabled') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        move(event.key === 'ArrowRight' ? 1 : -1);
      }
    }}>
    <div className="type-stage">
      {ids.map((id, i) => {
        const [label, Icon] = types[id];
        const delta = i - current;
        const offset = Math.abs(delta) > ids.length / 2 ? delta - Math.sign(delta) * ids.length : delta;
        return <button key={id} type="button" className="type-slide" data-position={offset}
          style={{ '--card-color': colors[id], '--offset': offset }} aria-hidden="true" tabIndex={-1}
          disabled={Math.abs(offset) > 1} onClick={() => move(offset)}>
          <span className="type-symbol"><Icon size={compact ? 22 : 34} strokeWidth={1.7}/></span><strong>{label}</strong>
        </button>;
      })}
      <button type="button" className="type-arrow prev" aria-label="上一个类型" title={types[ids.at(current - 1)][0]} onClick={() => move(-1)}><ChevronLeft size={19}/></button>
      <button type="button" className="type-arrow next" aria-label="下一个类型" title={types[ids[(current + 1) % ids.length]][0]} onClick={() => move(1)}><ChevronRight size={19}/></button>
    </div>
    <div className="type-controls">
      <small aria-hidden="true">{String(current + 1).padStart(2, '0')} / {String(ids.length).padStart(2, '0')}</small>
      <div>{ids.map((id, i) => <button type="button" key={id} aria-label={(compact ? '首稿：' : '') + types[id][0]} title={types[id][0]}
        aria-pressed={id === value} onClick={() => move(i - current)}/>)}</div>
      <button className="icon-btn" type="button" aria-label={muteLabel} title={muteLabel} onClick={() => {
        setSound(!sound);
        localStorage.setItem('inkframe.carouselSound', sound ? 'off' : 'on');
        if (!sound) clickTone(1);
      }}><Sound size={15}/></button>
    </div>
    {!compact && <p aria-live="polite" aria-atomic="true"><span>{types[value][0]}：</span>{description}</p>}
  </section>;
}
