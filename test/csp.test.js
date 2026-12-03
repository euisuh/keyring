// node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const nginx = readFileSync(join(root, 'nginx.conf'), 'utf8');

const EXPECTED_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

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
