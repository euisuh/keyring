// node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { loadVaultSession } = require('../public/keyring-session.js');
const K = require('../public/keyring-crypto.jsx');
const { realTotp } = require('../public/keyring-totp.js');
const aegis = require('./fixtures/interop/aegis.json');
const twofas = require('./fixtures/interop/2fas.json');

const PW = 'correct-horse';
const VAULT = {
  accounts: [{ id: 'a1', issuer: 'GitHub', account: 'alice', seed: 'JBSWY3DPEHPK3PXP', tone: 'slate', fav: true, period: 30 }],
  backups: [{ id: 'b1', issuer: 'GitHub', tone: 'slate', codes: ['1111-2222', '3333-4444'], used: [1] }],
};
// Produced by the pre-v2 encryptVault (210k iterations, iv||ct base64, no AAD)
// with password PW and salt bytes 1..16.
const LEGACY_SALT = 'AQIDBAUGBwgJCgsMDQ4PEA==';
const LEGACY_VAULT = 'tuPH/b/UOZE6HbfLLrWbgmSgRYUfrIIImPYwJFu2bpN2ie7uiwBZ+dPijKTuYXdrchy6sPkoqyqqHxkS4OLQAtfLRqqW8v5uSqtvHAHGyI3tp5lQs3Xpsie/gURdIxdjRBIx0LbwlZU6YMM3dpGHAzb30OItL0ii8kMV8RE+p/Hup85sbscRJJAvmyaBE97q1w/dsjNTG3SqAksZeukVp4RtGZQxwaip4K11LmgaRU88akQEradbNEofsRMMWB7LupLFtenzeC8nsnNJbK6PAeDvE/AgDMlcEqQ5NDWcuI6nqiZl99DxOLhvrPQWi3qQY3ja5yu/ZPL/nGsWr1v/LQ==';

let base, params, env;
test.before(async () => {
  base = await K.passwordKey(PW);
  params = await K.newVaultKey(base);
  env = await K.sealVault(VAULT, params);
});

for (const [name, entriesOf, infoOf, fields, fixture] of [
  ['Aegis', (file) => file.db.entries, (entry) => entry.info, ['algo', 'digits', 'period'], aegis],
  ['2FAS', (file) => file.services, (entry) => entry.otp, ['algorithm', 'digits', 'period'], twofas],
]) {
  test(`${name} synthetic backup preserves the OTP after Keyring export and reimport`, async () => {
    const { accounts, backups } = await K.readExport(JSON.stringify(fixture));
    assert.equal(accounts.length, 1);
    const [account] = accounts;
    assert.deepEqual([account.issuer, account.account, account.algorithm, account.digits, account.period],
      ['Example', 'alice@example.test', 'SHA256', 8, 60]);
    assert.equal(await realTotp(account.seed, Math.floor(119 / account.period), account), '46119246');
    const exported = await K.buildExport({ accounts, backups }, params);
    assert.deepEqual(await K.readExport(exported, base), { accounts, backups, encrypted: true });
  });

  test(`${name} skips unsupported TOTP settings and rejects malformed or empty migrations`, async () => {
    const file = structuredClone(fixture);
    const entries = entriesOf(file);
    for (const [index, value] of ['MD5', 7, 0, 3601].entries()) {
      const entry = structuredClone(entries[0]);
      if (entry.uuid) entry.uuid = `unsupported-${index}`;
      infoOf(entry)[fields[Math.min(index, 2)]] = value;
      entries.push(entry);
    }
    const mixed = await K.readExport(JSON.stringify(file));
    assert.equal(mixed.accounts.length, 1);
    assert.equal(mixed.unsupported, 4);

    const malformed = structuredClone(entries[0]);
    if (malformed.info) delete malformed.info;
    else delete malformed.secret;
    entries.push(malformed);
    await assert.rejects(K.readExport(JSON.stringify(file)), /Invalid authenticator backup record/);
    entries.pop();
    entries.shift();
    await assert.rejects(K.readExport(JSON.stringify(file)), /No supported TOTP entries/);
    entries.length = 0;
    await assert.rejects(K.readExport(JSON.stringify(file)), /No supported TOTP entries/);
  });
}

test('encrypted 2FAS and malformed JSON report errors without exposing input', async () => {
  await assert.rejects(K.readExport('{"schemaVersion":4,"servicesEncrypted":"fixture"}'), /encrypted 2FAS backups are not supported/);
  await assert.rejects(K.readExport('private input'), { message: 'Invalid export JSON' });
});

test('v2 envelope round-trips with current parameters', async () => {
  assert.equal(env.v, 2);
  assert.equal(env.iter, 600000);
  assert.equal(K.b64dec(env.salt).length, 16);
  assert.equal(K.b64dec(env.iv).length, 12);
  const opened = await K.openVault(JSON.stringify(env), await K.passwordKey(PW));
  assert.deepEqual(opened.data, VAULT);
  assert.equal(opened.legacy, false);
});

