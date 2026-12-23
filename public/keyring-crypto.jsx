// keyring-crypto.jsx — vault encryption, plain JS (no JSX) so Node can test it.
// Loaded in the browser via Babel like the other .jsx files; required by
// test/vault-crypto.test.js under Node's built-in WebCrypto.
//
// Stored vault (v2), a JSON envelope:
//   {"v":2,"kdf":"PBKDF2-SHA256","iter":600000,"salt":<b64 16B>,"iv":<b64 12B>,"ct":<b64>}
//   key = PBKDF2-HMAC-SHA256(password, salt, iter) -> AES-GCM-256
//   AAD = "keyring/v2/PBKDF2-SHA256/<iter>/<salt b64>" so header edits fail auth.
// Legacy vault (v1, before 2026-10): base64(iv[12] || ct), no AAD, salt in
//   localStorage kr_salt, 210 000 iterations. Opened read-only, then re-sealed as v2.

const KDF_NAME = 'PBKDF2-SHA256';
const KDF_ITER = 600000;        // OWASP Password Storage Cheat Sheet, PBKDF2-HMAC-SHA256
const LEGACY_ITER = 210000;
const MIN_ITER = 100000;        // refuse envelopes weaker than this
const MAX_ITER = 10000000;      // refuse envelopes that would hang the tab
const SALT_LEN = 16;
const IV_LEN = 12;
const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
const MAX_RECOVERY_BYTES = 8 * 1024 * 1024;

async function writeVault(storage, before, after, active = () => true, locks = globalThis.navigator?.locks, legacyRecords) {
  const write = () => {
    if (!active()) throw new Error('Vault is locked.');
    if (storage.getItem('kr_vault') !== before) throw new Error('Vault changed in another tab.');
    const legacy = Object.entries(legacyRecords ?? {});
    if (legacy.some(([key, value]) => storage.getItem(key) !== value)) {
      throw new Error('Legacy vault changed in another tab.');
    }
    storage.setItem('kr_vault', after);
    for (const [key] of legacy) storage.removeItem(key);
  };
  if (locks) return locks.request('keyring-vault', write);
  if (typeof window === 'undefined') return write();
  throw new Error('Saving requires a browser with Web Locks support.');
}

function b64enc(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}
function b64dec(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

// Non-extractable PBKDF2 base key. Kept for the session so encrypted imports
// with a different salt can be opened without holding the password string.
function passwordKey(password) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
}
function deriveKey(baseKey, salt, iterations) {
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}
function envelopeAad(iter, saltB64) {
  return new TextEncoder().encode(`keyring/v2/${KDF_NAME}/${iter}/${saltB64}`);
}

// New vault params: fresh random salt, current iteration count.
async function newVaultKey(baseKey) {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  return { key: await deriveKey(baseKey, salt, KDF_ITER), salt, iter: KDF_ITER };
}

// Encrypt with a fresh random IV on every call. Returns the envelope object.
async function sealVault(data, { key, salt, iter }) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const saltB64 = b64enc(salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: envelopeAad(iter, saltB64) },
    key,
    new TextEncoder().encode(JSON.stringify(data))
  ));
  return { v: 2, kdf: KDF_NAME, iter, salt: saltB64, iv: b64enc(iv), ct: b64enc(ct) };
}

function parseEnvelope(env, maxBytes) {
  if (typeof env === 'string') env = JSON.parse(env);
  if (!env || env.v !== 2 || env.kdf !== KDF_NAME) throw new Error('Unsupported vault format');
  if (!Number.isInteger(env.iter) || env.iter < MIN_ITER || env.iter > MAX_ITER) throw new Error('Unsupported KDF parameters');
  if (typeof env.salt !== 'string' || env.salt.length !== 24 ||
      typeof env.iv !== 'string' || env.iv.length !== 16 ||
      typeof env.ct !== 'string' || env.ct.length > maxBytes) throw new Error('Malformed vault');
  const salt = b64dec(env.salt), iv = b64dec(env.iv), ct = b64dec(env.ct);
  if (salt.length !== SALT_LEN || iv.length !== IV_LEN || ct.length < 16) throw new Error('Malformed vault');
  return { iter: env.iter, saltB64: env.salt, salt, iv, ct };
}

