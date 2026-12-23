// Normalize plaintext Aegis and 2FAS backups without vault or browser dependencies.
const backupSeedIsValid = typeof module !== 'undefined' && module.exports
  ? require('./keyring-totp.js').isBase32 : (...args) => isBase32(...args);

function parseAuthenticatorBackup(file) {
  let entries, accounts;
  const malformed = () => new Error('Invalid authenticator backup record');
  if (file?.version === 1 && file.header && Object.hasOwn(file, 'db')) {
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
  } else if (file?.schemaVersion !== undefined) {
    if (file.servicesEncrypted != null) throw new Error('Invalid import: encrypted 2FAS backups are not supported.');
    if (file.schemaVersion !== 4) throw new Error('Unsupported 2FAS backup schema version.');
    if (!Array.isArray(file.services)) throw new Error('Invalid 2FAS backup');
    entries = file.services;
    accounts = entries.flatMap((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw malformed();
      const otp = entry.otp;
      if (!otp || typeof otp !== 'object' || Array.isArray(otp)) throw malformed();
      const type = otp.tokenType === undefined ? 'TOTP' : otp.tokenType;
      if (typeof type !== 'string' || !type.trim()) throw malformed();
      if (type.toUpperCase() !== 'TOTP') return [];
      return [{
        issuer: otp.issuer || entry.name, account: otp.account || otp.label || entry.name,
        seed: entry.secret, algorithm: otp.algorithm, digits: otp.digits, period: otp.period,
      }];
    });
  } else {
    throw new Error('Unsupported authenticator backup format.');
  }
  const supported = accounts.filter(({ seed, algorithm, digits, period }) => {
    if (!backupSeedIsValid(seed) ||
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

if (typeof module !== 'undefined' && module.exports) module.exports = { parseAuthenticatorBackup };
