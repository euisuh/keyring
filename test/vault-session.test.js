const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../public/keyring-crypto.jsx');
const { loadVaultSession, saveVaultDraft, updateRecoveryUse, mergeVault, retainDraft, mergeIntoStored, updateDraftList } = require('../public/keyring-session.js');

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
  await assert.rejects(loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword }), /corrupt/);
  assert.equal(storage.getItem('kr_vault'), null);
  assert.equal(storage.getItem('kr_accounts'), accounts);
  assert.equal(storage.getItem('kr_backups'), '[');
  storage.setItem('kr_backups', JSON.stringify(data.backups));
  const session = await loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword });
  assert.deepEqual((await K.openVault(session.snapshot, session.base)).data, data);
  assert.equal(storage.getItem('kr_accounts'), null);
  assert.equal(storage.getItem('kr_backups'), null);
});

test('old password rotates vault and opens an export with password fallback', async () => {
  const storage = fixture({ kr_accounts: JSON.stringify(data.accounts), kr_backups: JSON.stringify(data.backups) });
  const original = await loadVaultSession(storage, oldPassword, { locks, confirmPassword: oldPassword });
  const exported = await K.buildExport(data, original.params);
  await assert.rejects(loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword }), { recovery: true });
  assert.equal(storage.getItem('kr_vault'), original.snapshot);
  const recovered = await loadVaultSession(storage, newPassword, { oldPassword, locks, confirmPassword: newPassword });
  assert.deepEqual((await K.openVault(recovered.snapshot, recovered.base)).data, data);
  await assert.rejects(K.openVault(recovered.snapshot, original.base));
  assert.deepEqual(await K.readExport(exported, recovered.base, oldPassword), { ...data, encrypted: true });
  const backup = JSON.stringify({ format: 'keyring-local-recovery', version: 1, vault: recovered.snapshot, salt: null });
  for (const invalid of [undefined, backup.replace('keyring-local-recovery', 'other'), backup.replace('PBKDF2', 'changed')]) {
    await assert.rejects(loadVaultSession(storage, oldPassword, { locks, confirmPassword: oldPassword, reset: () => invalid }), /Select the recovery file/);
    assert.equal(storage.getItem('kr_vault'), recovered.snapshot);
  }
  const reset = await loadVaultSession(storage, oldPassword, { locks, confirmPassword: oldPassword, reset: () => backup });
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
  const text = await K.buildExport(opened.data, opened.params);
  assert.deepEqual((await K.openVault(JSON.parse(text).vault, opened.base)).data, raw);
  const recovered = await K.readExport(text, opened.base);
  assert.deepEqual(recovered, { ...raw, encrypted: true, selective: true });
  const selected = K.sanitizeVault({ accounts: recovered.accounts.slice(0, 500), backups: [] });
  await saveVaultDraft(storage, snapshot, selected, opened.params, () => true, locks);
  assert.deepEqual((await K.readExport(await K.buildExport(selected, opened.params), opened.base)).accounts, selected.accounts);
});

test('pending draft cannot save after lock or overwrite a newer vault', async () => {
  const storage = fixture({});
  const session = await loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword });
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

test('Aegis plaintext import preserves TOTP settings and skips unsupported entries', async () => {
  const entry = { type: 'totp', uuid: 'aegis-01', issuer: 'Example', name: 'alice', favorite: true,
    info: { secret: account.seed, algo: 'SHA512', digits: 8, period: 60 } };
  const file = { version: 1, header: { slots: null, params: null }, db: { version: 4, entries: [entry] } };
  assert.deepEqual((await K.readExport(JSON.stringify(file))).accounts[0],
    { ...account, id: entry.uuid, fav: true, algorithm: 'SHA512', digits: 8, period: 60 });
  file.db.entries.push({ ...entry, uuid: 'aegis-02', type: 'hotp' }, { ...entry, uuid: 'aegis-03', type: 'steam' });
  const mixed = await K.readExport(JSON.stringify(file));
  assert.equal(mixed.accounts.length, 1);
  assert.equal(mixed.unsupported, 2);
});

