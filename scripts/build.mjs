// Precompiles public/*.jsx to plain scripts in dist/ so the browser never
// loads Babel, and vendors React so every script is served from 'self'.
// Each file stays a classic script (no bundling); the files share globals the
// same way they did under Babel standalone.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
cpSync('public', 'dist', { recursive: true, filter: (src) => !src.endsWith('.jsx') });

await build({
  entryPoints: readdirSync('public').filter((f) => f.endsWith('.jsx')).map((f) => `public/${f}`),
  outdir: 'dist',
  jsx: 'transform',
  target: 'es2020',
  banner: { js: '"use strict";' },
  logLevel: 'warning',
});

mkdirSync('dist/vendor');
cpSync('node_modules/react/umd/react.production.min.js', 'dist/vendor/react.production.min.js');
cpSync('node_modules/react-dom/umd/react-dom.production.min.js', 'dist/vendor/react-dom.production.min.js');
cpSync('node_modules/jsqr/dist/jsQR.js', 'dist/vendor/jsQR.js');
cpSync('node_modules/jsqr/LICENSE', 'dist/vendor/jsQR.LICENSE.txt');
