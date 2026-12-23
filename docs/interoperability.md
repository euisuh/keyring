# Authenticator migration compatibility

Run `npm ci` followed by `node --test test/vault-crypto.test.js` from the
repository root. The suite runs the following cases through Keyring's import and
export functions without contacting external services.

| Source fixture | Tested migration |
| --- | --- |
| [Aegis JSON, database version 4](../test/fixtures/interop/aegis.json) | Plaintext import, then encrypted Keyring export and reimport |
| [2FAS JSON, schema version 4](../test/fixtures/interop/2fas.json) | Plaintext import, then encrypted Keyring export and reimport |

Both synthetic fixtures describe the same account. At Unix time 119, the
SHA256 TOTP with eight digits and a 60-second period produces `46119246`.
The seed comes from RFC 6238 Appendix B, which gives the same result at Unix
time 59 with its 30-second period. Both cases use time step 1.

The tests also check unsupported settings, malformed TOTP records, migrations
with no supported entries, and rejection of encrypted 2FAS input. Coverage is
limited to Keyring reading these synthetic schemas and writing Keyring backups.

To contribute a case, add a synthetic fixture under `test/fixtures/interop/`
and record its source format, expected fields, and expected OTP at a fixed
timestamp. Use public test vectors and reserved example names for fixtures.
