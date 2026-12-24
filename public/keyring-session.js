// Vault session operations shared by the browser and Node tests.
const sessionCrypto = typeof module !== 'undefined' && module.exports ? require('./keyring-crypto.jsx') : KeyringCrypto;

const MIN_VAULT_PASSWORD = 10;
const unreadableVault = (stored, salt, message = 'Stored vault is unreadable.') =>
  Object.assign(new Error(message), { unreadable: stored, salt });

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
  // Replacing a vault needs the user's own downloaded copy of exactly what is stored.
  const verifyReset = async () => {
    const text = await reset(stored, salt);
    let file;
    try { file = JSON.parse(text); } catch {}
    if (file?.format !== 'keyring-local-recovery' || file.version !== 1 ||
        file.vault !== stored || file.salt !== salt) {
      throw Object.assign(new Error('Select the recovery file downloaded for this vault.'), { recovery: true });
    }
  };
  let resetVerified = false;
  if (stored !== null) {
    let opened;
    try {
      opened = await sessionCrypto.openVault(stored, unlockBase, salt, sessionCrypto.MAX_RECOVERY_BYTES);
    } catch (error) {
      if (error.name !== 'OperationError' && !reset) throw unreadableVault(stored, salt);
      if (reset) {
        await verifyReset();
        resetVerified = true;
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
  let recovery;
  try { recovery = sessionCrypto.recoverVault(raw); }
  catch (error) {
    if (stored !== null && reset && !resetVerified) {
      await verifyReset();
      resetVerified = true;
      recovery = sessionCrypto.recoverVault({ accounts: [], backups: [] });
    } else if (stored !== null) {
      throw unreadableVault(stored, salt, 'Vault contains invalid records. The original vault was preserved.');
    }
    else throw error;
  }
  const { data, skipped, repaired } = recovery;
  let { readOnly } = recovery;
  if ((skipped || repaired) && oldPassword && !reset) {
    throw new Error('Password unchanged. Unlock with the original password to recover records. The original vault was preserved.');
  }
  if (readOnly && oldPassword && !reset) {
    throw new Error('Password unchanged. Unlock with the original password and recover a smaller vault before changing it.');
  }
  if (!params) {
    params = await sessionCrypto.newVaultKey(base);
    if (!readOnly) {
      try { snapshot = await saveVaultDraft(storage, stored, data, params, isActive, locks, legacyRecords); }
      catch (error) {
        if (!legacyRecords || error.name !== 'QuotaExceededError') throw error;
        readOnly = true;
      }
    }
  }
  return {
    data, params, base, snapshot, salt, readOnly, skipped, repaired,
    legacyRecords: readOnly ? legacyRecords : undefined, saved: snapshot !== stored,
  };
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

// Append incoming accounts/backups that are not already in `current`. Existing entries keep their IDs and order.
function mergeVault(current, incoming, newId = () => crypto.randomUUID()) {
  const accountKey = ({ seed, algorithm = 'SHA1', digits = 6, period = 30 }) =>
    JSON.stringify([seed.replace(/\s/g, '').replace(/=+$/, '').toUpperCase(), algorithm, digits, period]);
  const backupKey = ({ issuer, codes }) => JSON.stringify([issuer, codes.map(String)]);
  const ids = new Set([...current.accounts, ...current.backups].map((entry) => entry.id));
  const append = (existing, extra, key) => {
    const known = new Set(existing.map(key));
    const added = (extra ?? []).flatMap((entry) => {
      const k = key(entry);
      if (known.has(k)) return [];
      known.add(k);
      const id = typeof entry.id === 'string' && !ids.has(entry.id) ? entry.id : newId();
      ids.add(id);
      return [{ ...entry, id }];
    });
    return added;
  };
  const accounts = append(current.accounts, incoming.accounts, accountKey);
  const backups = append(current.backups, incoming.backups, backupKey);
  // Matching backups: union the used-code indexes so a burned code never reverts to unused.
  let usedMerged = 0;
  const merged = current.backups.map((entry) => {
    const twin = (incoming.backups ?? []).find((other) => backupKey(other) === backupKey(entry));
    const extra = (twin?.used ?? []).filter((i) => !entry.used.includes(i));
    if (!extra.length) return entry;
    usedMerged += 1;
    return { ...entry, used: [...entry.used, ...extra].sort((a, b) => a - b) };
  });
  return {
    data: { ...current, accounts: [...current.accounts, ...accounts], backups: [...merged, ...backups] },
    added: accounts.length + backups.length + usedMerged,
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { loadVaultSession, saveVaultDraft, updateRecoveryUse, mergeVault };
