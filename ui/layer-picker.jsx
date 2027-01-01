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
    if (key && key !== solo && hidden.has(key)) element.setAttribute('display', 'none');
    if (key && (node.parentElement === parsed || shapeNames.has(node.localName))) keys.set(element, key);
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
  // A <use> can also point into a different visible layer. Preserve those
  // targets without letting the other layers affect the alpha sample.
  const extra = document.createElementNS(svgNs, 'defs');
  const present = new Set(Array.from(copy.querySelectorAll('[id]'), node => node.id));
  const queue = [copy];
  while (queue.length) {
    const branch = queue.pop();
    for (const node of [branch, ...branch.querySelectorAll('*')]) {
      for (const attr of node.attributes) {
        const id = attr.localName === 'href' ? attr.value.slice(1) : /url\(\s*['"]?#([\w:.-]+)/i.exec(attr.value)?.[1];
        if (!id || present.has(id)) continue;
        const source = root.getRootNode().getElementById(id);
        if (!source || source === root || source.contains(target)) continue;
        present.add(id);
        const definition = source.cloneNode(true);
        for (const nested of definition.querySelectorAll('[id]')) present.add(nested.id);
        extra.append(definition);
        queue.push(definition);
      }
    }
  }
  if (extra.childElementCount) copy.prepend(extra);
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

// While the moving branch can paint outside the SVG, keep the original viewport
// on its siblings, including those inside transformed groups during an Alt drag.
function clipStationaryArtwork(root, moving) {
  const { left, top, right, bottom } = root.getBoundingClientRect();
  const corners = [[left, top], [right, top], [right, bottom], [left, bottom]];
  const groups = [];
  for (let branch = moving; branch !== root; branch = branch.parentElement) {
    const parent = branch.parentElement;
    const siblings = Array.from(parent.children);
    const index = siblings.indexOf(branch);
    const inverse = parent.getScreenCTM().inverse();
    const points = corners.map(([x, y]) => {
      const point = new DOMPoint(x, y).matrixTransform(inverse);
      return point.x + 'px ' + point.y + 'px';
    });
    for (const side of [siblings.slice(0, index), siblings.slice(index + 1)]) {
      if (!side.some(node => !definitionNames.has(node.localName))) continue;
      const group = document.createElementNS(svgNs, 'g');
      group.style.clipPath = 'polygon(' + points.join(',') + ') view-box';
      parent.insertBefore(group, side[0]);
      group.append(...side);
      groups.push(group);
    }
  }
  return () => {
    for (const group of groups) group.replaceWith(...group.childNodes);
  };
}

export function LayerPicker({ view, hidden, solo, select, panHeld }) {
  const host = useRef(null);
  const outline = useRef(null);
  const picker = useRef(null);
  const pending = useRef(null);
  const frame = useRef(0);
  const drag = useRef(null);

  function resetDrag(release = true) {
    const state = drag.current;
    cancelAnimationFrame(frame.current);
    pending.current?.abort();
    if (outline.current) outline.current.hidden = true;
    if (!state) return;
    drag.current = null;
    state.unclip?.();
    if (state.wrapper) state.wrapper.replaceWith(state.node);
    host.current?.removeAttribute('data-dragging');
    if (release && host.current?.hasPointerCapture(state.id)) host.current.releasePointerCapture(state.id);
  }

  function moveDrag(state, x, y) {
    state.x = x;
    state.y = y;
    if (Math.hypot(x - state.startX, y - state.startY) > 3) state.dragging = true;
    if (!state.node || !state.dragging || state.released) return;
    if (!state.wrapper) {
      const parent = state.node.parentElement;
      const inverse = parent?.getScreenCTM()?.inverse();
      if (!inverse || !Number.isFinite(inverse.a)) return;
      state.inverse = inverse;
      // Translate a temporary wrapper so existing transforms and any <use>
      // references to this component retain their original coordinates.
      state.wrapper = document.createElementNS(svgNs, 'g');
      parent.insertBefore(state.wrapper, state.node);
      state.wrapper.append(state.node);
      state.unclip = clipStationaryArtwork(picker.current.root, state.wrapper);
      host.current.setAttribute('data-dragging', '');
      outline.current.hidden = true;
    }
    const delta = new DOMPoint(x - state.startX, y - state.startY, 0, 0).matrixTransform(state.inverse);
    state.wrapper.setAttribute('transform', 'translate(' + delta.x + ' ' + delta.y + ')');
  }

  function finishDrag(state) {
    resetDrag();
    if (!state.dragging) select(state.key);
  }

  function updateOutline(target) {
    const bounds = host.current?.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    Object.assign(outline.current.style, {
      left: (rect.left - bounds.left) / bounds.width * 100 + '%',
      top: (rect.top - bounds.top) / bounds.height * 100 + '%',
      width: rect.width / bounds.width * 100 + '%',
      height: rect.height / bounds.height * 100 + '%',
    });
    outline.current.hidden = false;
  }

  useEffect(() => {
    const element = host.current;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const { root, keys } = copyArtwork(view.preview ?? view.svg, view.layers, new Set(hidden), solo);
    if (!root) return;
    const style = document.createElement('style');
    style.textContent = `
      :host { opacity: 0; pointer-events: auto; }
      :host > svg { display: block; width: 100%; height: 100%; overflow: hidden; }
      :host([data-dragging]) { opacity: 1; }
      :host([data-dragging]) > svg { overflow: visible; }
    `;
    shadow.replaceChildren(style, root);
    picker.current = { root, keys, shadow };
    return () => {
      resetDrag(false);
      picker.current = null;
      shadow.replaceChildren();
    };
  }, [view, hidden, solo]);

  useEffect(() => {
    const cancel = () => resetDrag();
    const escape = event => { if (event.key === 'Escape') resetDrag(); };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
      resetDrag(false);
    };
  }, []);

  async function hit(x, y, precise) {
    pending.current?.abort();
    const controller = new AbortController();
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
      let node = candidate;
      if (!precise) while (node.parentElement !== root) node = node.parentElement;
      updateOutline(node);
      return { node, key: keys.get(node) };
    }
    outline.current.hidden = true;
    return null;
  }

  return <>
    <div className="layer-picker" ref={host} aria-hidden="true"
      onPointerMove={event => {
        if (drag.current?.id === event.pointerId) {
          moveDrag(drag.current, event.clientX, event.clientY);
          return;
        }
        if (panHeld || drag.current || event.buttons) return;
        const { clientX, clientY, altKey } = event;
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => { if (!drag.current) hit(clientX, clientY, altKey); });
      }}
      onPointerLeave={() => {
        cancelAnimationFrame(frame.current);
        if (!drag.current) {
          pending.current?.abort();
          outline.current.hidden = true;
        }
      }}
      onPointerDown={async event => {
        if (panHeld || event.button !== 0 || !event.isPrimary) return;
        if (drag.current) return;
        event.preventDefault();
        event.stopPropagation();
        cancelAnimationFrame(frame.current);
        pending.current?.abort();
        const state = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
          x: event.clientX, y: event.clientY, node: null, dragging: false, released: false };
        drag.current = state;
        event.currentTarget.setPointerCapture(event.pointerId);
        const result = await hit(event.clientX, event.clientY, event.altKey);
        if (drag.current !== state) return;
        if (!result) { resetDrag(); return; }
        state.node = result.node;
        state.key = result.key;
        if (state.released) finishDrag(state);
        else moveDrag(state, state.x, state.y);
      }}
      onPointerUp={event => {
        if (drag.current?.id !== event.pointerId) return;
        event.preventDefault();
        const state = drag.current;
        state.released = true;
        if (state.node) finishDrag(state);
      }}
      onPointerCancel={event => { if (drag.current?.id === event.pointerId) resetDrag(); }}
      onLostPointerCapture={event => { if (drag.current?.id === event.pointerId && !drag.current.released) resetDrag(false); }}
      onContextMenu={event => {
        if (drag.current) event.preventDefault();
      }}/>
    <div className="layer-pick-outline" ref={outline} hidden/>
  </>;
}
