const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');

// keyring-lib.jsx is a browser script. Compile it and run it against stubs.
function loadLib({ now = 0, clipboard, hasFocus = () => true } = {}) {
  const listeners = {};
  const window = { addEventListener: (type, listener) => { listeners[type] = listener; } };
  const document = { hasFocus, addEventListener: window.addEventListener };
  const timers = [];
  const code = transformSync(readFileSync(join(__dirname, '../public/keyring-lib.jsx'), 'utf8'), { loader: 'jsx' }).code;
  runInNewContext(code, {
    window, document, navigator: { clipboard }, console, realTotp() {}, isBase32() {},
    React: { useState() {}, useEffect() {}, useRef() {}, useCallback() {}, createElement() {} },
    Date: { now: () => now },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
  });
  return { lib: window, timers, listeners };
}

test('nowStep and secondsLeft honour non-30-second periods', () => {
  const { lib } = loadLib({ now: 100_000 }); // t = 100 s
  assert.equal(lib.nowStep(30), 3);
  assert.equal(lib.secondsLeft(30), 20);
  assert.equal(lib.nowStep(60), 1);
  assert.equal(lib.secondsLeft(60), 20);
  assert.equal(lib.nowStep(45), 2);
  assert.equal(lib.secondsLeft(45), 35);
  assert.equal(lib.secondsLeft(90), 80);
});

test('copySecret clears the clipboard only if it still holds the copied value', async () => {
  for (const [held, cleared] of [['123456', true], ['other', false]]) {
    const writes = [];
    const { lib, timers } = loadLib({ clipboard: {
      writeText: async (text) => { writes.push(text); },
      readText: async () => held,
    } });
    await lib.copySecret('123456');
    assert.deepEqual(writes, ['123456']);
    assert.equal(timers.at(-1).ms, 30000);
    await timers.at(-1).fn();
    assert.deepEqual(writes, cleared ? ['123456', ''] : ['123456']);
  }
});

test('copySecret ignores a denied clipboard read but reports a failed copy', async () => {
  const { lib, timers } = loadLib({ clipboard: {
    writeText: async () => {}, readText: async () => { throw new Error('denied'); },
  } });
  await lib.copySecret('x');
  await timers.at(-1).fn();
  const failing = loadLib({ clipboard: { writeText: async () => { throw new Error('no'); } } }).lib;
  await assert.rejects(failing.copySecret('x'), /no/);
});

test('clipboard clear waits for focus and checks clipboard contents again', async () => {
  let focused = false;
  let held, reads = 0;
  const { lib, timers, listeners } = loadLib({
    hasFocus: () => focused,
    clipboard: {
      writeText: async (text) => { held = text; },
      readText: async () => { reads++; return held; },
    },
  });
  await lib.copySecret('123456');
  await timers.at(-1).fn();
  assert.equal(reads, 0);
  assert.equal(held, '123456');
  focused = true;
  await listeners.focus();
  assert.equal(reads, 1);
  assert.equal(held, '');
});

test('forced clear runs immediately and also handles a copy finishing after lock', async () => {
  let held, finish, deferred = false;
  const { lib, listeners } = loadLib({ clipboard: {
    writeText: async (value) => {
      if (deferred && value) await new Promise((resolve) => { finish = resolve; });
      held = value;
    },
    readText: async () => held,
  } });
  await lib.copySecret('recovery code');
  await listeners.focus();
  assert.equal(held, 'recovery code');
  await lib.clearCopiedSecret();
  assert.equal(held, '');

  deferred = true;
  const copying = lib.copySecret('next code');
  await lib.clearCopiedSecret();
  finish();
  await copying;
  assert.equal(held, '');
});
