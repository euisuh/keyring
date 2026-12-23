# Architecture

## Overview

nginx serves the React frontend at `/keyring/` and proxies
`/keyring/api/` to Flask. The browser stores and opens the vault locally.

## Unlock flow

The app derives the vault key and opens the local vault in the browser. A
failed decryption offers recovery with the previous password. Successful
recovery re-seals the vault under the new key.

Manual lock, idle lock, and navigation clear decrypted state and key
references. Auto-lock seals unsaved changes into encrypted draft storage when
space is available. Browser history restoration reloads the unlock screen.

The service worker caches the static app shell by build version. The legacy
`/credential` URL redirects to `/keyring/`. The optional Flask API uses a
separate scrypt verifier.

## Vault crypto

| Step | Detail |
|------|--------|
| Key derivation | PBKDF2-HMAC-SHA-256, 600 000 iterations, 16-byte random salt stored in the envelope |
| Encryption | AES-GCM-256, 12-byte random IV per save, AAD `keyring/v2/PBKDF2-SHA256/<iter>/<salt>` |
| Storage | JSON `{"v":2,"kdf","iter","salt","iv","ct"}` in `localStorage['kr_vault']` |
| On decryption failure | Enter the old vault password, or reselect the downloaded recovery file for ciphertext verification before reset |

New users get an empty vault on first login. Existing users get their decrypted vault. Older formats are migrated on login: pre-v2 encrypted vaults (`btoa(iv + ct)`, 210 000 iterations, salt in `kr_salt`) are re-encrypted as v2 with a new salt, and legacy plaintext `kr_accounts` are encrypted and removed. Crypto code is in `keyring-crypto.jsx`; details in `SECURITY.md`.

## Saving and import

Current-format vaults open without a write. A save or legacy migration takes a
same-origin Web Lock and compares the stored envelope with the tab's previous
snapshot. Stale writes are refused. A failed save retains its draft for retry
or export. The success message follows the storage write.

Imports support Keyring exports, plaintext Aegis and 2FAS backups, and Google Authenticator transfer URIs. The browser
validates file size, record counts, Base32 secrets, TOTP parameters, used-code
indexes, and IDs before offering to replace the vault. An encrypted export can
use its original password. Oversized stored vaults and encrypted vaults with
recoverable legacy record errors open read-only for encrypted export. Unlock
preserves the stored ciphertext when invalid seeds are skipped or invalid
used-code indexes are ignored. Imports of oversized encrypted files offer
selection of a subset that fits the normal write limits.

## TOTP engine

`keyring-totp.js` parses standard TOTP provisioning URIs and computes RFC 6238
codes with Web Crypto. The counter is `floor(unixTime / period)`. Defaults are
SHA-1, six digits, and 30 seconds. Real accounts disable copying until a code
for the current counter is ready. Demo mode can show deterministic sample codes.

## Data model

```typescript
// TOTP account stored in vault
interface Account {
  id: string;       // unique within the vault
  issuer: string;   // "GitHub"
  account: string;  // "you@email.com"
  seed: string;     // base32 secret or demo seed string
  tone: string;     // color preset: 'slate' | 'blue' | 'violet' | 'amber' | 'rose' | 'teal' | 'green' | 'red'
  fav: boolean;     // pinned to top of list
  algorithm?: 'SHA1' | 'SHA256' | 'SHA512';
  digits?: 6 | 8;
  period?: number;  // TOTP window in seconds (default 30)
}

// Backup recovery code set
interface Backup {
  id: string;
  issuer: string;
  tone: string;
  codes: string[];  // raw recovery code strings
  used: number[];   // indices of codes already used
}

// Vault stored AES-GCM encrypted in localStorage['kr_vault']
interface Vault {
  accounts: Account[];
  backups: Backup[];
}
```

## File responsibilities

| File | Responsibility |
|------|----------------|
| `keyring-crypto.jsx` | Vault envelope (PBKDF2 + AES-GCM), legacy decrypt, import/export, vault shape validation |
| `keyring-totp.js` | Base32, provisioning, and RFC 6238 |
| `keyring-lib.jsx` | shared icons, `Tile`, `Countdown`, `Toast`, `useClock`, demo seed data |
| `keyring-session.js` | Vault loading, migration, rotation, optimistic writes, and recovery-code updates |
| `keyring-app.jsx` | React session state, locking, account and recovery-code actions, export/import |
| `keyring-screens.jsx` | `AccountRow` (live code display + tap-to-copy), `BackupCard`, `AddModal`, `AddBackupModal` |
| `credential-app.jsx` | Redirects legacy credential URLs |
| `tweaks-panel.jsx` | Floating tweaks panel — `useTweaks` hook, `TweakRadio`, `TweakColor`, drag to reposition |
| `auth/app.py` | Optional Flask service (Compose profile `legacy-auth`): credential verification at `POST /keyring/api/auth`, health check at `GET /keyring/api/health` |
| `nginx.conf` | Route `/credential` + `/keyring/`, proxy `/keyring/api/` to auth container, cache static assets |

### Backup verification

**Verify backup** uses the encrypted import reader and password fallback to
compare decrypted account and recovery records with the current session.
Comparison includes record order and used recovery-code indexes. A backup
with skipped accounts reports a difference. A match records a timestamp and
the fingerprint of the saved ciphertext in `kr_last_verified_backup`. Verification
leaves the saved vault unchanged. Downloads leave the marker untouched.
