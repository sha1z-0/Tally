import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Harness } from '../lib/harness.ts';

/**
 * Tally was called Bureau. An install from before the rename keeps working after a
 * plain restart: its database and logs move to the new names, old BUREAU_* settings
 * are still read, the old Start-with-Windows launcher never runs alongside the new
 * one, and the saved theme carries over.
 */
export default async function renameChecks({ check, section }: Harness) {
  const { envVar } = await import('../../server/env.ts');
  const { resolveDbFile, adoptLegacyLog } = await import('../../server/datafiles.ts');
  const { DATA_DIR, ROOT } = await import('../../server/config.ts');

  section('Tally (formerly Bureau): an existing install keeps working');

  await check('settings: TALLY_* is read first, the old BUREAU_* name still works', () => {
    const keys = ['TALLY_RENAME_PROBE', 'BUREAU_RENAME_PROBE'];
    const saved = keys.map((k) => process.env[k]);
    try {
      for (const k of keys) delete process.env[k];
      assert.equal(envVar('RENAME_PROBE'), undefined);
      process.env.BUREAU_RENAME_PROBE = 'old';
      assert.equal(envVar('RENAME_PROBE'), 'old', 'falls back to the old name');
      process.env.TALLY_RENAME_PROBE = 'new';
      assert.equal(envVar('RENAME_PROBE'), 'new', 'the new name wins');
      process.env.TALLY_RENAME_PROBE = '';
      assert.equal(envVar('RENAME_PROBE'), '', 'an empty new value is still a value');
    } finally {
      keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
    }
  });

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-rename-'));
  const dir = (name: string) => {
    const d = path.join(scratch, name);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const names = (d: string) => fs.readdirSync(d).sort();
  /** A bureau.db whose last rows live only in its WAL, as after a hard stop. */
  const legacyWithWal = (d: string) => {
    const live = dir(`${path.basename(d)}-live`);
    const db = new DatabaseSync(path.join(live, 'bureau.db'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (v TEXT);');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.prepare('INSERT INTO t (v) VALUES (?)').run('kept in the WAL');
    for (const f of fs.readdirSync(live)) fs.copyFileSync(path.join(live, f), path.join(d, f));
    db.close();
  };

  await check('the database: bureau.db and its -wal/-shm move to tally.db together, rows in the WAL survive', () => {
    const d = dir('wal');
    legacyWithWal(d);
    assert.deepEqual(names(d), ['bureau.db', 'bureau.db-shm', 'bureau.db-wal']);
    const file = resolveDbFile(d, { log: () => assert.fail('no warning expected') });
    assert.equal(file, path.join(d, 'tally.db'));
    assert.deepEqual(names(d), ['tally.db', 'tally.db-shm', 'tally.db-wal']);
    const db = new DatabaseSync(file);
    try {
      assert.deepEqual(db.prepare('SELECT v FROM t').all().map((r) => r.v), ['kept in the WAL']);
    } finally {
      db.close();
    }
    assert.equal(resolveDbFile(d), file, 'the next start just opens tally.db');
  });

  await check('the database: a rename that fails (file in use) undoes the others and keeps using bureau.db', () => {
    const d = dir('locked');
    legacyWithWal(d);
    const lines: string[] = [];
    const file = resolveDbFile(d, {
      log: (l) => lines.push(l),
      rename: (from, to) => {
        if (from.endsWith('bureau.db')) throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
        fs.renameSync(from, to);
      },
    });
    assert.equal(file, path.join(d, 'bureau.db'));
    assert.deepEqual(names(d), ['bureau.db', 'bureau.db-shm', 'bureau.db-wal'], 'all or nothing');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /EBUSY/);
    assert.equal(resolveDbFile(d), path.join(d, 'tally.db'), 'tried again on the next start');
  });

  await check('the database: open in another process on Windows, it is left where it is', () => {
    if (process.platform !== 'win32') return 'skip';
    const d = dir('open');
    const other = new DatabaseSync(path.join(d, 'bureau.db'));
    try {
      other.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES (1);');
      const lines: string[] = [];
      assert.equal(resolveDbFile(d, { log: (l) => lines.push(l) }), path.join(d, 'bureau.db'));
      assert.equal(lines.length, 1);
      assert.ok(names(d).every((n) => n.startsWith('bureau.db')), names(d).join(', '));
    } finally {
      other.close();
    }
  });

  await check('the database: a fresh install gets tally.db; with both present tally.db wins and bureau.db is untouched', () => {
    const fresh = dir('fresh');
    assert.equal(resolveDbFile(fresh), path.join(fresh, 'tally.db'));
    assert.deepEqual(names(fresh), []);
    const both = dir('both');
    fs.writeFileSync(path.join(both, 'tally.db'), '');
    fs.writeFileSync(path.join(both, 'bureau.db'), 'old');
    assert.equal(resolveDbFile(both), path.join(both, 'tally.db'));
    assert.equal(fs.readFileSync(path.join(both, 'bureau.db'), 'utf8'), 'old');
  });

  await check('the running app opened tally.db', async () => {
    const { db } = await import('../../server/db.ts');
    const row = db.prepare('PRAGMA database_list').all().find((r) => r.name === 'main') as { file: string } | undefined;
    assert.equal(path.resolve(String(row?.file)), path.join(DATA_DIR, 'tally.db'));
  });

  await check('logs: the crash log keeps its history under the new name', () => {
    const d = dir('logs');
    fs.writeFileSync(path.join(d, 'bureau-crash.log'), 'old line\n');
    assert.equal(adoptLegacyLog(d, 'bureau-crash.log', 'tally-crash.log'), path.join(d, 'tally-crash.log'));
    assert.deepEqual(names(d), ['tally-crash.log']);
    fs.writeFileSync(path.join(d, 'bureau-crash.log'), 'stray\n');
    adoptLegacyLog(d, 'bureau-crash.log', 'tally-crash.log');
    assert.equal(fs.readFileSync(path.join(d, 'tally-crash.log'), 'utf8'), 'old line\n', 'never overwrites the new log');
  });

  await check('Start with Windows: the launcher from before the rename never runs alongside the new one', async () => {
    const startup = envVar('STARTUP_DIR');
    assert.ok(startup && !/Start Menu/i.test(startup), 'sandboxed Startup folder only');
    const { autostartEnabled, setAutostart, migrateAutostart } = await import('../../server/services/autostart.ts');
    const legacy = path.join(startup, 'Bureau (job hunt).vbs');
    const current = path.join(startup, 'Tally (job hunt).vbs');
    const legacyFor = (root: string) => `Set shell = CreateObject("WScript.Shell")\r\nshell.CurrentDirectory = "${root}"\r\nshell.Run "cmd /c node x", 0, False\r\n`;
    fs.mkdirSync(startup, { recursive: true });
    try {
      // The old launcher alone still counts as on (it still starts the app).
      fs.writeFileSync(legacy, legacyFor(ROOT));
      assert.equal(autostartEnabled(), true);
      // Switching off removes it too.
      setAutostart(false);
      assert.ok(!fs.existsSync(legacy) && !fs.existsSync(current));
      assert.equal(autostartEnabled(), false);
      // At start, an old launcher for this copy becomes the new one...
      fs.writeFileSync(legacy, legacyFor(ROOT));
      migrateAutostart();
      assert.ok(!fs.existsSync(legacy), 'old launcher removed');
      assert.match(fs.readFileSync(current, 'utf8'), /tally\.log/);
      fs.rmSync(current);
      // ...one for another copy of the app is left alone.
      fs.writeFileSync(legacy, legacyFor(path.join(scratch, 'another-copy')));
      migrateAutostart();
      assert.ok(fs.existsSync(legacy) && !fs.existsSync(current));
      // Switching on writes the new launcher and removes the old one.
      if (fs.existsSync(path.join(ROOT, 'dist', 'web', 'index.html'))) {
        setAutostart(true);
        assert.ok(fs.existsSync(current) && !fs.existsSync(legacy));
      }
    } finally {
      fs.rmSync(legacy, { force: true });
      fs.rmSync(current, { force: true });
    }
  });

  await check('signed file links: the HMAC label is unchanged, so a link issued before the rename still verifies', async () => {
    const crypto = await import('node:crypto');
    const { signFileToken, verifyFileToken } = await import('../../server/api/files.ts');
    const { getSecret } = await import('../../server/security/vault.ts');
    signFileToken({ jobId: 'j', applicationId: 'a', kind: 'cv', keyId: 'k' }); // creates the signing key if needed
    const key = Buffer.from(getSecret('api_file_signing_key')!, 'base64');
    const body = Buffer.from(JSON.stringify({ v: 1, j: 'job-1', a: 'app-1', f: 'letter', k: 'key-1', e: Math.floor(Date.now() / 1000) + 600, n: 'abcdefgh' })).toString('base64url');
    // Exactly how a link was signed before the rename: the label is crypto input and must never change.
    const sig = crypto.createHmac('sha256', key).update(`bureau-file:${body}`).digest('base64url');
    assert.deepEqual({ ...verifyFileToken(`${body}.${sig}`), exp: 0 }, { jobId: 'job-1', applicationId: 'app-1', kind: 'letter', keyId: 'key-1', exp: 0 });
  });

  await check('the saved theme: tally.theme, carried over once from bureau.theme', async () => {
    const { loadTheme, saveTheme } = await import('../../web/src/themeStore.ts');
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    assert.equal(loadTheme(store), null);
    m.set('bureau.theme', 'dark');
    assert.equal(loadTheme(store), 'dark');
    assert.deepEqual([...m], [['tally.theme', 'dark']], 'moved to the new key');
    saveTheme(store, 'light');
    assert.equal(m.get('tally.theme'), 'light');
    m.set('bureau.theme', 'dark');
    assert.equal(loadTheme(store), 'light', 'the new key wins');
    saveTheme(store, null);
    assert.equal(m.size, 0, 'clearing the choice clears both keys');
  });

  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
    /* Windows may hold a handle briefly; a leftover temp folder is harmless */
  }
}
