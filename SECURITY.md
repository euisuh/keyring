# Security

Keyring is a small self-hosted project. It has not been independently audited.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository
(Security tab → "Report a vulnerability"). Please do not open a public issue
for an unfixed vulnerability. Include the affected file or endpoint, steps to
reproduce, and the impact you expect.

## What is stored where

| Data | Location | Form |
|------|----------|------|
| TOTP secrets, backup codes | `localStorage['kr_vault']` | AES-GCM-256 envelope (below) |
| Vault password during unlock | Browser form and JS memory | Used locally for key derivation |
| Derived vault key and PBKDF2 base key | JS memory (`useRef`) | Non-extractable `CryptoKey`s; dropped on sign-out or page navigation |
| Optional legacy API credential | Server env `KEYRING_CREDENTIAL_HASH` | Identifier and salted scrypt verifier |
| Failed saves at auto-lock | `localStorage['kr_vault_draft']` | AES-GCM-256 envelope per draft |
| Export file | Wherever you save it | AES-GCM-256 envelope under the vault password |
| Theme and layout settings | `localStorage['ej_theme']`, `['kr_tweaks']` | Plaintext, not sensitive |

## Vault format (v2)

```json
{"v":2,"kdf":"PBKDF2-SHA256","iter":600000,"salt":"<16 bytes b64>","iv":"<12 bytes b64>","ct":"<b64>"}
```

- Key: PBKDF2-HMAC-SHA-256(password, salt, `iter`) → AES-GCM-256. 600 000
  iterations follows the OWASP Password Storage Cheat Sheet for PBKDF2-HMAC-SHA256.
- Salt: 16 random bytes per vault, generated with `crypto.getRandomValues`.
- IV: 12 random bytes from `crypto.getRandomValues`, new on every save.
- Associated data: `keyring/v2/PBKDF2-SHA256/<iter>/<salt>`, so a changed
  header fails authentication.
- Envelopes with `iter` outside 100 000–10 000 000, or with the wrong salt or IV
  length, are rejected before key derivation.
- Exports use the same envelope inside
  `{"format":"keyring-export","version":2,"exportedAt":…,"vault":{…}}`.

Code: `public/keyring-crypto.jsx`. Tests: `test/vault-crypto.test.js`.

**Legacy vaults.** Vaults written before v2 are `base64(iv || ciphertext)`, with
no associated data, 210 000 iterations, and the salt in `localStorage['kr_salt']`.
The app still reads them. On the next successful login it re-encrypts the
vault as v2 with a new salt. The legacy salt remains available for older vault copies. Plaintext v1 export files
(`{"version":1,"accounts":[…]}`) can still be imported. The app warns that the
file is unencrypted.

## Threat model

**What it protects against**

- Someone who copies the browser profile or `localStorage` while the vault is
  locked. They have to brute-force the password offline at 600 000 PBKDF2
  iterations per guess. How long that takes depends on the strength of the password.
- An export file that leaks. It is encrypted the same way as the stored vault.
- Changes to the stored vault or an export file. AES-GCM authentication rejects them.
- Online password guessing against `/keyring/api/auth`. nginx limits it to
  10 requests per minute with a burst of 5.

**What it does not protect against**

- **Script running in the page while the vault is unlocked.** Examples: a
  malicious browser extension, a compromised build dependency, or another app
  served from the same origin. Such a script can read decrypted state and use
  the in-memory keys. The CSP in `nginx.conf` sets `script-src 'self'`: no
  inline scripts, no `eval`, no third-party script hosts. The JSX is
  precompiled and React is vendored at image build time, so no script comes
  from a CDN. Fetch and image requests are limited to the app's own origin.
  Styles allow `'unsafe-inline'` for inline layout rules.
- **The server operator.** Vault passwords stay in the browser during normal use.
  An operator who can change the served scripts can capture future passwords
  or decrypted data. Use a separate credential for the optional legacy API.
- **Sharing an origin with other apps.** `localStorage` and `sessionStorage`
  are scoped per origin. Serve Keyring from its own origin, not next to other apps.
- **Clipboard.** Keyring attempts to clear copied TOTP and backup codes after
  30 seconds. If the tab is hidden or unfocused, it waits for focus to return.
  Clearing is best effort, depends on browser clipboard permissions, and only
  runs if the clipboard still holds the copied value.
- **Brute force per client behind a reverse proxy.** nginx sees the proxy's
  address unless you set `real_ip` for your proxy. In that case the rate limit
  is one bucket shared by all clients.
- **Losing data.** The vault exists only in the browser. Clearing site data
  deletes it unless you exported a copy.

## Operational notes

The browser may evict local data. Safari's tracking prevention can clear
script-writable storage, including localStorage, after seven days of Safari
use without interaction with the site. Installed Home Screen web apps are
exempt from that Safari rule. Keep encrypted exports outside the browser even
when persistent storage has been granted.
[WebKit tracking prevention](https://webkit.org/tracking-prevention/#7-day-cap-on-all-script-writeable-storage)

CLI URI export emits plaintext TOTP seeds to stdout. Treat that output as
credentials.

- Use HTTPS. Web Crypto works only in secure contexts.
- To rotate the vault password, the browser re-encrypts the vault using
  the old and new passwords. Encrypted backups
  still use the password that created them.
- Auto-lock limits exposure on an unattended unlocked browser. It clears
  the decrypted view and key references after the configured idle or hidden
  timeout. It seals unsaved changes into an encrypted recovery draft when
  storage has room. If the recovery draft cannot be saved, the vault still
  locks and shows an error. Locking also attempts any pending clipboard clear
  when the tab is focused and the browser permits it.

- Rolling back to a version older than v2 after a vault has been migrated
  makes the vault unreadable to that older version. The data is still intact,
  and redeploying v2 makes it readable again.