// Open a stored vault string (v2 envelope or legacy base64) or a v2 envelope
// object. Throws on wrong password or any tampering.
// Returns { data, params: {key, salt, iter}, legacy }.
async function openVault(stored, baseKey, legacySaltB64, maxBytes = MAX_IMPORT_BYTES) {
  if (typeof stored === 'string' && stored.length > maxBytes) throw new Error('Vault is too large');
  if (typeof stored === 'string' && !stored.trimStart().startsWith('{')) {
    if (!legacySaltB64) throw new Error('Legacy vault without salt');
    const salt = b64dec(legacySaltB64);
    const key = await deriveKey(baseKey, salt, LEGACY_ITER);
    const bytes = b64dec(stored);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, IV_LEN) }, key, bytes.slice(IV_LEN));
    return { data: JSON.parse(new TextDecoder().decode(plain)), params: { key, salt, iter: LEGACY_ITER }, legacy: true };
  }
  const e = parseEnvelope(stored, maxBytes);
  const key = await deriveKey(baseKey, e.salt, e.iter);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: e.iv, additionalData: envelopeAad(e.iter, e.saltB64) }, key, e.ct
  );
  return { data: JSON.parse(new TextDecoder().decode(plain)), params: { key, salt: e.salt, iter: e.iter }, legacy: false };
}

// Shape-check vault contents from storage or an import file. Drops accounts
// without a seed and backups without a codes array, fills missing labels;
// throws if there is no accounts array.
function sanitizeVault(data, enforceLimits = true) {
  if (!data || !Array.isArray(data.accounts) ||
      (data.backups !== undefined && !Array.isArray(data.backups))) throw new Error('Invalid vault data');
  const ids = new Set();
  const idFor = (entry) => {
    const id = entry.id ?? crypto.randomUUID();
    if (typeof id !== 'string' || !id.trim() || id.length > 128 || ids.has(id)) throw new Error('Invalid or duplicate vault ID');
    ids.add(id);
    return id;
  };
  if (enforceLimits && (data.accounts.length > 500 || (data.backups?.length ?? 0) > 100)) throw new Error('Too many vault entries');
  for (const entry of enforceLimits ? [...data.accounts, ...(data.backups ?? [])] : []) {
    if (!entry) continue;
    if ([entry.issuer, entry.account].some((v) => typeof v === 'string' && v.length > 256) ||
        (typeof entry.seed === 'string' && entry.seed.length > 1024) ||
        (Array.isArray(entry.codes) && (entry.codes.length > 100 || entry.codes.some(
          (code) => !['string', 'number'].includes(typeof code) || String(code).length > 256
        ))) || (Array.isArray(entry.used) && entry.used.length > 100)) throw new Error('Vault entry exceeds limits');
  }
  const str = (v) => typeof v === 'string';
  const tones = ['blue', 'green', 'violet', 'amber', 'rose', 'slate', 'teal', 'red'];
  const accounts = data.accounts
    .filter((a) => a && str(a.seed) && a.seed)
    .map((a) => ({
      id: idFor(a),
      issuer: (str(a.issuer) && a.issuer.trim()) || 'Unknown',
      account: str(a.account) && a.account ? a.account : '—',
      seed: a.seed,
      tone: tones.includes(a.tone) ? a.tone : 'slate',
      fav: a.fav === true,
      ...(['SHA1', 'SHA256', 'SHA512'].includes(a.algorithm) ? { algorithm: a.algorithm } : {}),
      ...([6, 8].includes(a.digits) ? { digits: a.digits } : {}),
      ...(Number.isInteger(a.period) && a.period > 0 && a.period <= 3600 ? { period: a.period } : {}),
    }));
  const backups = (Array.isArray(data.backups) ? data.backups : [])
    .filter((b) => b && Array.isArray(b.codes))
    .map((b) => {
      const codes = b.codes.map((c) => String(c)); // keep indexes so `used` stays aligned
      return {
        id: idFor(b),
        issuer: (str(b.issuer) && b.issuer.trim()) || 'Unknown', tone: tones.includes(b.tone) ? b.tone : 'slate', codes,
        used: [...new Set((Array.isArray(b.used) ? b.used : []).filter((n) => Number.isInteger(n) && n >= 0 && n < codes.length))],
      };
    });
  const clean = { accounts, backups };
  // Base64 expands ciphertext by 4/3. Leave room for the tag and export metadata.
  if (enforceLimits && new TextEncoder().encode(JSON.stringify(clean)).length > Math.floor((MAX_IMPORT_BYTES - 2048) * 3 / 4)) {
    throw new Error('Vault exceeds the storage limit');
  }
  return clean;
}

