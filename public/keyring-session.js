// Vault session operations shared by the browser and Node tests.
const sessionCrypto = typeof module !== 'undefined' && module.exports ? require('./keyring-crypto.jsx') : KeyringCrypto;

async function loadVaultSession(storage, password, { oldPassword, reset, isActive, locks } = {}) {
  const base = await sessionCrypto.passwordKey(password);
  const stored = storage.getItem('kr_vault');
  const salt = storage.getItem('kr_salt');
  let snapshot = stored;
  let raw = { accounts: [], backups: [] };
  let params;
  let legacyPlain = false;
  if (stored !== null) {
    let opened;
    try {
      opened = await sessionCrypto.openVault(stored, base, salt);
    } catch (error) {
      if (reset) {
        reset(stored, salt);
      } else {
        if (!oldPassword) {
          throw Object.assign(new Error('Enter the old vault password to recover your vault.'), { recovery: true });
        }
        try { opened = await sessionCrypto.openVault(stored, await sessionCrypto.passwordKey(oldPassword), salt); }
        catch { throw Object.assign(new Error('Could not unlock with the old vault password.'), { recovery: true }); }
      }
    }
    if (opened) {
      raw = opened.data;
      if (!opened.legacy && !oldPassword && opened.params.iter >= sessionCrypto.KDF_ITER) params = opened.params;
    }
  } else {
    const accounts = storage.getItem('kr_accounts');
    const backups = storage.getItem('kr_backups');
    if (accounts !== null || backups !== null) {
      try {
        raw = { accounts: accounts === null ? [] : JSON.parse(accounts), backups: backups === null ? [] : JSON.parse(backups) };
        if (!Array.isArray(raw.accounts) || !Array.isArray(raw.backups) ||
            raw.accounts.some((entry) => !entry || typeof entry.seed !== 'string' || !entry.seed) ||
            raw.backups.some((entry) => !Array.isArray(entry?.codes))) throw new Error();
      } catch { throw new Error('Legacy vault data is corrupt. The original records were preserved.'); }
      legacyPlain = true;
    }
  }
  let data, readOnly = false;
  try { data = sessionCrypto.sanitizeVault(raw); }
  catch (error) {
    if (!/^Too many vault entries|^Vault entry exceeds limits|^Vault exceeds the storage limit/.test(error.message)) throw error;
    data = sessionCrypto.sanitizeVault(raw, false);
    readOnly = true;
  }
  if (!params) {
    params = await sessionCrypto.newVaultKey(base);
    if (!readOnly) {
      snapshot = await saveVaultDraft(storage, stored, data, params, isActive, locks);
      if (legacyPlain) {
        storage.removeItem('kr_accounts');
        storage.removeItem('kr_backups');
      }
    }
  }
  return { data, params, base, snapshot, readOnly };
}

async function saveVaultDraft(storage, snapshot, data, params, isActive, locks) {
  const next = JSON.stringify(await sessionCrypto.sealVault(data, params));
  await sessionCrypto.writeVault(storage, snapshot, next, isActive, locks);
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
