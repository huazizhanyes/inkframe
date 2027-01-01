import React, { useEffect, useId, useRef, useState } from 'react';
import { penPaths } from './pen-paths.cjs';
import './drawing-pen.css';

export function useDrawingFocus(task, enabled) {
  const previous = useRef(null);
  const [focus, setFocus] = useState(null);
  const valid = enabled && !!task?.previewAt && task.phase === 'drafting';
  const run = task?.runId, at = task?.previewAt, preview = task?.preview, next = task?.nextLayer;
  useEffect(() => {
    if (!valid) {
      previous.current = null;
      setFocus(null);
      return;
    }
    // Let the real preview render first. A newer frame cancels pending work.
    const timer = requestAnimationFrame(() => {
      try {
        const prior = previous.current?.run === run ? previous.current.groups : null;
        const { groups, ...motion } = penPaths(preview, prior, next);
        previous.current = { run, groups };
        setFocus({ ...motion, run, at, preview });
      } catch {
        previous.current = null;
        setFocus(null);
      }
    });
    return () => cancelAnimationFrame(timer);
  }, [valid, run, at, preview, next]);
  return valid && focus?.run === run && focus.at === at && focus.preview === preview ? focus : null;
}

export const penStyles = [
  { id: 'titanium', label: '钛银数位笔', accent: '#6584a2', finish: ['#738698', '#f5fcff', '#c1cfdd', '#8192a9'] },
  { id: 'onyx', label: '曜黑金尖笔', accent: '#c29445', finish: ['#10131c', '#62616b', '#20222a', '#070b10'] },
  { id: 'jade', label: '青玉毛笔', accent: '#3f977f', finish: ['#175249', '#ade6cc', '#559c86', '#164e49'] },
  { id: 'glass', label: '冰透玻璃笔', accent: '#9282d6', finish: ['#8174c5', '#f7feff', '#a1dff6', '#9e7bd5'] },
];

// All four tips share the same origin (10, 63) in both the picker and canvas.
export function Stylus({ variant }) {
  const id = useId();
  const { finish } = penStyles.find(item => item.id === variant) ?? penStyles[0];
  const body = 'url(#' + id + ')';
  const gold = 'url(#' + id + '-gold)';
  return <svg className="drawing-stylus" width="16" height="51.2" viewBox="0 0 20 64" fill="none"
    strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <defs>
      <linearGradient id={id}>
        {finish.map((color, index) => <stop key={index} offset={[0, .3, .65, 1][index]} stopColor={color}/>)}
      </linearGradient>
      <linearGradient id={id + '-gold'}>
        <stop stopColor="#94602c"/><stop offset=".3" stopColor="#fff0b9"/><stop offset=".72" stopColor="#e4ac54"/><stop offset="1" stopColor="#975f2f"/>
      </linearGradient>
    </defs>
    {variant === 'onyx' ? <>
      <path d="M5 43 3.5 10Q3 1 10 1t6.5 9L15 43z" fill={body} stroke="#1b1a20"/>
      <path d="M4 9h12M5 32h10M5 42h10" stroke={gold} strokeWidth="2.6"/>
      <path d="M13 9v15" stroke="#e4bb72" strokeWidth="1.6"/><circle cx="13" cy="24.5" r="1.5" fill="#f3ca7f"/>
      <path d="M6 44h8l1.3 7L10 63 4.7 51z" fill={gold} stroke="#81592d"/>
      <path d="M7 47 6.6 51 10 59l3.4-8-.4-4M10 52v10" stroke="#754820" strokeWidth=".8"/>
      <circle cx="10" cy="51" r="1.35" fill="#513321"/>
    </> : variant === 'jade' ? <>
      <path d="M10 8C3 0 17 0 10 8Z" stroke="#835535" strokeWidth="2"/>
      <path d="M6.5 7h7l1.4 36H5z" fill={body} stroke="#285b51"/>
      <path d="M6.3 8h7.4M5.8 36h8.4M5 43h10" stroke={gold} strokeWidth="3"/>
      <path d="M6 39h8" stroke="#26332f" strokeWidth="2"/>
      <path d="M5 45c-1 8 3 12 5 18 0-5 9-9 5-18Z" fill="#302734" stroke="#1f1821"/>
      <path d="M5 45h10q.8 5-1.2 7l-1-3-1.8 3-2-3-1.5 2Q5 50 5 45" fill="#f1dfbb"/>
      <path d="M7 48q0 5 3 9" stroke="#fff" strokeOpacity=".45"/>
    </> : variant === 'glass' ? <>
      <path d="M10 1q9 4 4 12c-6 11 6 17-.6 27H6.6C0 30 12 24 6 13Q1 5 10 1Z" fill={body} fillOpacity=".85" stroke="#7262a3"/>
      <path d="M6.8 7q6 7 1.2 18t1 12M13 6q-6 8-1 19t-1 12" stroke="#f4ffff" strokeWidth="1.5"/>
      <path d="M7 42q-5 6 3 21 8-15 3-21Z" fill={body} stroke="#7a6bb1"/>
      <path d="m6 47 7-3m-7 7 8-4m-7 7 6-3m-5 6 4-2" stroke="#7d73b3" strokeWidth="1.3"/>
      <ellipse cx="10" cy="41" rx="6.3" ry="2.8" fill={body} stroke="#685c94"/>
      <path d="M7.5 5 9 4M7 40l2-.5" stroke="white" strokeWidth="1.8"/>
    </> : <>
      <path d="M5 49V6a5 5 0 0 1 10 0v43l-5 11z" fill={body} stroke="#536581" strokeWidth="1.2"/>
      <path d="M5 9h10M5 46h10" stroke="#485874" strokeWidth="2"/>
      <path d="M5.8 11h8.4M5.8 48h8.4M7 16v19" stroke="white" strokeOpacity=".9"/>
      <rect x="10.5" y="16" width="2.7" height="11" rx="1.35" fill="#59718a"/>
      <circle cx="11.9" cy="31" r="1.3" fill="#3c87b2"/>
      <path d="m8 56 2 7 2-7z" fill="#354861" stroke="#354861"/>
    </>}
  </svg>;
}

