const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../public/keyring-crypto.jsx');
const { loadVaultSession, saveVaultDraft, updateRecoveryUse } = require('../public/keyring-session.js');

const account = { id: 'a1', issuer: 'Example', account: 'alice', seed: 'JBSWY3DPEHPK3PXP', tone: 'slate', fav: false };
const data = { accounts: [account], backups: [{ id: 'b1', issuer: 'Example', tone: 'slate', codes: ['one', 'two'], used: [] }] };
const locks = { request(name, callback) { assert.equal(name, 'keyring-vault'); return callback(); } };
const oldPassword = 'fixture-old';
const newPassword = 'fixture-new';

function fixture(entries) {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
}

test('legacy migration preserves both originals on malformed backup JSON', async () => {
  const accounts = JSON.stringify(data.accounts);
  const storage = fixture({ kr_accounts: accounts, kr_backups: '[' });
  await assert.rejects(loadVaultSession(storage, newPassword, { locks }), /corrupt/);
  assert.equal(storage.getItem('kr_vault'), null);
  assert.equal(storage.getItem('kr_accounts'), accounts);
  assert.equal(storage.getItem('kr_backups'), '[');
  storage.setItem('kr_backups', JSON.stringify(data.backups));
  const session = await loadVaultSession(storage, newPassword, { locks });
  assert.deepEqual((await K.openVault(session.snapshot, session.base)).data, data);
  assert.equal(storage.getItem('kr_accounts'), null);
  assert.equal(storage.getItem('kr_backups'), null);
});

test('old password rotates vault and opens an export with password fallback', async () => {
  const storage = fixture({ kr_accounts: JSON.stringify(data.accounts), kr_backups: JSON.stringify(data.backups) });
  const original = await loadVaultSession(storage, oldPassword, { locks });
  const exported = await K.buildExport(data, original.params);
  await assert.rejects(loadVaultSession(storage, newPassword, { locks }), { recovery: true });
  assert.equal(storage.getItem('kr_vault'), original.snapshot);
  const recovered = await loadVaultSession(storage, newPassword, { oldPassword, locks });
  assert.deepEqual((await K.openVault(recovered.snapshot, recovered.base)).data, data);
  await assert.rejects(K.openVault(recovered.snapshot, original.base));
  assert.deepEqual(await K.readExport(exported, recovered.base, oldPassword), { ...data, encrypted: true });
  let backup;
  const reset = await loadVaultSession(storage, oldPassword, { locks, reset: (vault, salt) => {
    backup = JSON.stringify({ format: 'keyring-local-recovery', version: 1, vault, salt });
  } });
  assert.deepEqual(reset.data, { accounts: [], backups: [] });
  assert.deepEqual(await K.readExport(backup, reset.base, newPassword), { ...data, encrypted: true });
});

test('oversized existing vault is readable and exportable without rewriting storage', async () => {
  const params = await K.newVaultKey(await K.passwordKey(oldPassword));
  const raw = { accounts: Array.from({ length: 501 }, (_, i) => ({ ...account, id: String(i) })),
    backups: [{ ...data.backups[0], codes: Array(101).fill('fixture') }] };
  const snapshot = JSON.stringify(await K.sealVault(raw, params));
  const storage = fixture({ kr_vault: snapshot });
  const opened = await loadVaultSession(storage, oldPassword, { locks });
  assert.equal(opened.readOnly, true);
  assert.deepEqual(opened.data, raw);
  assert.equal(storage.getItem('kr_vault'), snapshot);
  const exported = JSON.parse(await K.buildExport(opened.data, opened.params));
  assert.deepEqual((await K.openVault(exported.vault, opened.base)).data, raw);
});

test('pending draft cannot save after lock or overwrite a newer vault', async () => {
  const storage = fixture({});
  const session = await loadVaultSession(storage, newPassword, { locks });
  await assert.rejects(saveVaultDraft(storage, session.snapshot, data, session.params, () => false, locks), /locked/);
  assert.equal(storage.getItem('kr_vault'), session.snapshot);
  const next = await saveVaultDraft(storage, session.snapshot, data, session.params, () => true, locks);
  await assert.rejects(saveVaultDraft(storage, session.snapshot, data, session.params, () => true, locks), /another tab/);
  assert.equal(storage.getItem('kr_vault'), next);
});

test('deferred recovery copy updates latest accounts only if the original code matches', () => {
  const latest = { ...data, accounts: [...data.accounts, { ...account, id: 'a2' }] };
  assert.equal(updateRecoveryUse(latest, 'b1', 0, 'replaced code', true), null);
  const updated = updateRecoveryUse(latest, 'b1', 0, 'one', true);
  assert.equal(updated.accounts, latest.accounts);
  assert.deepEqual(updated.backups[0].used, [0]);
  assert.deepEqual(data.backups[0].used, []);
});

test('import validates seeds and used indexes before replacement', async () => {
  await assert.rejects(K.readExport(JSON.stringify({ accounts: [{ ...account, seed: 'INVALID!' }] })), /base32/);
  for (const used of [[0, 0], [2], [-1], ['0']]) {
    const invalid = { ...data, backups: [{ ...data.backups[0], used }] };
    await assert.rejects(K.readExport(JSON.stringify(invalid)), /indexes/);
  }
});

test('Aegis plaintext import preserves TOTP settings and rejects unsupported entries', async () => {
  const entry = { type: 'totp', uuid: 'aegis-01', issuer: 'Example', name: 'alice', favorite: true,
    info: { secret: account.seed, algo: 'SHA512', digits: 8, period: 60 } };
  const file = { version: 1, header: { slots: null, params: null }, db: { version: 4, entries: [entry] } };
  assert.deepEqual((await K.readExport(JSON.stringify(file))).accounts[0],
    { ...account, id: entry.uuid, fav: true, algorithm: 'SHA512', digits: 8, period: 60 });
  file.db.entries.push({ ...entry, type: 'hotp' });
  await assert.rejects(K.readExport(JSON.stringify(file)), /TOTP entries only/);
});
