const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const K = require('../public/keyring-crypto.jsx');
const { base32Decode, buildOtpAuth, parseOtpAuth } = require('../public/keyring-totp.js');

test('CLI reads an encrypted backup and exports portable TOTP settings', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'keyring-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const password = 'cli-test-fixture';
  const path = join(dir, 'vault.json');
  const account = {
    id: 'fixture', issuer: 'Example & Co', account: 'alice:work',
    seed: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA512', digits: 8, period: 60,
  };
  await writeFile(path, await K.buildExport({ accounts: [account] }, await K.newVaultKey(await K.passwordKey(password))));
  const cli = (input, ...args) => spawnSync(process.execPath, ['bin/keyring.mjs', ...args, '--vault', path],
    { input: input + '\n', encoding: 'utf8' });
  const list = cli(password, 'ls');
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(JSON.parse(list.stdout), { id: account.id, service: account.issuer, account: account.account });
  const uris = cli(password, 'export-uris');
  assert.equal(uris.status, 0, uris.stderr);
  const { id, ...settings } = account;
  assert.deepEqual(parseOtpAuth(uris.stdout.trim()), settings);
  const code = cli(password, 'code', id);
  assert.equal(code.status, 0, code.stderr);
  assert.match(code.stdout, /^\d{8}\n$/);
  const denied = cli('incorrect-password', 'export-uris');
  assert.equal(denied.status, 1);
  assert.equal(denied.stdout, '');
  assert.match(denied.stderr, /Could not decrypt export/);
});

test('CLI exports colon-containing issuers and requires IDs for ambiguous names', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'keyring-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'vault.json');
  const first = { id: 'a', issuer: 'AWS: prod', account: 'alice:work', seed: 'JBSWY3DPEHPK3PXP' };
  const second = { ...first, id: 'b', issuer: 'Example' };
  const password = 'cli-test-fixture';
  const params = await K.newVaultKey(await K.passwordKey(password));
  await writeFile(path, await K.buildExport({ accounts: [first, second] }, params));
  const cli = (...args) => spawnSync(process.execPath, ['bin/keyring.mjs', ...args, '--vault', path],
    { input: password + '\n', encoding: 'utf8' });
  const uris = cli('export-uris');
  assert.equal(uris.status, 0, uris.stderr);
  assert.deepEqual(uris.stdout.trim().split('\n').map((uri) => parseOtpAuth(uri).account), [first.account, second.account]);
  assert.equal(parseOtpAuth(uris.stdout.split('\n')[0]).issuer, first.issuer);
  const ambiguous = cli('code', first.account);
  assert.equal(ambiguous.status, 1);
  assert.equal(ambiguous.stdout, '');
  assert.match(ambiguous.stderr, /Several accounts match/);
});

test('portable URI export preserves exact seed bytes and TOTP settings', () => {
  const account = {
    issuer: 'Example: Team', account: 'alice:work', seed: 'jbswy3dpehpk3pxpab======',
    algorithm: 'SHA256', digits: 8, period: 60,
  };
  const parsed = parseOtpAuth(buildOtpAuth(account));
  assert.deepEqual({ ...parsed, seed: base32Decode(parsed.seed) },
    { ...account, seed: base32Decode(account.seed) });
});

test('CLI reads a keyring-local-recovery file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'keyring-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const password = 'cli-test-fixture';
  const params = await K.newVaultKey(await K.passwordKey(password));
  const entry = { id: 'rec', issuer: 'Example', account: 'alice', seed: 'JBSWY3DPEHPK3PXP' };
  const vault = JSON.stringify(await K.sealVault({ accounts: [entry], backups: [] }, params));
  const path = join(dir, 'recovery.json');
  await writeFile(path, JSON.stringify({ format: 'keyring-local-recovery', version: 1, vault, salt: params.salt ?? null }));
  const run = spawnSync(process.execPath, ['bin/keyring.mjs', 'ls', '--vault', path], { input: password + '\n', encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).id, 'rec');
});

test('CLI prints help and version without a vault or password', () => {
  const run = (...args) => spawnSync(process.execPath, ['bin/keyring.mjs', ...args], { encoding: 'utf8' });
  assert.match(run('--help').stdout, /Usage:/);
  assert.match(run('help').stdout, /export-uris/);
  assert.equal(run('--version').stdout.trim(), require('../package.json').version);
  assert.equal(run('--help').status, 0);
});
