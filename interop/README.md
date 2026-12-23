# Keyring authenticator interoperability kit

A dependency-free Node 22+ package for plaintext Aegis and 2FAS backups,
Google Authenticator transfer URIs, and standard TOTP provisioning URIs.

```js
const {
  parseAuthenticatorBackup, parseGoogleMigration, parseOtpAuth,
  buildOtpAuth, base32Decode, realTotp,
} = require('keyring-authenticator-interop');
```

Pass a parsed JSON object to `parseAuthenticatorBackup`. It returns
`{ accounts, unsupported }`. The parser accepts unencrypted Aegis envelope
version 1 and 2FAS schema version 4. Unsupported token types are counted.
Malformed supported TOTP records raise an error. Vault IDs, local storage
limits, and encryption are handled by the consuming app.

Pass one transfer URI to `parseGoogleMigration`. Its result also includes
`batchSize` and zero-based `batchIndex`. `parseOtpAuth` and `buildOtpAuth` work
with issuer, account, seed, algorithm, digits, and period. `realTotp` takes a
seed, a time step, and optional algorithm/digits settings.

Run `npm test` inside the unpacked tarball to reproduce the compatibility
checks. The `keyring-authenticator-interop/corpus` export describes the
expected metadata and fixed-time OTPs for the synthetic fixtures under
`fixtures/`. Other implementations can run the same cases without Keyring.
