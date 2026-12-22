# Keyring

Self-hosted TOTP vault with a static browser app and a small Flask credential
gate. Vault data stays in the browser, encrypted with AES-GCM; there is no
database or cloud sync.

![Keyring vault](docs/screenshots/vault.png)

## Features

- **RFC 6238 TOTP** — SHA-1, SHA-256 and SHA-512, six or eight digits, and a per-account period
- **OTP provisioning** — enter a Base32 secret, paste an `otpauth://totp/` URI, or upload a QR image. Camera scanning is available on browsers with `BarcodeDetector`. QR decoding runs locally.
- **AES-GCM-256 vault** — PBKDF2-HMAC-SHA-256 (600 000 iterations, 16-byte random salt) → AES-GCM-256 with a fresh 12-byte random IV per save and the header bound as associated data. Stored as a versioned JSON envelope in `localStorage`; see [SECURITY.md](SECURITY.md)
- **Backup codes** — per-service recovery code sets with tap-to-copy and used-state tracking
- **Import and export** — encrypted JSON backup and restore; older plaintext exports still import. Limits are 4 MiB, 500 accounts, 100 recovery-code sets, and 100 codes per set.
- **Save recovery** — stale tabs cannot overwrite newer data. If saving fails, the draft stays in the tab for retry or encrypted export.
- **Demo mode** — `?demo=1` loads sample accounts without touching the real vault
- **Drag reorder** — HTML5 drag-and-drop to reorder accounts
- **Tweaks panel** — live accent color, density, layout, and theme switching
- **Mobile-ready** — responsive layout plus a standalone-capable web app manifest

## Before you deploy

- Keyring supports one login credential, supplied as
  `KEYRING_CREDENTIAL=identifier:password`.
- Vaults are browser-local. Clearing site data removes the vault unless it was
  exported first; another browser or device starts with an empty vault.
- The frontend loads fonts from Google Fonts. All scripts, including React,
  are served from the app's own origin.
- Use HTTPS outside localhost and a current browser with Web Crypto and Web Locks.

## Stack

| Layer | Technology |
|-------|------------|
| Frontend | HTML + React 18 UMD (vendored); JSX precompiled with esbuild at build time |
| Styles | CSS custom properties (dark/light themes, accent theming) |
| Crypto | `window.crypto.subtle` — PBKDF2, AES-GCM, and HMAC |
| Auth backend | Flask 3 + Gunicorn (single `POST /keyring/api/auth` endpoint) |
| Server | nginx:alpine |
| Container | Docker + Docker Compose |

## How it works

Open `/keyring/` and unlock in place. nginx proxies the credential check to
Flask. The browser then derives the vault key, opens the encrypted local
vault, and generates TOTP codes. Refreshing, signing out, or returning
through browser history requires another unlock.

## Vault recovery and migration

- After changing the server credential, sign in with the new password and then
  enter the **Old vault password** when prompted. Keyring re-encrypts the local
  vault with the new password. Repeat this on each browser with a saved vault.
- To import an older encrypted export, enter its original password when
  prompted. If you cannot unlock a local vault, **Reset local vault** asks for
  confirmation and downloads its encrypted recovery file before replacing it.
  Keep that file and its original password.
- Oversized existing vaults open read-only with encrypted export available.
  A corrupt legacy plaintext record blocks migration and stays in browser storage.
- Keyring auto-locks after five idle or hidden minutes by default. Change the
  timeout in **Tweaks**. A pending write defers auto-lock until it finishes.
  If it fails, retry the save or export the draft before locking.