test('2FAS plaintext import keeps TOTP entries and counts the rest', async () => {
  const otp = { issuer: 'Example', account: 'alice', digits: 8, period: 60, algorithm: 'SHA256', tokenType: 'TOTP' };
  const file = { schemaVersion: 4, services: [
    { name: 'Example', secret: account.seed, otp },
    { name: 'Steam', secret: account.seed, otp: { ...otp, tokenType: 'STEAM' } },
    { name: 'Counter', secret: account.seed, otp: { ...otp, tokenType: 'HOTP' } },
  ] };
  const imported = await K.readExport(JSON.stringify(file));
  assert.equal(imported.unsupported, 2);
  assert.equal(imported.accounts.length, 1);
  assert.deepEqual(
    [imported.accounts[0].issuer, imported.accounts[0].account, imported.accounts[0].algorithm, imported.accounts[0].digits, imported.accounts[0].period],
    ['Example', 'alice', 'SHA256', 8, 60]);
  await assert.rejects(K.readExport(JSON.stringify({ ...file, servicesEncrypted: 'x' })), /Unsupported export format|Invalid/);
});

test('legacy migration leaves invalid secrets and used indexes unchanged', async () => {
  for (const raw of [
    { ...data, accounts: [{ ...account, seed: 'INVALID!' }] },
    { ...data, backups: [{ ...data.backups[0], used: [2] }] },
  ]) {
    const accounts = JSON.stringify(raw.accounts);
    const backups = JSON.stringify(raw.backups);
    const storage = fixture({ kr_accounts: accounts, kr_backups: backups });
    await assert.rejects(loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword }), /original records were preserved/);
    assert.equal(storage.getItem('kr_vault'), null);
    assert.equal(storage.getItem('kr_accounts'), accounts);
    assert.equal(storage.getItem('kr_backups'), backups);
  }
});

test('encrypted exports above 4 MiB round-trip through bounded selective recovery', async () => {
  const code = 'x'.repeat(256);
  const raw = { accounts: [account], backups: Array.from({ length: 123 }, (_, i) => ({
    ...data.backups[0], id: String(i), codes: Array(100).fill(code),
  })) };
  const base = await K.passwordKey(oldPassword);
  const params = await K.newVaultKey(base);
  const text = await K.buildExport(raw, params);
  assert.ok(text.length > K.MAX_IMPORT_BYTES);
  const storage = fixture({ kr_vault: JSON.stringify(JSON.parse(text).vault) });
  assert.equal((await loadVaultSession(storage, oldPassword, { locks })).readOnly, true);
  assert.deepEqual(await K.readExport(text, base), { ...raw, selective: true, encrypted: true });
  await assert.rejects(K.readExport(' '.repeat(K.MAX_RECOVERY_BYTES + 2049), base), /too large/);
});

test('a mistyped replacement password leaves the stored vault byte-identical', async () => {
  const storage = fixture({});
  await assert.rejects(loadVaultSession(storage, 'short', { confirmPassword: 'short', locks }), /10 characters/);
  assert.equal(storage.getItem('kr_vault'), null);
  const { snapshot } = await loadVaultSession(storage, oldPassword, { confirmPassword: oldPassword, locks });
  await assert.rejects(loadVaultSession(storage, 'fixture-typo', { oldPassword, confirmPassword: newPassword, locks }), /do not match/);
  assert.equal(storage.getItem('kr_vault'), snapshot);
});

test('non-crypto errors preserve the unreadable vault unless the user resets', async () => {
  const snapshot = '{malformed';
  const storage = fixture({ kr_vault: snapshot });
  await assert.rejects(loadVaultSession(storage, newPassword, { confirmPassword: newPassword, locks }),
    { message: 'Stored vault is unreadable.', unreadable: snapshot });
  assert.equal(storage.getItem('kr_vault'), snapshot);
});

