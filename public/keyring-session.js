// Vault session operations shared by the browser and Node tests.
const sessionCrypto = typeof module !== 'undefined' && module.exports ? require('./keyring-crypto.jsx') : KeyringCrypto;

const MIN_VAULT_PASSWORD = 10;
const unreadableVault = (stored) => Object.assign(new Error('Stored vault is unreadable.'), { unreadable: stored });

async function loadVaultSession(storage, password, { oldPassword, confirmPassword, reset, isActive, locks } = {}) {
  const validateNewPassword = () => {
    if (password !== confirmPassword) throw new Error('New passwords do not match.');
    if (password.length < MIN_VAULT_PASSWORD) throw new Error('Use at least 10 characters for the new password.');
  };
  const stored = storage.getItem('kr_vault');
  if (stored === null || oldPassword || reset) validateNewPassword();
  const base = await sessionCrypto.passwordKey(password);
  const unlockBase = oldPassword && !reset ? await sessionCrypto.passwordKey(oldPassword) : base;
  const salt = storage.getItem('kr_salt');
  let snapshot = stored;
  let raw = { accounts: [], backups: [] };
  let params;
  let legacyRecords;
  if (stored !== null) {
    let opened;
    try {
      opened = await sessionCrypto.openVault(stored, unlockBase, salt, sessionCrypto.MAX_RECOVERY_BYTES);
    } catch (error) {
      if (error.name !== 'OperationError') throw unreadableVault(stored);
      if (reset) {
        const text = await reset(stored, salt);
        let file;
        try { file = JSON.parse(text); } catch {}
        if (file?.format !== 'keyring-local-recovery' || file.version !== 1 ||
            file.vault !== stored || file.salt !== salt) {
          throw Object.assign(new Error('Select the recovery file downloaded for this vault.'), { recovery: true });
        }
      } else {
        throw Object.assign(new Error(oldPassword ? 'Could not unlock with the old vault password.' :
          'Incorrect password. Try again or enter your old vault password to change it.'), { recovery: true });
      }
    }
    if (opened) {
      raw = opened.data;
      if (!opened.legacy && (!oldPassword || reset) && opened.params.iter >= sessionCrypto.KDF_ITER) params = opened.params;
    }
  } else {
    const accounts = storage.getItem('kr_accounts');
    const backups = storage.getItem('kr_backups');
    if (accounts !== null || backups !== null) {
      try {
        raw = { accounts: accounts === null ? [] : JSON.parse(accounts), backups: backups === null ? [] : JSON.parse(backups) };
        raw = sessionCrypto.sanitizeImport(raw, false);
      } catch { throw new Error('Legacy vault data is corrupt. The original records were preserved.'); }
      legacyRecords = { kr_accounts: accounts, kr_backups: backups };
    }
  }
  let data, readOnly = false;
  try { data = sessionCrypto.sanitizeVault(raw); }
  catch (error) {
    if (!sessionCrypto.isVaultLimit(error)) {
      if (stored !== null) throw unreadableVault(stored);
      throw error;
    }
    data = sessionCrypto.sanitizeVault(raw, false);
    readOnly = true;
  }
  if (readOnly && oldPassword && !reset) {
    throw new Error('Password unchanged. Unlock with the original password and recover a smaller vault before changing it.');
  }
  if (!params) {
    if (!readOnly && stored !== null) {
      try { data = sessionCrypto.sanitizeImport(raw); }
      catch { throw new Error('Vault was not rewritten because it contains invalid records. The original vault was preserved.'); }
    }
    params = await sessionCrypto.newVaultKey(base);
    if (!readOnly) {
      snapshot = await saveVaultDraft(storage, stored, data, params, isActive, locks, legacyRecords);
    }
  }
  return { data, params, base, snapshot, readOnly, legacyRecords: readOnly ? legacyRecords : undefined, saved: snapshot !== stored };
}

async function saveVaultDraft(storage, snapshot, data, params, isActive, locks, legacyRecords) {
  const next = JSON.stringify(await sessionCrypto.sealVault(data, params));
  await sessionCrypto.writeVault(storage, snapshot, next, isActive, locks, legacyRecords);
  return next;
}

function updateRecoveryUse(data, id, index, code, used) {
  const backup = data.backups.find((entry) => entry.id === id);
  if (!backup || backup.codes[index] !== code || backup.used.includes(index) === used) return null;
  return {
    accounts: data.accounts,
    backups: data.backups.map((entry) => entry === backup ? {
      ...entry, used: used ? [...entry.used, index] : entry.used.filter((i) => i !== index),
    } : entry),
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { loadVaultSession, saveVaultDraft, updateRecoveryUse };
