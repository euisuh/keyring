// Precompiles public/*.jsx to plain scripts in dist/ so the browser never
// loads Babel, and vendors React so every script is served from 'self'.
// Each file stays a classic script (no bundling); the files share globals the
// same way they did under Babel standalone.
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
cpSync('public', 'dist', { recursive: true, filter: (src) => !src.endsWith('.jsx') });

if (process.argv.includes('--pages')) {
  const path = 'dist/keyring/index.html';
  const html = readFileSync(path, 'utf8')
    .replace('<html lang="en"', '<html lang="en" data-demo-only')
    .replace(/(src|href)="\/(?!\/)/g, '$1="../');
  const policy = readFileSync('nginx.conf', 'utf8').match(/map "" \$keyring_csp \{\s*default "([^"]*)";/)[1]
    .replace(/; frame-ancestors [^;]*/, '');
  writeFileSync(path, html.replace('<meta charset="UTF-8" />',
    `<meta charset="UTF-8" />\n<meta http-equiv="Content-Security-Policy" content="${policy}" />`));
  const manifestPath = 'dist/manifest.json';
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.start_url += '?demo=1';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  rmSync('dist/credential', { recursive: true });
}

await build({
  entryPoints: readdirSync('public').filter((f) => f.endsWith('.jsx') && !(process.argv.includes('--pages') && f === 'credential-app.jsx')).map((f) => `public/${f}`),
  outdir: 'dist',
  jsx: 'transform',
  target: 'es2020',
  banner: { js: '"use strict";' },
  logLevel: 'warning',
});

mkdirSync('dist/vendor');
// React 19 ships no UMD files; bundle one classic script that sets the same globals.
await build({
  stdin: {
    contents: "window.React = require('react'); window.ReactDOM = { ...require('react-dom'), ...require('react-dom/client') };",
    resolveDir: '.',
  },
  outfile: 'dist/vendor/react.production.min.js',
  bundle: true,
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  target: 'es2020',
  logLevel: 'warning',
});
cpSync('node_modules/jsqr/dist/jsQR.js', 'dist/vendor/jsQR.js');
cpSync('node_modules/jsqr/LICENSE', 'dist/vendor/jsQR.LICENSE.txt');

const shell = readFileSync('dist/keyring/index.html', 'utf8');
const assets = [...shell.matchAll(/(?:src|href)="(?:\/|\.\.\/)([^"]+)"/g)]
  .map(([, path]) => `../${path}`);
const { icons } = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
assets.push(...icons.map(({ src }) => `../${src.slice(2)}`));
const workerPath = 'dist/keyring/service-worker.js';
const worker = readFileSync(workerPath, 'utf8');
const hash = createHash('sha256').update(worker).update(shell);
for (const asset of assets) hash.update(readFileSync(`dist/keyring/${asset}`));
writeFileSync(workerPath, worker
  .replace('__BUILD_VERSION__', hash.digest('hex'))
  .replace('__BUILD_ASSETS__', JSON.stringify([...new Set(assets)])));