test('unreadable vault resets only with matching recovery file', async () => {
  for (const [snapshot, salt] of [['{malformed', null], ['{"v":2}', 'c2FsdA==']]) {
    const entries = { kr_vault: snapshot };
    if (salt) entries.kr_salt = salt;
    const storage = fixture(entries);
    const file = (over = {}) => JSON.stringify({ format: 'keyring-local-recovery', version: 1, vault: snapshot, salt, ...over });
    const opts = (reset) => ({ reset, confirmPassword: newPassword, locks });
    for (const bad of [undefined, '{}', file({ vault: 'other' }), file({ salt: 'other' })]) {
      await assert.rejects(loadVaultSession(storage, newPassword, opts(() => bad)), /Select the recovery file/);
      assert.equal(storage.getItem('kr_vault'), snapshot);
    }
    const session = await loadVaultSession(storage, newPassword, opts(() => file()));
    assert.deepEqual(session.data, { accounts: [], backups: [] });
    assert.deepEqual((await K.openVault(session.snapshot, session.base)).data, { accounts: [], backups: [] });
  }
});

test('mergeVault ignores renamed labels when the secret and settings match', () => {
  const { mergeVault } = require('../public/keyring-session.js');
  const renamed = { ...account, id: 'r1', issuer: 'Renamed', account: 'alice@new' };
  assert.equal(mergeVault(data, { accounts: [renamed] }).added, 0);
  assert.equal(mergeVault(data, { accounts: [{ ...renamed, digits: 8 }] }).added, 1);
});

test('oversized legacy plaintext is cleaned up only after a verified replacement', async () => {
  const accounts = JSON.stringify(Array.from({ length: 501 }, (_, i) => ({ ...account, id: String(i) })));
  const backups = JSON.stringify(data.backups);
  const storage = fixture({ kr_accounts: accounts, kr_backups: backups });
  const session = await loadVaultSession(storage, oldPassword, { confirmPassword: oldPassword, locks });
  assert.equal(session.readOnly, true);
  assert.equal(storage.getItem('kr_accounts'), accounts);
  storage.setItem('kr_backups', '[]');
  const replace = () => saveVaultDraft(storage, session.snapshot, data, session.params, () => true, locks, session.legacyRecords);
  await assert.rejects(replace(), /Legacy vault changed/);
  assert.equal(storage.getItem('kr_vault'), null);
  storage.setItem('kr_backups', backups);
  const saved = await replace();
  assert.deepEqual((await K.openVault(saved, session.base)).data, data);
  assert.equal(storage.getItem('kr_accounts'), null);
  assert.equal(storage.getItem('kr_backups'), null);
});

test('oversized vault rejects rotation and stays accessible under its original password', async () => {
  const original = await K.passwordKey(oldPassword);
  const params = await K.newVaultKey(original);
  const snapshot = JSON.stringify(await K.sealVault({ ...data,
    backups: [{ ...data.backups[0], codes: Array(101).fill('one') }],
  }, params));
  const storage = fixture({ kr_vault: snapshot });
  await assert.rejects(loadVaultSession(storage, newPassword, { oldPassword, confirmPassword: newPassword, locks }), /Password unchanged/);
  assert.equal(storage.getItem('kr_vault'), snapshot);
  assert.equal((await loadVaultSession(storage, oldPassword, { locks })).readOnly, true);
});

test('encrypted legacy export offers selective recovery when a seed is invalid', async () => {
  const base = await K.passwordKey(oldPassword);
  const params = await K.newVaultKey(base);
  const exported = await K.buildExport({ ...data, accounts: [
    ...data.accounts, { ...account, id: 'broken', seed: 'X!' },
  ] }, params);
  assert.deepEqual(await K.readExport(exported, base), { ...data, encrypted: true, selective: true, skipped: 1 });
});

test('unrecoverable record shapes preserve ciphertext and block password rotation', async () => {
  const base = await K.passwordKey(oldPassword);
  const params = await K.newVaultKey(base);
  for (const raw of [
    { ...data, accounts: [...data.accounts, { id: 'missing-seed' }] },
    { ...data, accounts: {} },
    { ...data, backups: [{ ...data.backups[0], codes: [Number.MAX_SAFE_INTEGER + 1] }] },
  ]) {
    const snapshot = JSON.stringify(await K.sealVault(raw, params));
    const storage = fixture({ kr_vault: snapshot });
    await assert.rejects(loadVaultSession(storage, newPassword, { oldPassword, confirmPassword: newPassword, locks }),
      /original vault was preserved/);
    await assert.rejects(loadVaultSession(storage, oldPassword, { locks }), {
      message: 'Vault contains invalid records. The original vault was preserved.',
      unreadable: snapshot,
    });
    assert.equal(storage.getItem('kr_vault'), snapshot);
  }
});