export function RestingPen({ variant }) {
  return <span aria-hidden="true" data-pen={variant} className="resting-pen"><Stylus variant={variant}/></span>;
}

function DrawingHighlight({ focus }) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    // A planned layer guides the pen but is not an actual change.
    const remaining = focus?.at + 1250 - Date.now();
    if (!focus?.changed || !(remaining > 0)) { setActive(false); return; }
    setActive(true);
    const timer = setTimeout(() => setActive(false), remaining);
    return () => clearTimeout(timer);
  }, [focus]);
  if (!active || !focus?.changed) return null;
  return <svg key={focus.at} className="drawing-highlight" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
    {focus.actual.map((stroke, index) => <polyline key={index} pathLength="1"
      points={stroke.points.map(point => point.x * 1000 + ',' + point.y * 1000).join(' ')}/>)}
  </svg>;
}
const ease = t => t * t * (3 - 2 * t);
function along(points, position) {
  const n = position * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(n));
  const a = points[index], b = points[index + 1];
  return { x: a.x + (b.x - a.x) * (n - index), y: a.y + (b.y - a.y) * (n - index) };
}

// These short gestures illustrate the last changed and explicitly planned
// regions. They never reveal, mask, queue, or write back any artwork.
function gesture(strokes, time) {
  const cycle = Math.floor(time / 2250);
  const t = time / 2250 - cycle;
  const stroke = strokes[cycle % strokes.length];
  const start = (cycle * .273) % .62;
  const span = .27 + .09 * Math.sin(cycle * 2.3);
  const end = along(stroke.points, start + span);
  if (t < .68) {
    const ratio = ease(t / .68);
    const point = along(stroke.points, start + span * ratio);
    return { ...point, id: stroke.id, lift: 0, tilt: 38 + 5 * Math.sin(t * 6.8 + cycle) };
  }
  const target = strokes[(cycle + 1) % strokes.length];
  const to = along(target.points, ((cycle + 1) * .273) % .62);
  const u = ease((t - .68) / .32);
  return { x: end.x + (to.x - end.x) * u, y: end.y + (to.y - end.y) * u,
    id: u < .5 ? stroke.id : target.id, lift: Math.sin(u * Math.PI), tilt: 38 + 6 * Math.sin(u * Math.PI) };
}

