const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { buildOtpAuth, parseOtpAuth, realTotp, parseGoogleMigration, parseAuthenticatorBackup } = require('./index.js');
const { backups, migration } = require('./fixtures/corpus.json');

async function checkAccount(account, { issuer, account: name, algorithm, digits, period, time, code }) {
  const settings = { issuer, account: name, algorithm, digits, period, seed: account.seed };
  assert.deepEqual(parseOtpAuth(buildOtpAuth(account)), settings);
  for (const [field, value] of Object.entries(settings)) assert.equal(account[field], value);
  assert.equal(await realTotp(account.seed, Math.floor(time / period), account), code);
}

for (const { file, ...expected } of backups) {
  test(file, async () => {
    const { accounts, unsupported } = parseAuthenticatorBackup(require(join(__dirname, 'fixtures', file)));
    assert.equal(unsupported, 0);
    assert.equal(accounts.length, 1);
    await checkAccount(accounts[0], expected);
  });
}

const uris = readFileSync(join(__dirname, 'fixtures/google-authenticator.txt'), 'utf8').trim().split('\n');
assert.equal(uris.length, migration.length);
for (const [index, uri] of uris.entries()) {
  test(`Google Authenticator QR ${index + 1}`, async () => {
    const { accounts, unsupported, batchSize, batchIndex } = parseGoogleMigration(uri);
    assert.equal(batchSize, uris.length);
    assert.equal(batchIndex, index);
    assert.equal(unsupported, migration[index].unsupported);
    assert.equal(accounts.length, 1);
    await checkAccount(accounts[0], migration[index]);
  });
}
