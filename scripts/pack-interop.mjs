import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const stage = mkdtempSync(join(tmpdir(), 'keyring-interop-'));
try {
  cpSync('interop', stage, { recursive: true });
  mkdirSync(join(stage, 'public'));
  for (const name of ['keyring-totp.js', 'keyring-migration.js', 'keyring-import.js']) {
    cpSync(join('public', name), join(stage, 'public', name));
  }
  cpSync('test/fixtures/interop', join(stage, 'fixtures'), { recursive: true });
  cpSync('LICENSE', join(stage, 'LICENSE'));
  execFileSync(process.execPath, ['--test', 'conformance.test.js'], { cwd: stage, stdio: 'inherit' });
  execFileSync('npm', ['pack', '--pack-destination', resolve(process.argv[2] ?? '.')], { cwd: stage, stdio: 'inherit' });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