// Export file: {"format":"keyring-export","version":2,"exportedAt":...,"vault":<envelope>}
async function buildExport(data, params) {
  const vault = await sealVault(data, params);
  if (vault.ct.length > MAX_RECOVERY_BYTES) throw new Error('Export exceeds the recovery limit');
  return JSON.stringify({ format: 'keyring-export', version: 2, exportedAt: new Date().toISOString(), vault }, null, 2);
}
const importSeedIsValid = typeof module !== 'undefined' && module.exports ? require('./keyring-totp.js').isBase32 : (...args) => isBase32(...args);

// Accepts v2 encrypted exports and v1 plaintext exports ({version:1, accounts, backups}).
function sanitizeImport(data, enforceLimits = true) {
  const clean = sanitizeVault(data, enforceLimits);
  if (clean.accounts.length !== data.accounts.length || clean.backups.length !== (data.backups?.length ?? 0)) {
    throw new Error('Invalid export record');
  }
  for (const [index, backup] of (data.backups ?? []).entries()) {
    if (backup.codes.some((code) => typeof code !== 'string' && !Number.isSafeInteger(code))) {
      throw new Error('Invalid recovery code');
    }
    if (backup.used !== undefined && (!Array.isArray(backup.used) || backup.used.length !== clean.backups[index].used.length)) {
      throw new Error('Invalid used recovery-code indexes');
    }
  }
  for (const [index, account] of data.accounts.entries()) {
    if (!importSeedIsValid(account.seed)) throw new Error('Not a valid base32 secret.');
    for (const field of ['algorithm', 'digits', 'period']) {
      if (account[field] !== undefined && account[field] !== clean.accounts[index][field]) {
        throw new Error('Unsupported TOTP parameters');
      }
    }
  }
  return clean;
}

function normalizeImport(file) {
  let entries, accounts;
  const malformed = () => new Error('Invalid authenticator backup record');
  if (file.version === 1 && file.header && Object.hasOwn(file, 'db')) {
    if (file.header.slots != null || !Array.isArray(file.db?.entries)) {
      throw new Error('Use an unencrypted Aegis JSON export.');
    }
    entries = file.db.entries;
    accounts = entries.flatMap((entry) => {
      if (typeof entry?.type !== 'string' || !entry.type.trim()) throw malformed();
      if (entry.type !== 'totp') return [];
      return [{
        id: entry.uuid, issuer: entry.issuer || entry.name, account: entry.name,
        seed: entry.info?.secret, algorithm: entry.info?.algo, digits: entry.info?.digits,
        period: entry.info?.period, fav: entry.favorite,
      }];
    });
  } else if (file.schemaVersion !== undefined) {
    if (file.servicesEncrypted != null) throw new Error('Invalid import: encrypted 2FAS backups are not supported.');
    if (!Array.isArray(file.services)) throw new Error('Invalid 2FAS backup');
    entries = file.services;
    accounts = entries.flatMap((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw malformed();
      const otp = entry.otp ?? {};
      if (typeof otp !== 'object' || Array.isArray(otp)) throw malformed();
      const type = otp.tokenType === undefined ? 'TOTP' : otp.tokenType;
      if (typeof type !== 'string' || !type.trim()) throw malformed();
      if (type.toUpperCase() !== 'TOTP') return [];
      return [{
        issuer: otp.issuer || entry.name, account: otp.account || otp.label || entry.name,
        seed: entry.secret, algorithm: otp.algorithm, digits: otp.digits, period: otp.period,
      }];
    });
  } else {
    return file;
  }
  const supported = accounts.filter(({ seed, algorithm, digits, period }) => {
    if (!importSeedIsValid(seed) ||
        (algorithm !== undefined && (typeof algorithm !== 'string' || !algorithm.trim())) ||
        (digits !== undefined && !Number.isInteger(digits)) ||
        (period !== undefined && !Number.isInteger(period))) throw malformed();
    return (algorithm === undefined || ['SHA1', 'SHA256', 'SHA512'].includes(algorithm)) &&
      (digits === undefined || [6, 8].includes(digits)) &&
      (period === undefined || (period >= 1 && period <= 3600));
  });
  if (!supported.length) throw new Error('No supported TOTP entries in this backup.');
  return { unsupported: entries.length - supported.length, accounts: supported };
}

