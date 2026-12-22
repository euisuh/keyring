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
      opened = await sessionCrypto.openVault(stored, base, salt, sessionCrypto.MAX_RECOVERY_BYTES);
    } catch (error) {
      if (reset) {
        const text = await reset(stored, salt);
        let file;
        try { file = JSON.parse(text); } catch {}
        if (file?.format !== 'keyring-local-recovery' || file.version !== 1 ||
            file.vault !== stored || file.salt !== salt) {
          throw Object.assign(new Error('Select the recovery file downloaded for this vault.'), { recovery: true });
        }
      } else {
        if (!oldPassword) {
          throw Object.assign(new Error('Enter the old vault password to recover your vault.'), { recovery: true });
        }
        try { opened = await sessionCrypto.openVault(stored, await sessionCrypto.passwordKey(oldPassword), salt, sessionCrypto.MAX_RECOVERY_BYTES); }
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
        raw = sessionCrypto.sanitizeImport(raw, false);
      } catch { throw new Error('Legacy vault data is corrupt. The original records were preserved.'); }
      legacyPlain = true;
    }
  }
  let data, readOnly = false;
  try { data = sessionCrypto.sanitizeVault(raw); }
  catch (error) {
    if (!sessionCrypto.isVaultLimit(error)) throw error;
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
