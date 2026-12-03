# Keyring

Self-hosted TOTP vault with a static browser app and a small Flask credential
gate. Vault data stays in the browser, encrypted with AES-GCM; there is no
database or cloud sync.

**Live:** [uiseoya.com/credential?service=otp](https://uiseoya.com/credential?service=otp)

| Login | Vault |
|-------|-------|
| ![Login screen](docs/screenshots/login.png) | ![Vault](docs/screenshots/vault.png) |

## Features

- **RFC 6238 TOTP** — real `crypto.subtle` HMAC-SHA-1 for base32 secrets; deterministic hash fallback for demo seeds
- **AES-GCM-256 vault** — PBKDF2-HMAC-SHA-256 (600 000 iterations, 16-byte random salt) → AES-GCM-256 with a fresh 12-byte random IV per save and the header bound as associated data. Stored as a versioned JSON envelope in `localStorage`; see [SECURITY.md](SECURITY.md)
- **Backup codes** — per-service recovery code sets with tap-to-copy and used-state tracking
- **Import and export** — encrypted JSON backup and restore; older plaintext exports still import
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
- Use HTTPS outside localhost. Web Crypto is available only in secure contexts
  in supported browsers.

## Stack

| Layer | Technology |
|-------|------------|
| Frontend | HTML + React 18 UMD (vendored); JSX precompiled with esbuild at build time |
| Styles | CSS custom properties (dark/light themes, accent theming) |
| Crypto | `window.crypto.subtle` — PBKDF2 + AES-GCM + HMAC-SHA-1 |
| Auth backend | Flask 3 + Gunicorn (single `POST /keyring/api/auth` endpoint) |
| Server | nginx:alpine |
| Container | Docker + Docker Compose |

## How it works

```
Browser
  └─ /credential?service=otp    ← auth gate (credential/index.html + credential-app.jsx)
       │  POST /keyring/api/auth  ← nginx proxies to keyring-auth Flask service
       │  200 OK → sessionStorage handoff
       └─ /keyring/              ← vault app (keyring/index.html + keyring-*.jsx)
            │  TOTP codes via crypto.subtle (client only)
            └─ localStorage kr_vault ← AES-GCM encrypted vault
```

The vault never leaves the browser. The auth service only checks the configured
login credential; it does not receive OTP secrets or vault contents.

## Deploy

### Prerequisites

- Docker + Docker Compose
- nginx-proxy-manager (for production TLS — or remove the `npm` network and expose port directly)

### Steps

```bash
git clone https://github.com/euisuh/keyring.git
cd keyring
cp .env.example .env
# Edit .env: set KEYRING_CREDENTIAL=your@email.com:yourpassword
docker compose up -d --build
```

Runs on `127.0.0.1:8088` by default. In production, reverse-proxy through nginx-proxy-manager to add TLS.

If you don't use nginx-proxy-manager, remove the `npm` network block from `docker-compose.yml` and change the port binding to `0.0.0.0:8088:80`.

### Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `KEYRING_CREDENTIAL` | Login credential in `identifier:password` format | `you@email.com:changeme` |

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
3. Copies `react.production.min.js` and `react-dom.production.min.js`
   (React 18.3.1 UMD) from `node_modules` to `dist/vendor/`.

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
pip install flask gunicorn
KEYRING_CREDENTIAL=you@email.com:pw python app.py
```

Then visit `http://localhost:8080/credential?service=otp`. The auth POST will fail (different port) — use demo mode instead: `http://localhost:8080/keyring/?demo=1`.

## Tests

The auth smoke tests cover the health endpoint, valid and rejected login,
non-ASCII input, and a missing server credential:

```bash
python3 -m venv .venv
.venv/bin/pip install -r auth/requirements.txt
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

GitHub Actions runs the auth and Node suites and `npm ci && npm run build` on pushes and pull requests.

## Structure

```
.github/
  workflows/
    test.yml             # Flask auth + Node tests + frontend build
scripts/
  build.mjs             # Precompile JSX + vendor React into dist/
public/
  keyring/
    index.html          # Vault app shell — loads compiled keyring-*.js
  credential/
    index.html          # Auth gate shell — loads compiled credential-app.js
  keyring-crypto.jsx    # Vault envelope: PBKDF2 + AES-GCM, import/export (plain JS, Node-testable)
  keyring-lib.jsx       # TOTP engine, shared icons + components
  keyring-app.jsx       # Root vault app — auth routing, account list, vault persistence
  keyring-screens.jsx   # AccountRow, BackupCard, AddModal, AddBackupModal
  credential-app.jsx    # Auth gate — OTP service definition + login form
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
docker-compose.yml
package.json / package-lock.json
.env.example
test/
  vault-crypto.test.js  # node --test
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
- The credential page temporarily passes the entered password through `sessionStorage`; the vault app removes that handoff value when it reads it.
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
