# Changelog

## Unreleased

- Restore an encrypted draft sealed under an older vault password by asking for that password.
- Adding an account that is already in the vault (same secret and settings) shows "Already in vault".
- "Reload and merge my changes" in the stale-tab banner merges pending additions into the other tab's vault.
- Draft retention and stale-tab merge moved to `keyring-session.js` with unit tests.
- CLI: `--help`, `--version`, and a `bin` entry so `npm link` installs `keyring`.
- Neutral page title; labelled the clear-search button.

- Unreadable or corrupt vaults can be reset after reselecting the downloaded recovery file.
- Camera scan falls back to jsQR when `BarcodeDetector` lacks QR support.
- Merge import dedupes by secret and OTP settings, ignoring renamed labels.
- CLI accepts `keyring-local-recovery` files.

- Offer camera QR scanning wherever `getUserMedia` exists; browsers without
  `BarcodeDetector` (Safari/iOS, Firefox) decode frames with the vendored jsQR.
- Show "Update ready — reload" when a new service worker is waiting; activation
  is blocked while a save is pending.
- Add a Merge choice to backup imports: keeps existing entries, appends only new ones.
- Open recoverable vaults read-only when legacy records are invalid or plaintext
  migration runs out of browser storage.
- Dismiss confirmations on lock, attempt clipboard clearing immediately on
  lock, and paginate account and recovery views.
- Restrict demo vaults to sample data and display a persistent notice.
- Package the authenticator parsers and a synthetic conformance corpus for npm.
- Accept non-canonical Base32 pad bits and raw plus signs in Google transfer URIs.
- Smoke-test both staged release architectures (amd64, arm64) before promotion.
- Remove the unused `legacy-auth` Flask service (`auth/`), its nginx routes,
  Compose profile, CI job and `KEYRING_CREDENTIAL_HASH`. The frontend never
  called it. The `/credential` redirect stays.

- Import Google Authenticator transfer QR codes locally and check migration
  fixtures with `npm run test:interop`.
- Download unreadable vaults in the importable recovery format.
- Use standard OTP defaults when replacing a provisioning URI.
- Clear backup reminders only after verifying a matching encrypted backup.

- Attempt to clear unchanged copied codes after 30 seconds when the tab has
  focus and the browser allows clipboard access.
- Import plaintext Aegis and 2FAS backups, skipping unsupported OTP types
  and settings while rejecting malformed TOTP records and empty migrations.
- Preserve unreadable vaults for recovery when unlock detects invalid records.
- Add synthetic migration fixtures and a compatibility report.
- Upgrade the legacy auth service to Gunicorn 27.0.1.
- Confirm new vault passwords and show reminders to download an encrypted backup.
- Recover valid accounts and individual recovery codes from legacy encrypted backups.
- Read encrypted exports and migrate accounts with the offline CLI.
- Keep hosted demo sessions separate from local vault sessions.

- Unlock locally and install the app for offline use.
- Lock with failed saves, retain encrypted drafts, and verify reset backups.
- Recover selected entries from oversized encrypted vaults and preserve OTP
  parameters when editing secrets.

- Introduce the v2 vault envelope, authenticated metadata, and encrypted
  exports (#6).
- Precompile JSX, vendor React, and tighten the script CSP (#8).
- Recover vaults after credential changes and open older exports with their
  original password. Preserve corrupt legacy storage and allow encrypted
  export from oversized vaults.
- Auto-lock idle or hidden vaults and confirm account removal.
- Import plaintext Aegis TOTP exports and save provisioning URIs in one step.
- Test browser and auth-proxy flows and gate image promotion on CI.
- Build a static demo for GitHub Pages.

## Earlier changes

- Unlock the vault in place and reauthenticate after browser history restoration.
- Import TOTP provisioning URIs and QR images, with camera scanning on supported browsers.
- Preserve custom OTP periods, algorithms, and digit counts across edits and exports.
- Reject stale vault writes and show recovery options when saving fails.
- Validate vault imports and bound their size.
- Deploy with standalone Docker Compose or the nginx-proxy-manager override.