- To migrate from Aegis, choose an unencrypted JSON export and open it through
  **Import vault**. Keyring validates the entire file before asking to replace
  the current vault. Only TOTP entries are supported. Export your current vault
  first and delete the plaintext Aegis file after importing.
  [Aegis vault format](https://github.com/beemdevelopment/Aegis/blob/master/docs/vault.md)

## Deploy

### Prerequisites

- Docker + Docker Compose

### Steps

```bash
git clone https://github.com/euisuh/keyring.git
cd keyring
cp .env.example .env
# Edit .env: set KEYRING_CREDENTIAL=your@email.com:yourpassword
docker compose up -d --build
```

Open `http://localhost:8088/keyring/`. Standalone Compose binds port 8088 to loopback. For a remote deployment, serve Keyring through an HTTPS
reverse proxy.

For nginx-proxy-manager, run:

```bash
docker compose -f docker-compose.yml -f docker-compose.npm.yml up -d --build
```

Point the proxy at `keyring-nginx:80` on `nginx-proxy-manager_default`.
The override removes the published host port. Check `/keyring/api/health`
through the HTTPS hostname after deployment.

### Release images

Build both images locally with `docker compose up -d --build`. When a tag has
a published [GitHub release](https://github.com/euisuh/keyring/releases), use
that tag as `KEYRING_VERSION` to pull and run the matching GHCR image pair.
The release workflow runs CI on the tagged revision, builds both architectures,
and verifies the staged images before promoting their tags.

### Live demo

[![Live demo](https://img.shields.io/badge/Live%20demo-Keyring-0369a1)](https://euisuh.github.io/keyring/keyring/?demo=1)

The demo uses sample accounts and resets on reload. The hosted link becomes
available after the Pages workflow deploys. Select **GitHub Actions** as the
Pages source in repository settings and run **Live demo** from `main`.
Preview the same build locally with `npm run build -- --pages` and a static
server.

### Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `KEYRING_CREDENTIAL` | Login credential in `identifier:password` format | Required |
| `KEYRING_VERSION` | Image tag for both containers | `latest` |

### Health check

```bash
curl http://localhost:8088/keyring/api/health
# {"status": "ok"}
```

### Build step

The browser never compiles JSX. `npm run build` (`scripts/build.mjs`) does this:

1. Copies `public/` to `dist/`, skipping `*.jsx`.
2. Compiles each `public/*.jsx` with esbuild (`jsx: transform`, target
   `es2020`, `"use strict"` banner) to `dist/<name>.js`. Files are not bundled;
   they stay separate classic scripts that share globals, loaded in order by
   the HTML.
3. Copies React 18.3.1 UMD and jsQR from `node_modules` to `dist/vendor/`.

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

For auth, run the Flask service separately:

```bash
cd auth
pip install --require-hashes -r requirements.txt
KEYRING_CREDENTIAL=you@email.com:pw python app.py
```

The standalone static server does not proxy auth. Open `http://localhost:8080/keyring/?demo=1` or use Compose to exercise login.

## Tests

The auth smoke tests cover the health endpoint, valid and rejected login,
non-ASCII input, and a missing server credential:

```bash
python3 -m venv .venv
.venv/bin/pip install --require-hashes -r auth/requirements.txt
cd auth && ../.venv/bin/python -m unittest -v
```

The Node tests (Node 20+, no dependencies) cover vault crypto (v2 round-trip,
legacy vault decryption, wrong password, IV uniqueness, tampering, KDF bounds,
export/import) and the CSP: `test/csp.test.js` asserts the exact header value in
`nginx.conf` and that the HTML pages load only same-origin `.js` files with no
inline scripts:

```bash
node --test test/*.test.js
```

The interoperability tests cover all Appendix B vectors across three
algorithms, leading zeros, Base32 encoding, provisioning URIs, and a 60-second
period. GitHub Actions also builds both images, runs `nginx -t`, and checks the
Compose health, redirect, and auth responses (200, 401, 429). [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html) · [Key URI Format](https://github.com/google/google-authenticator/wiki/Key-Uri-Format)

The Playwright smoke test exercises unlock, one-click URI provisioning, reload,
RFC-vector display and clipboard copy, import replacement, and auto-lock.
It stubs the auth response. The Compose smoke script tests the real auth proxy.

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
  keyring-lib.jsx       # Shared icons and components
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
  default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'
  ```

  Scripts load only from the app's own origin: no inline scripts, no `eval`, no CDN. `style-src` keeps `'unsafe-inline'` for the inline `<style>` blocks and React `style` props, plus the Google Fonts stylesheet.
- The unlock form sends the password to the same-origin auth endpoint and uses it in memory to open the vault.
- The Flask service reads its login credential from `KEYRING_CREDENTIAL`, compares both fields as UTF-8 bytes with `hmac.compare_digest`, and has no database.
- The vault password is the login password, so whoever holds the server's `.env` can decrypt a copied vault.
- React and ReactDOM are vendored from npm (pinned in `package-lock.json`) instead of loaded from a CDN; Babel is not shipped.
- nginx sends `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin` headers on all responses.
- The credential gate is marked `noindex, nofollow` in its meta tags. `robots.txt` also disallows `/credential` and `/keyring/`.

This is a small self-hosted project, not an independently audited password
manager. Browser compromise or script injection can expose a vault while it is
unlocked. Threat model and reporting: [SECURITY.md](SECURITY.md).

## License

MIT
