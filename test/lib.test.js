const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { transformSync } = require('esbuild');

// keyring-lib.jsx is a browser script. Compile it and run it against stubs.
function loadLib({ now = 0, clipboard } = {}) {
  const window = {};
  const timers = [];
  const code = transformSync(readFileSync(join(__dirname, '../public/keyring-lib.jsx'), 'utf8'), { loader: 'jsx' }).code;
  runInNewContext(code, {
    window, navigator: { clipboard }, console, realTotp() {}, isBase32() {},
    React: { useState() {}, useEffect() {}, useRef() {}, useCallback() {}, createElement() {} },
    Date: { now: () => now },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
  });
  return { lib: window, timers };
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