test('read-only unlock skips invalid seeds and repairs indexes without rewriting ciphertext', async () => {
  const params = await K.newVaultKey(await K.passwordKey(oldPassword));
  const raw = {
    accounts: [...data.accounts, { ...account, id: 'broken', seed: 'INVALID!' }],
    backups: [{ ...data.backups[0], used: [0, 2] }],
  };
  const snapshot = JSON.stringify(await K.sealVault(raw, params));
  const storage = fixture({ kr_vault: snapshot });
  const session = await loadVaultSession(storage, oldPassword, { locks });
  assert.equal(session.readOnly, true);
  assert.equal(session.skipped, 1);
  assert.equal(session.repaired, 1);
  assert.deepEqual(session.data, { ...data, backups: [{ ...data.backups[0], used: [0] }] });
  await assert.rejects(loadVaultSession(storage, newPassword, { oldPassword, confirmPassword: newPassword, locks }),
    /original vault was preserved/);
  assert.equal(storage.getItem('kr_vault'), snapshot);
});

test('legacy plaintext remains exportable when storage has no room for ciphertext', async () => {
  const accounts = JSON.stringify(data.accounts);
  const backups = JSON.stringify(data.backups);
  const storage = fixture({ kr_accounts: accounts, kr_backups: backups });
  storage.setItem = () => { throw new DOMException('Storage full', 'QuotaExceededError'); };
  const session = await loadVaultSession(storage, oldPassword, { confirmPassword: oldPassword, locks });
  assert.equal(session.readOnly, true);
  assert.equal(session.saved, false);
  assert.deepEqual(session.legacyRecords, { kr_accounts: accounts, kr_backups: backups });
  const exported = await K.buildExport(session.data, session.params);
  assert.deepEqual(await K.readExport(exported, session.base), { ...data, encrypted: true });
  assert.equal(storage.getItem('kr_accounts'), accounts);
  assert.equal(storage.getItem('kr_backups'), backups);
  assert.equal(storage.getItem('kr_vault'), null);
});

test('mergeVault keeps existing IDs and order, appends only new identities', () => {
  const { mergeVault } = require('../public/keyring-session.js');
  const fresh = { id: 'x2', issuer: 'Other', account: 'bob', seed: 'GEZDGNBVGY3TQOJQ', tone: 'blue', fav: false };
  const dupe = { ...account, id: 'zz', seed: 'jbsw y3dp ehpk 3pxp==' };
  const clash = { id: 'a1', issuer: 'Third', account: 'carol', seed: 'MFRGGZDFMZTWQ2LK', tone: 'blue', fav: false };
  const backups = [data.backups[0], { id: 'b2', issuer: 'Other', tone: 'slate', codes: ['x'], used: [] }];
  const { data: merged, added } = mergeVault(data, { accounts: [dupe, fresh, clash], backups }, () => 'new-id');
  assert.equal(added, 3);
  assert.deepEqual(merged.accounts.map((a) => a.id), ['a1', 'x2', 'new-id']);
  assert.deepEqual(merged.backups.map((b) => b.id), ['b1', 'b2']);
  assert.equal(merged.accounts[0], data.accounts[0]);
  K.sanitizeVault(merged);
  assert.equal(mergeVault(merged, merged).added, 0);
  const full = { accounts: Array.from({ length: 500 }, (_, i) => ({ ...account, id: `f${i}`, seed: 'JBSWY3DPEHPK3PXQ', account: `u${i}` })), backups: [] };
  assert.throws(() => K.sanitizeVault(mergeVault(full, { accounts: [fresh] }).data), /Too many/);
});