async function readExport(text, baseKey, fallbackPassword) {
  if (typeof text !== 'string' || text.length > MAX_RECOVERY_BYTES + 2048) throw new Error('Import is too large');
  let file;
  try { file = JSON.parse(text); }
  catch {
    if (text.length > MAX_IMPORT_BYTES) throw new Error('Import is too large');
    throw new Error('Invalid export JSON');
  }
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error('Invalid export');
  const localRecovery = file.version === 1 && file.format === 'keyring-local-recovery' && typeof file.vault === 'string';
  if (localRecovery || (file.version === 2 && file.format === 'keyring-export' && file.vault && typeof file.vault === 'object')) {
    let opened;
    try { opened = await openVault(file.vault, baseKey, localRecovery ? file.salt : undefined, MAX_RECOVERY_BYTES); }
    catch (error) {
      if (error.name !== 'OperationError' || fallbackPassword === undefined) throw error;
      opened = await openVault(file.vault, await passwordKey(fallbackPassword), localRecovery ? file.salt : undefined, MAX_RECOVERY_BYTES);
    }
    const { data } = opened;
    // Older vaults allowed non-Base32 seeds. Keep strict validation for every
    // other field and require explicit selection when any account is skipped.
    if (!Array.isArray(data?.accounts)) throw new Error('Invalid vault data');
    const accounts = data.accounts.filter((entry) => !entry || typeof entry.seed !== 'string' ||
      importSeedIsValid(entry.seed));
    const skipped = data.accounts.length - accounts.length;
    const clean = sanitizeImport({ ...data, accounts }, false);
    if (skipped) return { ...clean, encrypted: true, selective: true, skipped };
    try { return { ...sanitizeVault(clean), encrypted: true }; }
    catch (error) {
      if (!isVaultLimit(error)) throw error;
      return { ...clean, encrypted: true, selective: true };
    }
  }
  if (text.length > MAX_IMPORT_BYTES) throw new Error('Import is too large');
  if (![undefined, 1].includes(file.version) || file.format !== undefined || file.vault !== undefined) {
    throw new Error('Unsupported export format');
  }
  const { unsupported, ...plain } = normalizeImport(file);
  return { ...sanitizeImport(plain), encrypted: false, ...(unsupported ? { unsupported } : {}) };
}

function isVaultLimit(error) {
  return /^(Too many vault entries|Vault entry exceeds limits|Vault exceeds the storage limit)/.test(error.message);
}

const KeyringCrypto = {
  MAX_IMPORT_BYTES, MAX_RECOVERY_BYTES, isVaultLimit, sanitizeImport, writeVault, KDF_ITER, LEGACY_ITER, b64enc, b64dec, passwordKey, deriveKey, newVaultKey,
  sealVault, openVault, sanitizeVault, buildExport, readExport, normalizeImport,
};
if (typeof module !== 'undefined' && module.exports) module.exports = KeyringCrypto;
else Object.assign(window, KeyringCrypto);
