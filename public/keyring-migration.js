// Google Authenticator MigrationPayload v1. Shared by the browser and Node.
function migrationFields(bytes, schema) {
  const fields = new Map();
  let offset = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 64n && offset < bytes.length; shift += 7n) {
      const byte = bytes[offset++];
      value |= BigInt(byte & 127) << shift;
      if (byte < 128 && value <= 0xffffffffffffffffn) return value;
    }
    throw new Error('Invalid migration QR data.');
  };
  while (offset < bytes.length) {
    const tag = varint();
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (!field || tag > 0xffffffffn || (schema[field] !== undefined && schema[field] !== wire)) {
      throw new Error('Invalid migration QR data.');
    }
    let value;
    if (wire === 0) value = varint();
    else {
      const size = wire === 2 ? Number(varint()) : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (size < 0 || size > bytes.length - offset) throw new Error('Invalid migration QR data.');
      value = bytes.subarray(offset, offset + size);
      offset += size;
    }
    if (schema[field] !== undefined) {
      if (!fields.has(field)) fields.set(field, []);
      fields.get(field).push(value);
    }
  }
  return fields;
}

function parseGoogleMigration(text) {
  if (text.length > 16384) throw new Error('Migration URI is too long.');
  const uri = new URL(text.trim());
  const data = new URLSearchParams(uri.search.replace(/\+/g, '%2B')).getAll('data');
  if (uri.protocol !== 'otpauth-migration:' || uri.host !== 'offline' || uri.username ||
      uri.password || uri.pathname || uri.hash || data.length !== 1 || !data[0]) {
    throw new Error('Use a Google Authenticator migration QR code or URI.');
  }
  let bytes;
  try { bytes = Uint8Array.from(atob(data[0].replace(/ /g, '+')), (char) => char.charCodeAt(0)); }
  catch { throw new Error('Invalid migration QR data.'); }
  const fields = migrationFields(bytes, { 1: 2, 2: 0, 3: 0, 4: 0, 5: 0 });
  const batchSize = Number(fields.get(3)?.at(-1) ?? 1n);
  const batchIndex = Number(fields.get(4)?.at(-1) ?? 0n);
  if (fields.get(2)?.at(-1) !== 1n || batchSize < 1 || batchSize > 500 || batchIndex >= batchSize) {
    throw new Error('Unsupported migration QR version or batch.');
  }
  const entries = fields.get(1) ?? [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const accounts = entries.flatMap((entry) => {
    const record = migrationFields(entry, { 1: 2, 2: 2, 3: 2, 4: 0, 5: 0, 6: 0, 7: 0 });
    const algorithm = ['SHA1', 'SHA1', 'SHA256', 'SHA512'][Number(record.get(4)?.at(-1) ?? 0n)];
    const digits = [6, 6, 8][Number(record.get(5)?.at(-1) ?? 0n)];
    if (record.get(6)?.at(-1) !== 2n || !algorithm || !digits) return [];
    const secret = record.get(1)?.at(-1);
    const name = decoder.decode(record.get(2)?.at(-1)).trim();
    const declaredIssuer = decoder.decode(record.get(3)?.at(-1)).trim();
    const separator = name.indexOf(':');
    const prefix = separator < 0 ? '' : name.slice(0, separator).trim();
    const account = prefix && (!declaredIssuer || declaredIssuer === prefix) ? name.slice(separator + 1).trim() : name;
    const issuer = declaredIssuer || prefix || name;
    if (!secret || secret.length < 5 || secret.length > 640 || !issuer || !account ||
        issuer.length > 256 || account.length > 256) throw new Error('Invalid TOTP migration record.');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let seed = '', buffer = 0, bits = 0;
    for (const byte of secret) {
      buffer = (buffer << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        seed += alphabet[(buffer >> bits) & 31];
      }
    }
    if (bits) seed += alphabet[(buffer << (5 - bits)) & 31];
    return [{ issuer, account, seed, algorithm, digits, period: 30 }];
  });
  if (!accounts.length) throw new Error('No supported TOTP entries in this QR code.');
  return { accounts, unsupported: entries.length - accounts.length, batchSize, batchIndex };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { parseGoogleMigration };
