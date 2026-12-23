# Keyring

[![Tests](https://github.com/euisuh/keyring/actions/workflows/test.yml/badge.svg)](https://github.com/euisuh/keyring/actions/workflows/test.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Keyring is a self-hosted TOTP vault you install from your browser. Unlock with
one local vault password and carry encrypted JSON backups between browsers.
Vault data stays in the browser. The app works offline after its first online
visit caches the app files.

![Keyring vault](docs/screenshots/vault.png)

Try the sample vault locally at `/keyring/?demo=1` after starting Keyring.

## Features

- **RFC 6238 TOTP** — SHA-1, SHA-256 and SHA-512, six or eight digits, and a per-account period
- **OTP provisioning** — enter a Base32 secret, paste an `otpauth://totp/` URI, or upload a QR image. Camera scanning is available on browsers with `BarcodeDetector`. QR decoding runs locally.
- **AES-GCM-256 vault** — PBKDF2-HMAC-SHA-256 (600 000 iterations, 16-byte random salt) → AES-GCM-256 with a fresh 12-byte random IV per save and the header bound as associated data. Stored as a versioned JSON envelope in `localStorage`; see [SECURITY.md](SECURITY.md)
- **Backup codes** — per-service recovery code sets with tap-to-copy and used-state tracking
- **Import and export** — encrypted JSON backup and restore; older plaintext exports still import. Writable vault limits are 4 MiB, 500 accounts, 100 recovery-code sets, and 100 codes per set. Encrypted recovery supports selective import.
- **Save recovery** — stale tabs cannot overwrite newer data. Failed saves can be retried or exported while unlocked. Auto-lock stores an encrypted draft when browser storage permits.
- **Demo mode** — `?demo=1` shows a sample vault with editing and imports disabled
- **Drag reorder** — HTML5 drag-and-drop to reorder accounts
- **Tweaks panel** — live accent color, density, layout, and theme switching
- **Installable web app** — responsive layout, home-screen icon, and offline vault access

## Before you deploy

- Vaults are browser-local. Clearing site data removes the vault unless it was
  exported first; another browser or device starts with an empty vault.
- Keyring requests persistent storage after the first save and reminds you to
  export after vault changes or seven days. Browsers may evict storage. Safari
  can clear local storage after seven days of Safari use without interacting with
  the site. Installed Home Screen web apps are exempt from that Safari rule.
  [WebKit tracking prevention](https://webkit.org/tracking-prevention/#7-day-cap-on-all-script-writeable-storage)
- Scripts are served from the app's origin. The interface uses system fonts.
- Use HTTPS outside localhost and a current browser with Web Crypto and Web Locks.

## Stack

| Layer | Technology |
|-------|------------|
| Frontend | HTML + React 18 UMD (vendored); JSX precompiled with esbuild at build time |
| Styles | CSS custom properties (dark/light themes, accent theming) |
| Crypto | `window.crypto.subtle` — PBKDF2, AES-GCM, and HMAC |
| Legacy credential API | Optional Flask 3 + Gunicorn endpoint |
| Server | nginx:alpine |
| Container | Docker + Docker Compose |

## How it works

Open `/keyring/` and enter the vault password. To create a vault, choose a
password of at least 10 characters and enter it twice. The username is a display label. On later unlocks, the browser derives
the key and decrypts the local vault. Refreshing, signing out, or returning
through browser history requires another unlock.

## Vault recovery and migration

- To change the local password, enter the new password and then provide the
  **Old vault password** and **Confirm new password** when prompted. Older
  exports still require their original password. For an oversized vault, unlock
  with the original password and recover a smaller vault before changing it.
- To reset a vault, download its recovery file, then select that file and
  submit again with the new password and its confirmation. Keyring verifies the exact ciphertext
  and legacy salt before replacing the vault. Keep the file and original password.
- Encrypted vaults up to an 8 MiB recovery envelope can open read-only if
  they exceed write limits or contain invalid legacy seeds or recovery-code
  indexes. Keyring reports skipped accounts and ignored indexes. Download
  an encrypted backup of the recovered entries or keep a copy of the original
  ciphertext with **Download original vault**. To make an oversized vault
  writable, open its export through **Import vault** and select a subset.
- Legacy plaintext opens read-only if it exceeds write limits or browser
  storage has insufficient room for the encrypted replacement. Export an
  encrypted backup while the vault is open. The original data remains
  plaintext until a replacement saves successfully.
- If the stored vault is unreadable, download its recovery file from the
  unlock screen to preserve the original encrypted data.
- To rehearse recovery, choose **Verify backup** in the vault menu and select
  an encrypted Keyring backup. Enter its password if prompted. Keyring checks
  whether the backup opens and whether its ordered account and recovery records,
  including used-code state, match the open vault. A verified match clears the
  reminder for that saved vault for seven days or until the next saved edit.
  Verification leaves the vault contents intact. A download alone keeps the reminder visible.
- Keyring auto-locks after five idle or hidden minutes by default. After
  unlocking again, use **Restore draft**, **Export draft**, or **Discard draft**
  for failed writes retained at timeout. Restoring replaces the current vault
  after confirmation. If its password has changed, export the draft and
  import it with the password used to seal it.
- Keyring attempts to clear copied TOTP and backup codes after 30 seconds,
  or when focus returns if the tab was hidden or unfocused. Clearing depends
  on browser clipboard permissions and only occurs if the copied value is
  still on the clipboard. Locking also attempts any pending clear.

- To migrate from Aegis or 2FAS, choose an unencrypted JSON export and open it
  through **Import vault**. Keyring validates the file before asking to replace
  the current vault. The confirmation prompt counts skipped entries, including
  HOTP, Steam, and TOTP entries with unsupported settings. A malformed TOTP
  record or a backup with no supported TOTP entries stops the import. Export
  your current vault first and delete the plaintext file after importing.
  [Aegis vault format](https://github.com/beemdevelopment/Aegis/blob/master/docs/vault.md)

- To migrate from Google Authenticator, open **Add account** and scan a transfer
  QR, upload its image, or paste an `otpauth-migration://` URI. Confirm each QR
  in the export. Keyring appends supported TOTP accounts and skips duplicates.
  Keep transfer QR codes private because they contain plaintext seeds.

### Command-line access

Use Node.js 22 or newer with an encrypted Keyring export. The CLI prompts for
the password without echoing it and can also read it from standard input.

```sh
node bin/keyring.mjs ls --vault export.json
node bin/keyring.mjs code --vault export.json GitHub
node bin/keyring.mjs export-uris --vault export.json
```

Use an account ID from `ls` if the name is ambiguous. URI output contains
plaintext TOTP secrets. Import it locally and keep it out of logs and shared files.

## Deploy

### Prerequisites

- Docker + Docker Compose

### Steps

```bash
git clone https://github.com/euisuh/keyring.git
cd keyring
docker compose up -d --build keyring-nginx
```

Open `http://localhost:8088/keyring/`. Standalone Compose binds port 8088 to loopback. For a remote deployment, serve Keyring through an HTTPS
reverse proxy.

For nginx-proxy-manager, run:

```bash
docker compose -f docker-compose.yml -f docker-compose.npm.yml up -d --build keyring-nginx
```

Point the proxy at `keyring-nginx:80` on `nginx-proxy-manager_default`.
The override removes the published host port. Open `/keyring/` through the HTTPS hostname after deployment.

### Release images

Build images locally with `docker compose up -d --build`. The release
workflow builds the web image, smoke-tests its exact digest, and publishes it when a release tag is pushed.

### Live demo

The Pages build opens a sample-only vault with a persistent demo banner. Preview it with
`npm run build -- --pages`, then run `python3 -m http.server 8080 -d dist`
and visit `http://localhost:8080/keyring/`. Once the Pages workflow is on
`main`, select **GitHub Actions** as the Pages source and run **Live demo**.

### Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `KEYRING_CREDENTIAL_HASH` | Optional legacy API verifier as `identifier:salt_hex:digest_hex` | Unset |
| `KEYRING_VERSION` | Image tag for the web container | `latest` |

### Optional legacy API

The browser unlock flow uses a separate local password. If an integration
still uses the credential endpoint, give it a dedicated password. Generate
its scrypt verifier and configure `KEYRING_CREDENTIAL_HASH`. Build and start
the optional API from source with the `legacy-auth` profile. Use the variable names in `.env.example`.

```sh
python3 scripts/credential-hash.py
docker compose --profile legacy-auth up -d --build
```

With both services running, `GET /keyring/api/health` reports API health.

### Build step

The browser never compiles JSX. `npm run build` (`scripts/build.mjs`) does this:

1. Copies `public/` to `dist/`, skipping `*.jsx`.
2. Compiles each `public/*.jsx` with esbuild (`jsx: transform`, target
   `es2020`, `"use strict"` banner) to `dist/<name>.js`. Files are not bundled;
   they stay separate classic scripts that share globals, loaded in order by
   the HTML.
3. Copies React 18.3.1 UMD and jsQR from `node_modules` to `dist/vendor/`.
4. Versions the service worker cache with a hash of the app files. The Pages build also embeds the CSP.

Versions are pinned in `package.json` and `package-lock.json`. The `Dockerfile`
runs this in a `node:22-alpine` build stage (`npm ci && npm run build`) and
copies only `dist/` into the nginx image, so `docker compose up -d --build`
needs no local Node install.

### Local dev (no Docker)

Build, then serve `dist/` from a static server for the frontend:

```bash
npm ci
npm run build
python3 -m http.server 8080 -d dist
```

Rebuild after editing any file in `public/`. A plain static server does not
send the CSP; nginx does.

Open `http://localhost:8080/keyring/` to use the local vault.

## Tests

The auth smoke tests cover the health endpoint, valid and rejected login,
non-ASCII input, and a missing server credential:

```bash
python3 -m venv .venv
.venv/bin/pip install --require-hashes -r auth/requirements.txt
cd auth && ../.venv/bin/python -m unittest -v
```

The Node tests (Node 22, dependencies installed via npm) cover vault crypto (v2 round-trip,
legacy vault decryption, wrong password, IV uniqueness, tampering, KDF bounds,
export/import) and the CSP: `test/csp.test.js` asserts the exact header value in
`nginx.conf` and that the HTML pages load only same-origin `.js` files with no
inline scripts:

```bash
npm ci
npm test
```

The interoperability tests cover all Appendix B vectors across three
algorithms, leading zeros, Base32 encoding, provisioning URIs, and a 60-second
period. GitHub Actions also builds both images, runs `nginx -t`, and checks the
Compose health, redirect, and auth responses (200, 401, 429). [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html) · [Key URI Format](https://github.com/google/google-authenticator/wiki/Key-Uri-Format)

The [authenticator compatibility report](docs/interoperability.md) lists
reproducible migration checks and links to synthetic fixtures. Run the offline
corpus with `npm run test:interop` after installing dependencies.
Build a standalone, dependency-free npm tarball with `npm run pack:interop`.
It includes the shared parsers, synthetic fixtures, and conformance tests.

The Playwright smoke test exercises unlock, one-click URI provisioning, reload,
RFC-vector display and clipboard copy, import replacement, and auto-lock.
Browser regressions also cover offline reload, stale drafts, old passwords,
verified reset, encrypted import retry, and editing custom OTP settings.

```bash
npm ci
npm run build
python3 -m pip install playwright==1.60.0
python3 -m playwright install chromium
python3 test/browser.py
```

## Structure

```
.github/
  workflows/
    test.yml             # Tests, build, nginx and Compose smoke checks
    release.yml          # Tagged container releases
scripts/
  build.mjs             # Precompile JSX + vendor browser libraries into dist/
public/
  keyring/
    index.html          # Vault app shell — loads compiled keyring-*.js
  credential/
    index.html          # Legacy credential URL
  keyring-crypto.jsx    # Vault envelope: PBKDF2 + AES-GCM, import/export (plain JS, Node-testable)
  keyring-totp.js       # Base32, RFC 6238, and provisioning URIs
  keyring-lib.jsx       # Shared icons, components, clipboard auto-clear
  keyring-app.jsx       # Root vault app — auth routing, account list, vault persistence
  keyring-screens.jsx   # AccountRow, BackupCard, AddModal, AddBackupModal
  credential-app.jsx    # Redirects legacy credential URLs
  tweaks-panel.jsx      # Floating tweaks shell (theme, accent, density, layout)
  theme.js              # Applies the saved theme before first paint
  favicon.ico / favicon.png / manifest.json / robots.txt
auth/
  app.py                # Flask auth endpoint
  test_app.py           # Auth and health smoke tests
  requirements.txt
  Dockerfile
nginx.conf
Dockerfile              # Node build stage, then nginx:alpine serving dist/
docker-compose.yml / docker-compose.npm.yml
package.json / package-lock.json
.env.example
test/
  vault-crypto.test.js  # node --test
  lib.test.js           # Period math and clipboard clearing
  totp.test.js          # RFC vectors and provisioning
  csp.test.js           # CSP header + script-tag checks
docs/
  architecture.md
SECURITY.md
```

## Security model

- OTP secrets are stored AES-GCM encrypted in `localStorage`. The vault key is derived from your password at login and kept only as a non-extractable `CryptoKey` in a JS `useRef` — it is never persisted.
- The vault is a v2 envelope `{"v":2,"kdf":"PBKDF2-SHA256","iter":600000,"salt","iv","ct"}`. Each vault write uses a new random 12-byte IV; the header is authenticated as AES-GCM associated data. Vaults from earlier versions (210 000 iterations, salt in `kr_salt`) are read and re-encrypted as v2 on the next login.
- Exports are encrypted with the same envelope. Plaintext exports from earlier versions can still be imported.
- nginx rate-limits `POST /keyring/api/auth` to 10 requests per minute (burst 5).
- nginx sends this Content-Security-Policy on HTML responses:

  ```
  default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'
  ```

  The Pages build embeds this policy without the HTTP-only frame directive. Scripts load only from the app's own origin: no inline scripts, no `eval`, no CDN. `style-src` keeps `'unsafe-inline'` for the inline `<style>` blocks and React `style` props.
- Vault passwords are used locally. The optional legacy API stores a salted
  scrypt verifier for its separate credential.
- React and ReactDOM are vendored from npm (pinned in `package-lock.json`) instead of loaded from a CDN; Babel is not shipped.
- nginx sends `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin` headers on all responses.
- The legacy credential redirect is marked `noindex, nofollow` in its meta tags. `robots.txt` also disallows `/credential` and `/keyring/`.

This is a small self-hosted project, not an independently audited password
manager. Browser compromise or script injection can expose a vault while it is
unlocked. Threat model and reporting: [SECURITY.md](SECURITY.md).

## License

MIT
