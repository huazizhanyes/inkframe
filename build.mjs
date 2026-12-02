import { cp, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

await mkdir('build', { recursive: true });
await cp('ui/index.html', 'build/index.html');
await cp('resources/branding/icon.png', 'build/icon.png');
await cp('ui/assets/appreciation-qr.jpg', 'build/appreciation-qr.jpg');
await build({
  entryPoints: ['ui/app.jsx'],
  bundle: true,
  outfile: 'build/app.js',
  define: { 'process.env.NODE_ENV': '"production"' },
  jsx: 'automatic',
});
