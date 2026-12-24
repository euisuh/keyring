#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const vault = require('../public/keyring-crypto.jsx');
const totp = require('../public/keyring-totp.js');

async function readPassword() {
  const terminal = Boolean(process.stdin.isTTY);
  const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
  if (terminal) process.stderr.write('Vault password: ');
  const input = createInterface({ input: process.stdin, output, terminal });
  try {
    for await (const line of input) {
      if (line) return line;
      break;
    }
    throw new Error('Supply the vault password on stdin.');
  } finally {
    input.close();
    if (terminal) process.stderr.write('\n');
  }
}

const USAGE = `Usage:
  keyring ls --vault FILE
  keyring code --vault FILE ACCOUNT
  keyring export-uris --vault FILE
  keyring --version | --help

FILE is an encrypted Keyring export or recovery file. The vault password is read from stdin.`;

async function main() {
  const { values, positionals } = parseArgs({
    options: { vault: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
    allowPositionals: true,
  });
  if (values.version) {
    console.log(require('../package.json').version);
    return;
  }
  if (values.help || positionals[0] === 'help') {
    console.log(USAGE);
    return;
  }
  const [command, name] = positionals;
  if (!values.vault || !['code', 'ls', 'export-uris'].includes(command) ||
      positionals.length !== (command === 'code' ? 2 : 1)) {
    throw new Error(USAGE);
  }

  const chunks = [];
  for await (const chunk of createReadStream(values.vault, { end: vault.MAX_RECOVERY_BYTES + 2048 })) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  if (bytes.length > vault.MAX_RECOVERY_BYTES + 2048) throw new Error('Export is too large.');
  const text = bytes.toString('utf8');
  const envelope = JSON.parse(text);
  const recoveryFile = envelope?.format === 'keyring-local-recovery' && envelope.version === 1 && typeof envelope.vault === 'string';
  if (!recoveryFile && (envelope?.format !== 'keyring-export' || envelope.version !== 2 || !envelope.vault)) {
    throw new Error('Use a Keyring encrypted export or recovery file.');
  }

  const base = await vault.passwordKey(await readPassword());
  const { accounts, skipped } = await vault.readExport(text, base);
  if (skipped) process.stderr.write(`Skipped ${skipped} accounts with invalid secrets.\n`);
  if (command === 'ls') {
    for (const entry of accounts) console.log(JSON.stringify({ id: entry.id, service: entry.issuer, account: entry.account }));
  } else if (command === 'export-uris') {
    const uris = accounts.map(totp.buildOtpAuth);
    if (uris.length) console.log(uris.join('\n'));
  } else {
    const id = accounts.find((entry) => entry.id === name);
    const matches = id ? [id] : accounts.filter((entry) => entry.issuer === name || entry.account === name);
    if (!matches.length) throw new Error('Account not found. Run ls to see account IDs.');
    if (matches.length > 1) throw new Error('Several accounts match. Run ls and use the account ID.');
    const [entry] = matches;
    console.log(await totp.realTotp(entry.seed, Math.floor(Date.now() / ((entry.period ?? 30) * 1000)), entry));
  }
}

main().catch((error) => {
  // Some platform errors include fragments of input. Keep those out of stderr.
  const message = error.name === 'OperationError' ? 'Could not decrypt export.' :
    error.name === 'SyntaxError' ? 'Export is unreadable.' : error.message;
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
