# Contributing

```bash
npm ci
npm test                 # Node unit tests
npm run build
python3 -m pip install playwright==1.60.0 && python3 -m playwright install chromium
python3 test/browser.py  # browser suite, run against dist/
```

- Run both suites before opening a PR. Add a test for new behavior; do not weaken existing ones.
- Authenticator export fixtures: add a synthetic file under `test/fixtures/interop/` and an entry in
  `corpus.json`. See [docs/interoperability.md](docs/interoperability.md). Never commit real secrets.
- Security issues: follow [SECURITY.md](SECURITY.md); do not file them as public issues.