test('mergeVault unions used recovery-code indexes for matching backups', () => {
  const { mergeVault } = require('../public/keyring-session.js');
  const local = { accounts: [], backups: [{ id: 'b1', issuer: 'X', tone: 'slate', codes: ['a', 'b', 'c'], used: [2] }] };
  const incoming = { accounts: [], backups: [{ id: 'z', issuer: 'X', tone: 'slate', codes: ['a', 'b', 'c'], used: [0, 2] }] };
  const { data: merged, added } = mergeVault(local, incoming);
  assert.equal(added, 1);
  assert.deepEqual(merged.backups.map((b) => [b.id, b.used]), [['b1', [0, 2]]]);
  assert.equal(mergeVault(merged, incoming).added, 0);
});

const draftLocks = { request(name, callback) { assert.equal(name, 'keyring-recovery-drafts'); return callback(); } };

test('auto-lock keeps the draft when the in-flight save hits a stale vault', async () => {
  const storage = fixture({});
  const session = await loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword });
  await saveVaultDraft(storage, session.snapshot, data, session.params, () => true, locks);
  const draft = { data: { accounts: [{ ...account, id: 'a2', issuer: 'Second' }], backups: [] } };
  const saving = saveVaultDraft(storage, session.snapshot, draft.data, session.params, () => true, locks);
  await assert.rejects(saving, /another tab/);
  await retainDraft(storage, draft, session.params, saving, draftLocks);
  const [kept] = JSON.parse(storage.getItem('kr_vault_draft'));
  assert.deepEqual((await K.openVault(kept, session.base)).data, draft.data);
  assert.doesNotMatch(storage.getItem('kr_vault_draft'), /JBSWY3DPEHPK3PXP/);
});

test('auto-lock writes no draft when the in-flight save succeeds', async () => {
  const storage = fixture({});
  const session = await loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword });
  const saving = saveVaultDraft(storage, session.snapshot, data, session.params, () => true, locks);
  await retainDraft(storage, { data }, session.params, saving, draftLocks);
  assert.equal(storage.getItem('kr_vault_draft'), null);
});

test('updateDraftList removes the key when the list empties', async () => {
  const storage = fixture({ kr_vault_draft: '["x"]' });
  assert.deepEqual(await updateDraftList(storage, (items) => items.filter((i) => i !== 'x'), draftLocks), []);
  assert.equal(storage.getItem('kr_vault_draft'), null);
});

test('mergeIntoStored carries pending additions onto the vault another tab saved', async () => {
  const storage = fixture({});
  const session = await loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword });
  const other = { ...data, accounts: [...data.accounts, { ...account, id: 'a3', issuer: 'Other', seed: 'GEZDGNBVGY3TQOJQ' }] };
  const stored = await saveVaultDraft(storage, session.snapshot, other, session.params, () => true, locks);
  const mine = { accounts: [{ ...account, id: 'a4', issuer: 'Mine', seed: 'MFRGGZDFMZTWQ2LK' }], backups: [] };
  const merged = await mergeIntoStored(storage, session.base, mine);
  assert.equal(merged.snapshot, stored);
  assert.equal(merged.added, 1);
  assert.deepEqual(merged.data.accounts.map((a) => a.issuer), ['Example', 'Other', 'Mine']);
  // The merged vault saves against the snapshot that was read, so a third write still loses.
  await saveVaultDraft(storage, merged.snapshot, merged.data, merged.params, () => true, locks);
  await assert.rejects(saveVaultDraft(storage, merged.snapshot, merged.data, merged.params, () => true, locks), /another tab/);
});

test('mergeIntoStored rejects a vault under a different password', async () => {
  const storage = fixture({});
  await loadVaultSession(storage, newPassword, { locks, confirmPassword: newPassword });
  await assert.rejects(mergeIntoStored(storage, await K.passwordKey(oldPassword), data), { name: 'OperationError' });
});

test('mergeVault flags an account that is already in the vault', () => {
  assert.equal(mergeVault(data, { accounts: [{ ...account, id: 'new', issuer: 'Renamed' }] }).added, 0);
});
