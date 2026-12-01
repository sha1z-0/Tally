// Runs the dev server and the Vite front end on sample data, away from any real install.
// Data lives in the system temp folder (tally-sample), recorded Claude answers replace API
// calls, and the ports differ from a normal install's 4317.
// Usage: node scripts/dev-sample.mjs [--demo]   (then open http://127.0.0.1:5417)
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The same lookup as server/env.ts (this file runs on plain node): TALLY_* first, then the pre-rename BUREAU_*.
const envVar = (name) => process.env[`TALLY_${name}`] ?? process.env[`BUREAU_${name}`];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = envVar('DATA_DIR') ?? path.join(os.tmpdir(), 'tally-sample', 'data');
fs.mkdirSync(dataDir, { recursive: true });

// One master key per sample folder, so saved test secrets survive a restart.
const keyFile = path.join(dataDir, '..', 'dev-master-key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('base64'));

const env = {
  ...process.env,
  TALLY_DATA_DIR: dataDir,
  TALLY_STARTUP_DIR: path.join(dataDir, '..', 'startup'),
  TALLY_REPLAY: '1',
  TALLY_JOBSPY_PYTHON: 'none',
  TALLY_EMBED: 'hash',
  TALLY_MASTER_KEY: fs.readFileSync(keyFile, 'utf8').trim(),
  TALLY_PORT: envVar('PORT') ?? '4417',
  TALLY_DEV_WEB_PORT: envVar('DEV_WEB_PORT') ?? '5417',
  TALLY_LOG: envVar('LOG') ?? 'warn',
};

// --demo fills the sample folder with a made-up day first (scripts/demo-seed.ts).
if (process.argv.includes('--demo')) {
  const seeded = spawnSync('npx', ['tsx', 'scripts/demo-seed.ts'], { cwd: root, env, stdio: 'inherit', shell: true });
  if (seeded.status !== 0) process.exit(seeded.status ?? 1);
}

console.log(`Sample data in ${dataDir}`);
console.log(`Open http://127.0.0.1:${env.TALLY_DEV_WEB_PORT}`);
const child = spawn('npm', ['run', 'dev'], { cwd: root, env, stdio: 'inherit', shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
