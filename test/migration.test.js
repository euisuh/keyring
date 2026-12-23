const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseGoogleMigration } = require('../public/keyring-migration.js');
const { buildOtpAuth, parseOtpAuth, realTotp } = require('../public/keyring-totp.js');
const { buildExport, newVaultKey, passwordKey, readExport, sanitizeImport } = require('../public/keyring-crypto.jsx');

const uris = readFileSync(join(__dirname, 'fixtures/interop/google-authenticator.txt'), 'utf8').trim().split('\n');

test('Google Authenticator batches produce portable TOTP accounts and round-trip through backup', async () => {
  const [first, second] = uris.map(parseGoogleMigration);
  assert.deepEqual([first.batchSize, first.batchIndex, first.unsupported], [2, 0, 1]);
  assert.deepEqual([second.batchSize, second.batchIndex, second.unsupported], [2, 1, 0]);
  const [alice] = first.accounts;
  const [bob] = second.accounts;
  assert.equal(alice.issuer, 'Example');
  assert.equal(alice.account, 'alice@example.test');
  assert.equal(bob.issuer, 'Other');
  assert.equal(bob.account, 'bob@example.test');
  assert.equal(await realTotp(alice.seed, 1, alice), '46119246');
  assert.equal(await realTotp(bob.seed, 1, bob), '287082');
  for (const account of [alice, bob]) assert.deepEqual(parseOtpAuth(buildOtpAuth(account)), account);
  const data = sanitizeImport({ accounts: [alice, bob] });
  const base = await passwordKey('synthetic-fixture-password');
  const exported = await buildExport(data, await newVaultKey(base));
  assert.deepEqual(await readExport(exported, base), { ...data, encrypted: true });
});

test('Google Authenticator migration rejects truncated, malformed and unsupported payloads', () => {
  const wrap = (bytes) => 'otpauth-migration://offline?data=' + encodeURIComponent(Buffer.from(bytes).toString('base64'));
  for (const uri of [
    uris[0] + '&data=dup', uris[0].replace('offline', 'wrong'),
    wrap([10, 5, 8]), wrap([0]), wrap([16, 2]), wrap([16, 1, 24, 1, 32, 1]),
    wrap([10, 2, 48, 1, 16, 1]), wrap([10, 2, 48, 2, 16, 1]),
  ]) assert.throws(() => parseGoogleMigration(uri));
});

test('Google Authenticator migration accepts pasted plus signs without corrupting data', () => {
  const bytes = [...Buffer.from(new URL(uris[0]).searchParams.get('data'), 'base64')];
  bytes.push(50, 3, 0xfb, 0xff, 0xff); // Unknown length-delimited protobuf field.
  const base64 = Buffer.from(bytes).toString('base64');
  assert.match(base64, /\+/);
  const prefix = 'otpauth-migration://offline?data=';
  const expected = parseGoogleMigration(uris[0]);
  for (const data of [base64, encodeURIComponent(base64), base64.replace(/\+/g, ' ')]) {
    assert.deepEqual(parseGoogleMigration(prefix + data + '&source=fixture'), expected);
  }
});
