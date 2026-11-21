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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.BUREAU_DATA_DIR ?? path.join(os.tmpdir(), 'tally-sample', 'data');
fs.mkdirSync(dataDir, { recursive: true });

// One master key per sample folder, so saved test secrets survive a restart.
const keyFile = path.join(dataDir, '..', 'dev-master-key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('base64'));

const env = {
  ...process.env,
  BUREAU_DATA_DIR: dataDir,
  BUREAU_STARTUP_DIR: path.join(dataDir, '..', 'startup'),
  BUREAU_REPLAY: '1',
  BUREAU_JOBSPY_PYTHON: 'none',
  BUREAU_EMBED: 'hash',
  BUREAU_MASTER_KEY: fs.readFileSync(keyFile, 'utf8').trim(),
  BUREAU_PORT: process.env.BUREAU_PORT ?? '4417',
  BUREAU_DEV_WEB_PORT: process.env.BUREAU_DEV_WEB_PORT ?? '5417',
  BUREAU_LOG: process.env.BUREAU_LOG ?? 'warn',
};

// --demo fills the sample folder with a made-up day first (scripts/demo-seed.ts).
if (process.argv.includes('--demo')) {
  const seeded = spawnSync('npx', ['tsx', 'scripts/demo-seed.ts'], { cwd: root, env, stdio: 'inherit', shell: true });
  if (seeded.status !== 0) process.exit(seeded.status ?? 1);
}

console.log(`Sample data in ${dataDir}`);
console.log(`Open http://127.0.0.1:${env.BUREAU_DEV_WEB_PORT}`);
const child = spawn('npm', ['run', 'dev'], { cwd: root, env, stdio: 'inherit', shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