test('legacy vault from the previous format still decrypts', async () => {
  const opened = await K.openVault(LEGACY_VAULT, base, LEGACY_SALT);
  assert.deepEqual(opened.data, VAULT);
  assert.equal(opened.legacy, true);
  assert.equal(opened.params.iter, 210000);
});

test('migration keeps legacy salt for stale-tab writes', async () => {
  const storage = new Map([['kr_vault', LEGACY_VAULT], ['kr_salt', LEGACY_SALT]]);
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  const stale = await K.openVault(LEGACY_VAULT, base, LEGACY_SALT);
  await loadVaultSession(localStorage, PW);
  assert.equal(JSON.parse(localStorage.getItem('kr_vault')).v, 2);

  const updated = { ...VAULT, accounts: [...VAULT.accounts, { ...VAULT.accounts[0], id: 'a2', issuer: 'New' }] };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, stale.params.key, new TextEncoder().encode(JSON.stringify(updated))
  ));
  localStorage.setItem('kr_vault', K.b64enc(new Uint8Array([...iv, ...ct])));
  const reopened = await K.openVault(localStorage.getItem('kr_vault'), base, localStorage.getItem('kr_salt'));
  assert.deepEqual(reopened.data, updated);
  await loadVaultSession(localStorage, PW);
  assert.deepEqual((await K.openVault(localStorage.getItem('kr_vault'), base)).data, updated);
  assert.equal(localStorage.getItem('kr_salt'), LEGACY_SALT);
});

test('wrong password is rejected for both formats', async () => {
  const bad = await K.passwordKey('wrong');
  await assert.rejects(K.openVault(JSON.stringify(env), bad));
  await assert.rejects(K.openVault(LEGACY_VAULT, bad, LEGACY_SALT));
});

test('every seal uses a fresh IV', async () => {
  const ivs = new Set();
  for (let i = 0; i < 20; i++) ivs.add((await K.sealVault(VAULT, params)).iv);
  assert.equal(ivs.size, 20);
});

test('header and ciphertext tampering fail authentication', async () => {
  await assert.rejects(K.openVault({ ...env, iter: 600001 }, base));
  // AAD is required: the right key without the header as AAD must not decrypt.
  await assert.rejects(crypto.subtle.decrypt({ name: 'AES-GCM', iv: K.b64dec(env.iv) }, params.key, K.b64dec(env.ct)));
  const ct = K.b64dec(env.ct); ct[0] ^= 1;
  await assert.rejects(K.openVault({ ...env, ct: K.b64enc(ct) }, base));
});

test('out-of-range KDF parameters are refused before deriving', async () => {
  await assert.rejects(K.openVault({ ...env, iter: 1000 }, base), /KDF/);
  await assert.rejects(K.openVault({ ...env, iter: 1e9 }, base), /KDF/);
  await assert.rejects(K.openVault({ ...env, v: 3 }, base), /format/);
  await assert.rejects(K.openVault({ ...env, iv: K.b64enc(new Uint8Array(8)) }, base), /Malformed/);
});

test('exports are encrypted and readable; v1 plaintext exports still import', async () => {
  const text = await K.buildExport(VAULT, params);
  assert.ok(!text.includes('JBSWY3DPEHPK3PXP'), 'seed must not appear in export');
  const fromV2 = await K.readExport(text, base);
  assert.equal(fromV2.encrypted, true);
  assert.deepEqual(fromV2.accounts, VAULT.accounts);

  // Export from another browser: same password, different salt.
  const other = await K.newVaultKey(await K.passwordKey(PW));
  assert.equal((await K.readExport(await K.buildExport(VAULT, other), base)).accounts.length, 1);
  await assert.rejects(K.readExport(text, await K.passwordKey('wrong')));

  const v1 = JSON.stringify({ version: 1, exportedAt: '2026-01-01T00:00:00Z', ...VAULT });
  const fromV1 = await K.readExport(v1, base);
  assert.equal(fromV1.encrypted, false);
  assert.deepEqual(fromV1.backups, VAULT.backups);
});

test('sanitizeVault drops unusable entries and keeps used indexes aligned', () => {
  assert.throws(() => K.sanitizeVault({ accounts: 'x' }));
  const out = K.sanitizeVault({
    accounts: [null, { issuer: 'NoSeed' }, { seed: 'ABCDEFGH', issuer: 7, period: -1 }],
    backups: [{ issuer: 'X', codes: [123, 'abc'], used: [1, 5, 'a'] }, { issuer: 'NoCodes' }],
  });
  assert.equal(out.accounts.length, 1);
  assert.equal(out.accounts[0].issuer, 'Unknown');
  assert.equal(out.accounts[0].period, undefined);
  assert.deepEqual(out.backups[0].codes, ['123', 'abc']);
  assert.deepEqual(out.backups[0].used, [1]);
  assert.equal(out.backups.length, 1);
});

test('imports default whitespace-only issuers', async () => {
  const out = await K.readExport(JSON.stringify({
    accounts: [{ seed: 'ABCDEFGH', issuer: ' \t\n ' }, { seed: 'ABCDEFGH', issuer: ' GitHub ' }],
    backups: [{ issuer: ' \t\n ', codes: [] }, { issuer: ' GitHub ', codes: [] }],
  }), base);
  assert.deepEqual(out.accounts.map((a) => a.issuer), ['Unknown', 'GitHub']);
  assert.deepEqual(out.backups.map((b) => b.issuer), ['Unknown', 'GitHub']);
});

