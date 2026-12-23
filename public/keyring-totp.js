// RFC 4648 Base32 and RFC 6238 TOTP. Also loaded directly by Node tests.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const OTP_ALGORITHMS = ['SHA1', 'SHA256', 'SHA512'];

function base32Decode(secret) {
  const normalized = secret.replace(/\s/g, '').toUpperCase();
  const match = /^([A-Z2-7]+)(=*)$/.exec(normalized);
  if (!match || match[1].length < 8 || normalized.length > 1024) throw new Error('Not a valid base32 secret.');
  const [, symbols, padding] = match;
  const remainder = symbols.length % 8;
  const padLength = [0, -1, 6, -1, 4, 3, -1, 1][remainder];
  if (padLength < 0 || (padding && padding.length !== padLength)) throw new Error('Not a valid base32 secret.');
  let bits = 0, value = 0;
  const bytes = [];
  for (const symbol of symbols) {
    value = (value << 5) | B32.indexOf(symbol);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 255);
    }
  }
  if (value & ((1 << bits) - 1)) throw new Error('Not a valid base32 secret.');
  return Uint8Array.from(bytes);
}

function isBase32(secret) {
  try { base32Decode(secret); return true; }
  catch { return false; }
}

async function realTotp(secret, step, { digits = 6, algorithm = 'SHA1' } = {}) {
  if (!OTP_ALGORITHMS.includes(algorithm) || ![6, 8].includes(digits) || !Number.isSafeInteger(step) || step < 0) {
    throw new Error('Unsupported TOTP parameters.');
  }
  const counter = new ArrayBuffer(8);
  new DataView(counter).setBigUint64(0, BigInt(step));
  const hash = algorithm.replace('SHA', 'SHA-');
  const key = await crypto.subtle.importKey('raw', base32Decode(secret), { name: 'HMAC', hash }, false, ['sign']);
  const mac = new DataView(await crypto.subtle.sign('HMAC', key, counter));
  const offset = mac.getUint8(mac.byteLength - 1) & 15;
  return String((mac.getUint32(offset) & 0x7fffffff) % (10 ** digits)).padStart(digits, '0');
}

function parseOtpAuth(text, defaults = {}) {
  if (text.length > 4096) throw new Error('Provisioning URI is too long.');
  const uri = new URL(text.trim());
  if (uri.protocol !== 'otpauth:' || uri.host.toLowerCase() !== 'totp' || uri.username || uri.password || uri.hash) {
    throw new Error('Use a standard otpauth TOTP QR code or URI.');
  }
  const params = uri.searchParams;
  for (const name of ['secret', 'issuer', 'period', 'digits', 'algorithm']) {
    if (params.getAll(name).length > 1) throw new Error('Duplicate provisioning field.');
  }
  const seed = params.get('secret') || '';
  if (!isBase32(seed)) throw new Error('Not a valid base32 secret.');
  const label = decodeURIComponent(uri.pathname.slice(1));
  const declaredIssuer = params.get('issuer')?.trim();
  // A colon-containing issuer uses an account-only label. Encoded colons in that account stay literal.
  const separator = declaredIssuer?.includes(':') && !uri.pathname.includes(':') ? -1 : label.indexOf(':');
  const prefix = separator < 0 ? '' : label.slice(0, separator).trim();
  const account = label.slice(separator + 1).trim();
  const issuer = declaredIssuer || prefix || account;
  const algorithm = (params.get('algorithm') ?? defaults.algorithm ?? 'SHA1').toUpperCase();
  const digits = params.get('digits') ?? String(defaults.digits ?? 6);
  const period = params.get('period') ?? String(defaults.period ?? 30);
  if (!account || issuer.length > 256 || account.length > 256 ||
      !OTP_ALGORITHMS.includes(algorithm) || !['6', '8'].includes(digits) ||
      !/^\d{1,4}$/.test(period) || Number(period) < 1 || Number(period) > 3600) {
    throw new Error('Unsupported TOTP provisioning fields.');
  }
  return { issuer, account, seed: seed.replace(/\s/g, ''), algorithm, digits: Number(digits), period: Number(period) };
}

function buildOtpAuth({ issuer, account, seed, algorithm = 'SHA1', digits = 6, period = 30 }) {
  const accountLabel = encodeURIComponent(account);
  const label = issuer.includes(':') ? accountLabel : `${encodeURIComponent(issuer)}:${accountLabel}`;
  const query = new URLSearchParams({ secret: seed.replace(/\s/g, '').replace(/=+$/, '').toUpperCase(),
    issuer, algorithm, digits, period });
  return `otpauth://totp/${label}?${query}`;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { isBase32, base32Decode, realTotp, parseOtpAuth, buildOtpAuth };
