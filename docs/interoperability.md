# Authenticator migration compatibility

Run `npm ci` followed by `npm run test:interop` from the
repository root. The suite runs the following cases through Keyring's import and
export functions without contacting external services.

Run `npm run pack:interop` to build an installable Node 22+ package locally.
The tarball's `npm test` runs the conformance suite against the packaged
parsers. Its `keyring-authenticator-interop/corpus` export lists expected
fields and fixed-time OTPs for implementations that want to run the same
fixtures. The [kit README](../interop/README.md) documents the parser API.

| Source fixture | Tested migration |
| --- | --- |
| [Aegis JSON, database version 4](../test/fixtures/interop/aegis.json) | Plaintext import, then encrypted Keyring export and reimport |
| [2FAS JSON, schema version 4](../test/fixtures/interop/2fas.json) | Plaintext import, then encrypted Keyring export and reimport |
| [Google Authenticator transfer URIs](../test/fixtures/interop/google-authenticator.txt) | Two version 1 transfer QR payloads, TOTP import, HOTP skipped, URI and encrypted backup round-trips |

The Aegis and 2FAS fixtures describe the same account. At Unix time 119, the
SHA256 TOTP with eight digits and a 60-second period produces `46119246`.
The seed comes from RFC 6238 Appendix B, which gives the same result at Unix
time 59 with its 30-second period. Both cases use time step 1.

The Google Authenticator fixture provides SHA256 with eight digits and SHA1
with six digits. At Unix time 59, the expected codes are `46119246` and
`287082`. Each QR imports independently. The app displays its position in
the batch and skips accounts already imported. [Migration payload schema](https://github.com/qistoph/otp_export/blob/master/OtpMigration.proto)

The tests also check unsupported settings, malformed TOTP records, migrations
with no supported entries, and rejection of encrypted 2FAS input. The suite
checks these synthetic schemas, portable provisioning URIs, and Keyring backups.
It also checks nonzero unused Base32 bits, pasted migration URIs with a raw
plus sign, and rejection of unknown 2FAS schema versions.

To contribute a case, add a synthetic fixture under `test/fixtures/interop/`
and record its source format, expected fields, and expected OTP at a fixed
timestamp. Use public test vectors and reserved example names for fixtures.