test('imports default tones outside the allowlist', async () => {
  const tones = ['constructor', '__proto__', 'toString', 'unknown', '', null,
    'blue', 'green', 'violet', 'amber', 'rose', 'slate', 'teal', 'red'];
  const out = await K.readExport(JSON.stringify({
    accounts: tones.map((tone) => ({ seed: 'ABCDEFGH', tone })),
    backups: tones.map((tone) => ({ codes: [], tone })),
  }), base);
  const expected = tones.map((tone, i) => i < 6 ? 'slate' : tone);
  assert.deepEqual(out.accounts.map((a) => a.tone), expected);
  assert.deepEqual(out.backups.map((b) => b.tone), expected);
});

test('rejects duplicate IDs, unsupported formats and oversized imports', async () => {
  const invalid = [
    { version: 3, ...VAULT },
    { version: 2, vault: env },
    { version: 2, format: 'keyring-export', vault: JSON.stringify(env) },
    { accounts: [VAULT.accounts[0], VAULT.accounts[0]] },
    { accounts: [{ ...VAULT.accounts[0], seed: 'A'.repeat(1025) }] },
    { accounts: Array(501).fill(null) },
    { accounts: [], backups: [{ codes: Array(101).fill('sample') }] },
  ];
  for (const file of invalid) await assert.rejects(K.readExport(JSON.stringify(file), base));
  await assert.rejects(K.readExport(' '.repeat(K.MAX_IMPORT_BYTES + 1), base), /too large/);
  await assert.rejects(K.openVault({ ...env, ct: 'A'.repeat(K.MAX_IMPORT_BYTES + 1) }, base), /Malformed/);
});

test('renaming a provisioned account retains its OTP settings through export and import', async () => {
  const original = { ...VAULT.accounts[0], period: 60, digits: 8, algorithm: 'SHA512' };
  const source = readFileSync(require.resolve('../public/keyring-app.jsx'), 'utf8');
  const save = source.match(/const saveAcc = \(acc\) => \{[\s\S]*?\n  \};/)[0];
  let edited;
  const saveAcc = runInNewContext(`${save}; saveAcc;`, {
    accounts: [original], updateAccounts(accounts) { [edited] = accounts; return true; }, setEditing() {},
  });
  saveAcc({ id: original.id, issuer: 'Renamed' });
  const restored = await K.readExport(await K.buildExport({ accounts: [edited], backups: [] }, params), base);
  assert.deepEqual(restored.accounts[0], { ...original, issuer: 'Renamed' });
});

test('concurrent writers cannot replace a newer snapshot and failed writes can retry', async () => {
  let value = 'original';
  let queue = Promise.resolve();
  const locks = {
    request(name, callback) {
      assert.equal(name, 'keyring-vault');
      const job = queue.then(callback);
      queue = job.catch(() => {});
      return job;
    },
  };
  let quota = false;
  const storage = {
    getItem: () => value,
    setItem: (key, next) => {
      if (quota) throw new Error('Quota exceeded');
      value = next;
    },
  };
  const write = (before, after, active) => K.writeVault(storage, before, after, active, locks);
  const results = await Promise.allSettled([write('original', 'first'), write('original', 'stale')]);
  assert.equal(results[0].status, 'fulfilled');
  assert.match(results[1].reason.message, /another tab/);
  quota = true;
  await assert.rejects(write('first', 'retry'), /Quota/);
  assert.equal(value, 'first');
  quota = false;
  await assert.rejects(write('first', 'hidden', () => false), /locked/);
  await write('first', 'retry');
  assert.equal(value, 'retry');
});

test('Aegis accepts both trailing Base32 variants in the same backup', async () => {
  const { base32Decode } = require('../public/keyring-totp.js');
  const fixture = structuredClone(require('./fixtures/interop/aegis.json'));
  const [entry] = fixture.db.entries;
  entry.info.secret = 'JBSWY3DPEHPK3PXPAA';
  fixture.db.entries.push({ ...entry, uuid: 'second', info: { ...entry.info, secret: 'JBSWY3DPEHPK3PXPAB' } });
  const { accounts } = await K.readExport(JSON.stringify(fixture));
  assert.deepEqual(accounts.map((account) => account.seed), [entry.info.secret, fixture.db.entries[1].info.secret]);
  assert.deepEqual(base32Decode(accounts[0].seed), base32Decode(accounts[1].seed));
});

test('2FAS rejects unknown schemas and missing OTP settings', async () => {
  const fixture = structuredClone(require('./fixtures/interop/2fas.json'));
  await assert.rejects(K.readExport(JSON.stringify({ ...fixture, schemaVersion: 999 })), /Unsupported 2FAS/);
  fixture.services[0].otp = null;
  await assert.rejects(K.readExport(JSON.stringify(fixture)), /Invalid authenticator backup record/);
});