export function DrawingPen({ focus, zoom, variant }) {
  const ref = useRef(null);
  const last = useRef(null);
  const accent = penStyles.find(item => item.id === variant)?.accent;
  useEffect(() => {
    const pen = ref.current;
    const overlay = pen.parentElement;
    const image = overlay.parentElement.querySelector('img');
    if (!image) { pen.hidden = true; return; }
    if (!focus?.actual?.length && !focus?.next?.length) {
      // Decoding a new frame and sampling its contours can finish on different
      // animation frames. Hold the last position briefly to avoid a corner jump.
      const park = () => {
        last.current = null;
        pen.dataset.resting = 'true';
        delete pen.dataset.source;
        delete pen.dataset.layer;
        pen.style.removeProperty('transform');
        pen.style.removeProperty('--pen-lift');
        pen.style.removeProperty('--pen-tilt');
        pen.hidden = false;
      };
      if (!last.current) { park(); return; }
      const timer = setTimeout(park, 160);
      return () => clearTimeout(timer);
    }
    pen.dataset.resting = 'false';
    const hasPlan = !!focus.next.length;
    const initial = hasPlan && focus.actual.length ? 4500 : 0;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame, previous = 0, box;
    const measure = () => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      const scale = Math.min(image.clientWidth / image.naturalWidth, image.clientHeight / image.naturalHeight);
      const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
      box = { width, height };
      Object.assign(overlay.style, {
        left: image.offsetLeft + (image.clientWidth - width) / 2 + 'px',
        top: image.offsetTop + (image.clientHeight - height) / 2 + 'px',
        width: width + 'px', height: height + 'px',
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(image);
    image.addEventListener('load', measure);
    const update = now => {
      const elapsed = Math.max(0, Date.now() - focus.at);
      if (document.hidden || reduced.matches) {
        pen.hidden = true;
        last.current = null;
        return;
      }
      frame = requestAnimationFrame(update);
      if (now - previous < 25 || !box?.width || !box?.height) return;
      previous = now;
      const planned = hasPlan && elapsed >= initial;
      const point = gesture(planned ? focus.next : focus.actual, planned ? elapsed - initial : elapsed);
      const pos = { ...point, at: focus.at, planned, time: now };
      if (last.current && now - last.current.time < 750 && (last.current.at !== focus.at || last.current.planned !== planned)) {
        pos.transition = { start: now, x: last.current.x, y: last.current.y };
      } else if (last.current?.at === focus.at) pos.transition = last.current.transition;
      if (pos.transition) {
        const u = ease(Math.min(1, (now - pos.transition.start) / 470));
        pos.x = pos.transition.x + (point.x - pos.transition.x) * u;
        pos.y = pos.transition.y + (point.y - pos.transition.y) * u;
        pos.lift = Math.max(pos.lift, Math.sin(Math.PI * u));
        if (u === 1) pos.transition = null;
      }
      last.current = pos;
      pen.hidden = false;
      const x = box.width * pos.x, y = box.height * pos.y;
      pen.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(var(--pen-scale))';
      pen.style.setProperty('--pen-tilt', pos.tilt + 'deg');
      pen.style.setProperty('--pen-lift', pos.lift);
      pen.dataset.layer = pos.id;
      pen.dataset.source = planned ? 'planned' : 'preview';
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      measure();
      frame = requestAnimationFrame(update);
    };
    document.addEventListener('visibilitychange', restart);
    reduced.addEventListener('change', restart);
    restart();
    return () => {
      observer.disconnect();
      image.removeEventListener('load', measure);
      document.removeEventListener('visibilitychange', restart);
      reduced.removeEventListener('change', restart);
      cancelAnimationFrame(frame);
    };
  }, [focus]);
  return <div className="drawing-overlay" aria-hidden="true" style={{ '--pen-accent': accent, '--pen-scale': 100 / zoom }}>
    <DrawingHighlight focus={focus}/>
    <span className="drawing-pen" data-pen={variant} ref={ref} hidden><i/><Stylus variant={variant}/></span>
  </div>;
}
