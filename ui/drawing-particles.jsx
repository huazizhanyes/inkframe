import React, { useEffect, useRef } from 'react';

export function DrawingParticles() {
  const canvas = useRef(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element.getContext('2d');
    if (!context) return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const glow = document.createElement('canvas');
    glow.width = glow.height = 32;
    const brush = glow.getContext('2d');
    const halo = brush.createRadialGradient(16, 16, 0, 16, 16, 16);
    halo.addColorStop(0, '#f0fcff');
    halo.addColorStop(0.15, '#b3eaff');
    halo.addColorStop(0.32, '#58a8faba');
    halo.addColorStop(0.64, '#3074f340');
    halo.addColorStop(1, '#3074f300');
    brush.fillStyle = halo;
    brush.fillRect(0, 0, 32, 32);

    let particles = [];
    let width = 0;
    let height = 0;
    let request = 0;
    let last = -Infinity;
    const started = performance.now();

    function paint(now) {
      const time = (now - started) / 1000;
      context.clearRect(0, 0, width, height);
      for (const dot of particles) {
        const swell = dot.x / width * 8 - time * 2 + dot.y / height * 4;
        const x = dot.x + Math.cos(swell) * 4;
        const y = dot.y + Math.sin(swell) * Math.min(18, height * 0.05);
        const crest = (1 + Math.sin(swell + dot.phase)) / 2;
        context.globalAlpha = 0.13 + crest ** 2 * 0.83;
        context.drawImage(glow, x - dot.size / 2, y - dot.size / 2, dot.size, dot.size);
      }
      context.globalAlpha = 1;
    }

    function tick(now) {
      if (now - last >= 32) {
        paint(now);
        last = now;
      }
      request = requestAnimationFrame(tick);
    }

    function resize() {
      width = element.clientWidth;
      height = element.clientHeight;
      const spacing = Math.max(26, Math.ceil(Math.sqrt(width * height / 500)));
      particles = [];
      for (let y = spacing / 2; y < height; y += spacing) {
        for (let x = spacing / 2; x < width; x += spacing) {
          particles.push({
            x: x + (Math.random() - 0.5) * 3,
            y: y + (Math.random() - 0.5) * 3,
            phase: (Math.random() - 0.5) * 0.6,
            size: 7 + Math.random() ** 2 * 7,
          });
        }
      }
      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      element.width = Math.max(1, Math.round(width * scale));
      element.height = Math.max(1, Math.round(height * scale));
      context.setTransform(scale, 0, 0, scale, 0, 0);
      paint(motion.matches ? started : performance.now());
    }

    function syncMotion() {
      cancelAnimationFrame(request);
      if (motion.matches) paint(started);
      else request = requestAnimationFrame(tick);
    }

    const observer = new ResizeObserver(resize);
    observer.observe(element);
    motion.addEventListener('change', syncMotion);
    resize();
    syncMotion();
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
      motion.removeEventListener('change', syncMotion);
    };
  }, []);
  return <canvas ref={canvas} className="drawing-particles" aria-hidden="true"/>;
}
