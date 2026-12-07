import React, { useEffect, useRef } from 'react';

const svgNs = 'http://www.w3.org/2000/svg';
const xlinkNs = 'http://www.w3.org/1999/xlink';
const elementNames = new Set(('svg g defs path rect circle ellipse line polygon polyline text tspan use symbol ' +
  'linearGradient radialGradient stop clipPath mask pattern').split(' '));
const shapeNames = new Set('path rect circle ellipse line polygon polyline text use'.split(' '));
const definitionNames = new Set('defs linearGradient radialGradient stop clipPath mask pattern symbol'.split(' '));
const attributeNames = new Set((
  'id viewBox preserveAspectRatio x y x1 x2 y1 y2 cx cy r rx ry fx fy fr width height d points pathLength transform ' +
  'fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity ' +
  'stroke-dasharray stroke-dashoffset opacity display visibility overflow color vector-effect ' +
  'clip-path clip-rule clipPathUnits mask mask-type maskUnits maskContentUnits ' +
  'gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity patternUnits patternContentUnits patternTransform ' +
  'font-family font-size font-style font-weight font-stretch font-variant letter-spacing word-spacing text-anchor ' +
  'dominant-baseline alignment-baseline baseline-shift textLength lengthAdjust dx dy rotate direction unicode-bidi writing-mode href'
).split(' '));
const localUrl = /^url\(\s*['"]?#[\w:.-]+['"]?\s*\)$/i;

function copyArtwork(svg, layers, hidden, solo) {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const layerIds = new Set(layers.map(layer => layer.id));
  const keys = new WeakMap();
  function copy(node, key) {
    if (node.namespaceURI !== svgNs || !elementNames.has(node.localName)) return null;
    const element = document.createElementNS(svgNs, node.localName);
    for (const attr of node.attributes) {
      if (!attributeNames.has(attr.localName) || (/url\s*\(/i.test(attr.value) && !localUrl.test(attr.value))) continue;
      if (attr.localName === 'href' && !/^#[\w:.-]+$/.test(attr.value)) continue;
      if (!attr.namespaceURI) element.setAttribute(attr.name, attr.value);
      else if (attr.namespaceURI === xlinkNs && attr.localName === 'href') element.setAttributeNS(xlinkNs, 'xlink:href', attr.value);
    }
    if (key && hidden.has(key)) element.setAttribute('display', 'none');
    if (key && shapeNames.has(node.localName)) keys.set(element, key);
    Array.from(node.children).forEach((child, index) => {
      const childKey = node === parsed
        ? layerIds.has(child.id) && child.id : key && !definitionNames.has(child.localName) && key + '/' + index;
      const result = copy(child, childKey);
      if (!result) return;
      if (node === parsed && childKey && solo && solo !== childKey) result.setAttribute('display', 'none');
      element.append(result);
    });
    if (node.localName === 'text' || node.localName === 'tspan') {
      let next = element.firstChild;
      for (const child of node.childNodes) {
        if (child.nodeType === 1 && elementNames.has(child.localName)) next = next?.nextSibling;
        if (child.nodeType === 3 || child.nodeType === 4) element.insertBefore(document.createTextNode(child.data), next);
      }
    }
    return element;
  }
  return { root: copy(parsed, ''), keys };
}

function needsAlphaCheck(target, root) {
  for (let node = target; node && node !== root.parentNode; node = node.parentElement) {
    if (node.hasAttribute('mask')) return true;
  }
  const style = getComputedStyle(target);
  return target.localName === 'use' || /url\(|transparent|rgba\(/i.test(style.fill + style.stroke)
    || style.fillOpacity === '0' || style.strokeOpacity === '0';
}

async function paintedAt(root, target, x, y, signal) {
  const picked = new Set();
  for (let node = target; node && node !== root; node = node.parentElement) picked.add(node);
  // Keep the original SVG viewport, definitions and ancestor transforms for the pixel sample.
  const copy = root.cloneNode(false);
  function appendBranches(parent, result) {
    for (const child of parent.children) {
      if (definitionNames.has(child.localName) || child === target) result.append(child.cloneNode(true));
      else if (picked.has(child)) {
        const branch = child.cloneNode(false);
        result.append(branch);
        appendBranches(child, branch);
      }
    }
  }
  appendBranches(root, copy);
  const bounds = root.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return false;
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy));
  await image.decode();
  if (signal.aborted) return false;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, bounds.left - x + 0.5, bounds.top - y + 0.5, bounds.width, bounds.height);
  return context.getImageData(0, 0, 1, 1).data[3] > 4;
}

export function LayerPicker({ view, hidden, solo, select }) {
  const host = useRef(null);
  const outline = useRef(null);
  const picker = useRef(null);
  const pending = useRef(null);
  const frame = useRef(0);

  useEffect(() => {
    const element = host.current;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const { root, keys } = copyArtwork(view.preview ?? view.svg, view.layers, new Set(hidden), solo);
    if (!root) return;
    const style = document.createElement('style');
    style.textContent = ':host > svg { display: block; width: 100%; height: 100%; } :host { opacity: 0; }';
    shadow.replaceChildren(style, root);
    picker.current = { root, keys, shadow };
    return () => {
      pending.current?.abort();
      cancelAnimationFrame(frame.current);
      if (outline.current) outline.current.hidden = true;
      picker.current = null;
      shadow.replaceChildren();
    };
  }, [view, hidden, solo]);

  async function hit(x, y, commit) {
    pending.current?.abort();
    const controller = new AbortController();
    controller.committing = commit;
    pending.current = controller;
    const current = picker.current;
    if (!current) return;
    const { shadow, root, keys } = current;
    const candidates = new Set(shadow.elementsFromPoint(x, y).map(node => {
      while (node && node !== root && !keys.has(node)) node = node.parentElement;
      return keys.has(node) ? node : null;
    }));
    for (const candidate of candidates) {
      if (!candidate) continue;
      let invisible = false;
      for (let node = candidate; node; node = node.parentElement) {
        if (getComputedStyle(node).opacity === '0') { invisible = true; break; }
      }
      if (invisible) continue;
      if (needsAlphaCheck(candidate, root)) {
        const painted = await paintedAt(root, candidate, x, y, controller.signal).catch(() => false);
        if (controller.signal.aborted) return;
        if (!painted) continue;
      }
      if (commit) select(keys.get(candidate));
      const bounds = host.current.getBoundingClientRect();
      const target = candidate.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      Object.assign(outline.current.style, {
        left: (target.left - bounds.left) / bounds.width * 100 + '%',
        top: (target.top - bounds.top) / bounds.height * 100 + '%',
        width: target.width / bounds.width * 100 + '%',
        height: target.height / bounds.height * 100 + '%',
      });
      outline.current.hidden = false;
      return;
    }
    outline.current.hidden = true;
  }

  return <>
    <div className="layer-picker" ref={host} aria-hidden="true"
      onPointerMove={event => {
        const { clientX, clientY } = event;
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => { if (!pending.current?.committing) hit(clientX, clientY, false); });
      }}
      onPointerLeave={() => {
        cancelAnimationFrame(frame.current);
        if (!pending.current?.committing) pending.current?.abort();
        outline.current.hidden = true;
      }}
      onClick={async event => {
        cancelAnimationFrame(frame.current);
        const result = hit(event.clientX, event.clientY, true);
        const request = pending.current;
        try { await result; } finally { request.committing = false; }
      }}/>
    <div className="layer-pick-outline" ref={outline} hidden/>
  </>;
}
