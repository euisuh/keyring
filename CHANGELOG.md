# Changelog

## v1.0.0

- Unlock the vault in place and reauthenticate after browser history restoration.
- Import TOTP provisioning URIs and QR images, with camera scanning on supported browsers.
- Preserve custom OTP periods, algorithms, and digit counts across edits and exports.
- Reject stale vault writes and show recovery options when saving fails.
- Validate vault imports and bound their size.
- Deploy with standalone Docker Compose or the nginx-proxy-manager override.
