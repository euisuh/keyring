const test = require('node:test');
const assert = require('node:assert/strict');
const { isBase32, base32Decode, realTotp, parseOtpAuth } = require('../public/keyring-totp.js');

const seeds = {
  SHA1: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  SHA256: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA',
  SHA512: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA',
};

// RFC 6238 Appendix B
for (const [time, ...codes] of [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
]) {
  test(`RFC 6238 vectors at Unix time ${time}`, async () => {
    for (const [index, [algorithm, seed]] of Object.entries(seeds).entries()) {
      assert.equal(await realTotp(seed, Math.floor(time / 30), { algorithm, digits: 8 }), codes[index]);
    }
    assert.equal(await realTotp(seeds.SHA1, Math.floor(time / 30)), codes[0].slice(-6));
  });
}

test('base32 accepts lowercase, whitespace and canonical padding', () => {
  assert.equal(Buffer.from(base32Decode('mzxw 6ytb oi======')).toString(), 'foobar');
  assert.equal(Buffer.from(base32Decode('MZXW6YTBOI')).toString(), 'foobar');
  for (const invalid of ['JBSWY3DP0I', 'MZXW6YTBO', 'MZXW6YTBOI=', 'abcdef']) {
    assert.equal(isBase32(invalid), false, invalid);
    assert.throws(() => base32Decode(invalid), /base32/);
  }
});

test('provisioning decodes canonical and non-canonical trailing Base32 bits identically', () => {
  const canonical = 'JBSWY3DPEHPK3PXPAA';
  const nonCanonical = 'JBSWY3DPEHPK3PXPAB';
  const parse = (seed) => parseOtpAuth(`otpauth://totp/fixture?secret=${seed}`);
  assert.deepEqual(base32Decode(parse(nonCanonical).seed), base32Decode(parse(canonical).seed));
  assert.throws(() => parseOtpAuth(`otpauth://totp/bad%ZZ?secret=${canonical}`),
    { message: 'Use a standard otpauth TOTP QR code or URI.' });
});

test('provisioning handles issuer, escaped labels, and custom periods', async () => {
  const account = parseOtpAuth(`otpauth://totp/Cloudflare%3Aalice%40example.test?secret=${seeds.SHA256}&issuer=Cloudflare&period=60&digits=8&algorithm=SHA256`);
  assert.deepEqual(account, {
    issuer: 'Cloudflare', account: 'alice@example.test', seed: seeds.SHA256, period: 60, digits: 8, algorithm: 'SHA256',
  });
  assert.equal(await realTotp(account.seed, Math.floor(119 / account.period), account), '46119246');
  assert.equal(parseOtpAuth(`otpauth://totp/alice?secret=${seeds.SHA1}`).digits, 6);
  for (const suffix of ['&digits=7', '&algorithm=MD5', '&period=0', '&period=30&period=60', '&issuer=A&issuer=B']) {
    assert.throws(() => parseOtpAuth(`otpauth://totp/Cloudflare:alice?secret=${seeds.SHA1}${suffix}`));
  }
  const mismatch = parseOtpAuth(`otpauth://TOTP/Foo%20Inc:alice?secret=${seeds.SHA1}&issuer=Foo`);
  assert.equal(mismatch.issuer, 'Foo');
  assert.equal(mismatch.account, 'alice');
  assert.throws(() => parseOtpAuth(`otpauth://hotp/alice?secret=${seeds.SHA1}`));
});

test('real account never offers a pending, failed, or previous-step code', async () => {
  const { readFileSync } = require('node:fs');
  const { runInNewContext } = require('node:vm');
  const source = readFileSync(require.resolve('../public/keyring-screens.jsx'), 'utf8');
  const start = source.indexOf('function AccountRow(');
  const end = source.indexOf('\n  return (', start);
  let result = null;
  let calls = 0;
  let step = 1;
  let effect;
  let resolve, reject;
  const row = runInNewContext(`${source.slice(start, end)}\nreturn { code, label, tap }; }; AccountRow;`, {
    KR_DEMO: false, isBase32, fmtCode: (x) => x,
    hashCode() { assert.fail('A real account cannot use demo OTPs'); },
    uS(initial) { return initial === null ? [result, (next) => { result = next; }] : [initial, () => {}]; },
    uE(fn) { effect = fn; },
    uM(fn) { return fn(); },
    realTotp: () => new Promise((ok, fail) => { resolve = ok; reject = fail; }),
    navigator: { clipboard: { async writeText() { calls++; } } },
    onCopy() {},
  });
  const acc = { seed: seeds.SHA1 };
  const render = () => row({ acc, stepFor: () => step, leftFor: () => 30 });
  assert.equal(render().code, undefined);
  await render().tap();
  effect();
  resolve('287082');
  await Promise.resolve();
  assert.equal(render().code, '287082');
  step++;
  assert.equal(render().code, undefined);
  await render().tap();
  effect();
  reject(new Error('Web Crypto unavailable'));
  await Promise.resolve();
  assert.equal(render().label, 'Code unavailable');
  await render().tap();
  acc.seed = 'INVALID0';
  assert.equal(render().label, 'Invalid secret');
  assert.equal(calls, 0);
});
