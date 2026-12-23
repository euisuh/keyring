// node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const nginx = readFileSync(join(root, 'nginx.conf'), 'utf8');

const EXPECTED_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

test('nginx CSP header value is exactly the documented policy', () => {
  const m = nginx.match(/map "" \$keyring_csp \{\s*default "([^"]*)";\s*\}/);
  assert.ok(m, 'CSP map not found in nginx.conf');
  assert.equal(m[1], EXPECTED_CSP);
  assert.doesNotMatch(m[1], /unsafe-eval/);
  const scriptSrc = m[1].split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'));
  assert.equal(scriptSrc, "script-src 'self'");
});

test('every CSP add_header uses the shared policy', () => {
  const lines = nginx.split('\n').filter((l) => /^\s*add_header\s+Content-Security-Policy/i.test(l));
  assert.ok(lines.length > 0);
  const worker = nginx.match(/location = \/keyring\/service-worker\.js \{([^}]+)\}/);
  assert.match(worker?.[1] ?? '', /add_header Content-Security-Policy \$keyring_csp always;/);
  assert.match(worker[1], /add_header Cache-Control "no-cache" always;/);
  for (const l of lines) assert.match(l, /add_header Content-Security-Policy \$keyring_csp always;/);
});

test('HTML pages load only same-origin, external, non-Babel scripts', () => {
  for (const page of ['public/keyring/index.html', 'public/credential/index.html']) {
    const html = readFileSync(join(root, page), 'utf8');
    const tags = html.match(/<script\b[^>]*>/gi);
    assert.ok(tags.length > 0, page);
    for (const tag of tags) {
      assert.match(tag, /^<script src="\/[^"/][^"]*\.js">$/, `${page}: ${tag}`);
    }
    assert.doesNotMatch(html, /babel|unpkg|\.jsx/i, page);
  }
});

test('install manifest has matching PNG icons and an Apple touch icon', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'public/manifest.json'), 'utf8'));
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(({ sizes }) => sizes === `${size}x${size}`);
    assert.ok(icon);
    const png = readFileSync(join(root, 'public', icon.src));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
  assert.match(readFileSync(join(root, 'public/keyring/index.html'), 'utf8'),
    /rel="apple-touch-icon" href="\/favicon\.png"/);
});

if (process.env.KEYRING_PAGES_BUILD === '1') {
  test('Pages build embeds the shared CSP and precaches its offline shell only', async () => {
    const { runInNewContext } = require('node:vm');
    const html = readFileSync(join(root, 'dist/keyring/index.html'), 'utf8');
    const policy = EXPECTED_CSP.replace(/; frame-ancestors [^;]*/, '');
    assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${policy}" />`));
    assert.match(html, /data-demo-only/);
    const origin = 'https://example.invalid/project';
    const shell = `${origin}/keyring/`;
    const events = new Map();
    let cached;
    const cache = {
      addAll(requests) { cached = requests.map(({ url }) => url); },
      match(url) { return url; },
    };
    runInNewContext(readFileSync(join(root, 'dist/keyring/service-worker.js'), 'utf8'), {
      URL, Request, self: {
        location: `${shell}service-worker.js`,
        addEventListener: (name, callback) => events.set(name, callback),
      },
      caches: {
        open: async (name) => {
          assert.match(name, /:[a-f0-9]{64}$/);
          return cache;
        },
      },
    });
    let install;
    events.get('install')({ waitUntil: (promise) => { install = promise; } });
    await install;
    assert.ok(cached.includes(shell));
    for (const [, path] of html.matchAll(/(?:src|href)="(\.\.\/[^"]+)"/g)) {
      assert.ok(cached.includes(new URL(path, shell).href), path);
    }
    let response;
    const fetch = (method, url, mode) =>
      events.get('fetch')({ request: { method, url, mode }, respondWith: (promise) => { response = promise; } });
    fetch('POST', `${shell}api/auth`);
    fetch('GET', `${shell}api/health`);
    assert.equal(response, undefined);
    fetch('GET', `${shell}?demo=1`, 'navigate');
    assert.equal(await response, shell);
  });
}
