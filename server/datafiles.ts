import fs from 'node:fs';
import path from 'node:path';

/**
 * The app was called Bureau before it was called Tally, and its data folder
 * still holds files under the old names on installs from before the rename.
 * This moves them to the new names once, before anything opens them.
 */

export const DB_FILE = 'tally.db';
/** The database's name before the rename. */
export const LEGACY_DB_FILE = 'bureau.db';
/** SQLite's companion files; they must travel with the database or committed WAL pages are lost. */
const SIDE_SUFFIXES = ['-wal', '-shm', '-journal'];

type Rename = (from: string, to: string) => void;

/**
 * The database file to open in `dataDir`:
 *  - `tally.db` when it exists (or on a fresh install, where it is created);
 *  - otherwise an existing `bureau.db` is renamed to `tally.db`, together with its
 *    -wal/-shm/-journal files, all or nothing. If any rename fails (another process
 *    has the file open, say) the ones already done are put back and `bureau.db`
 *    is used as it is; one line is logged and the move is tried again next start.
 * The companion files move before the main file, so a crash part-way leaves no
 * `tally.db` without its WAL: the next start sees `bureau.db` and finishes the move.
 */
export function resolveDbFile(dataDir: string, opts: { rename?: Rename; log?: (line: string) => void } = {}): string {
  const rename = opts.rename ?? fs.renameSync;
  const log = opts.log ?? ((line: string) => console.warn(line));
  const target = path.join(dataDir, DB_FILE);
  const legacy = path.join(dataDir, LEGACY_DB_FILE);
  if (fs.existsSync(target) || !fs.existsSync(legacy)) return target;

  const moves = [...SIDE_SUFFIXES.map((s) => [legacy + s, target + s] as const).filter(([from]) => fs.existsSync(from)), [legacy, target] as const];
  const done: (readonly [string, string])[] = [];
  try {
    for (const move of moves) {
      rename(move[0], move[1]);
      done.push(move);
    }
    return target;
  } catch (err) {
    for (const [from, to] of done.reverse()) {
      try {
        rename(to, from);
      } catch {
        /* nothing more we can do; the next start sees what is left */
      }
    }
    log(`  ! Could not rename data/${LEGACY_DB_FILE} to data/${DB_FILE} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}); using ${LEGACY_DB_FILE} for now, will try again next start.`);
    return legacy;
  }
}

/**
 * A log file from before the rename keeps its history under the new name when
 * the new one does not exist yet. Best effort: a file another process is still
 * writing (a launcher's redirected output) simply stays where it is.
 */
export function adoptLegacyLog(dataDir: string, legacyName: string, name: string): string {
  const target = path.join(dataDir, name);
  const legacy = path.join(dataDir, legacyName);
  try {
    if (!fs.existsSync(target) && fs.existsSync(legacy)) fs.renameSync(legacy, target);
  } catch {
    /* keep writing to the new name; the old file stays as it was */
  }
  return target;
}
