import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, ROOT } from '../config.ts';
import { envVar } from '../env.ts';
import { AppError } from '../errors.ts';

/**
 * Start with Windows: a small script in your Startup folder that launches
 * Tally silently at sign-in, so the hunt keeps working without a window open.
 * Output goes to data/tally.log. Nothing is written outside your user profile.
 */

// TALLY_STARTUP_DIR exists so tests never touch your real Startup folder.
const STARTUP = envVar('STARTUP_DIR') ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const LAUNCHER = path.join(STARTUP, 'Tally (job hunt).vbs');
/** The same launcher from before the app was renamed; removed whenever ours is written or removed, so nothing starts twice. */
const LEGACY_LAUNCHER = path.join(STARTUP, 'Bureau (job hunt).vbs');

export function autostartSupported() {
  return process.platform === 'win32' || !!envVar('STARTUP_DIR');
}

/** On, too, while only the launcher from before the rename is there: it still starts the app. */
export function autostartEnabled(): boolean {
  return autostartSupported() && (fs.existsSync(LAUNCHER) || fs.existsSync(LEGACY_LAUNCHER));
}

const vbsString = (s: string) => `"${s.replace(/"/g, '""')}"`;

export function setAutostart(enabled: boolean) {
  if (!autostartSupported()) throw new AppError(400, 'UNSUPPORTED', 'Start-with-Windows is only available on Windows.');
  if (!enabled) {
    fs.rmSync(LAUNCHER, { force: true });
    fs.rmSync(LEGACY_LAUNCHER, { force: true });
    return;
  }
  if (!fs.existsSync(path.join(ROOT, 'dist', 'web', 'index.html'))) {
    throw new AppError(409, 'NOT_BUILT', 'Build the interface first (run Tally.cmd once), then switch this on.');
  }
  fs.mkdirSync(STARTUP, { recursive: true });
  fs.writeFileSync(LAUNCHER, launcherScript(), 'utf8');
  fs.rmSync(LEGACY_LAUNCHER, { force: true });
}

function launcherScript(): string {
  const log = path.join(DATA_DIR, 'tally.log');
  const tsx = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const server = path.join(ROOT, 'server', 'index.ts');
  // Hidden window (0), don't wait (False). Paths are quoted for VBScript and for cmd.
  const command = `cmd /c node "${tsx}" "${server}" >> "${log}" 2>&1`;
  return [
    "' Starts Tally in the background when you sign in to Windows.",
    "' Remove it from Tally's Settings, or delete this file.",
    'Set shell = CreateObject("WScript.Shell")',
    `shell.CurrentDirectory = ${vbsString(ROOT)}`,
    `shell.Run ${vbsString(command)}, 0, False`,
    '',
  ].join('\r\n');
}

/**
 * At start: a launcher from before the rename that starts this very copy of the
 * app is swapped for the new one, so its log moves to data/tally.log and the
 * Settings switch manages one file. A launcher for another copy is left alone.
 */
export function migrateAutostart() {
  try {
    if (!autostartSupported() || !fs.existsSync(LEGACY_LAUNCHER)) return;
    if (fs.existsSync(LAUNCHER)) {
      fs.rmSync(LEGACY_LAUNCHER, { force: true });
      return;
    }
    const legacy = fs.readFileSync(LEGACY_LAUNCHER, 'utf8');
    if (!legacy.includes(`shell.CurrentDirectory = ${vbsString(ROOT)}`)) return;
    fs.writeFileSync(LAUNCHER, launcherScript(), 'utf8');
    fs.rmSync(LEGACY_LAUNCHER, { force: true });
  } catch {
    /* best effort: the old launcher still starts the app */
  }
}
