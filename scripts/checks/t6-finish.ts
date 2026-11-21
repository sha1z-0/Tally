import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Harness } from '../lib/harness.ts';

/**
 * Tally Phase 6: the product name lives in one constant (web/src/brand.ts). The interface
 * never shows the old name, and the few places that cannot import the constant (the page
 * title, the install manifest, the offline reply) carry the same name.
 */
export default async function tallyFinish({ check, section }: Harness) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const name = /export const APP_NAME = '([^']+)'/.exec(read('web/src/brand.ts'))?.[1];

  section('Tally: the name in one place');

  await check('the name constant exists', () => {
    assert.ok(name && name.length > 1);
  });

  await check('no screen shows the old product name', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx?|css|html)$/.test(e.name)) {
          read(path.relative(ROOT, p))
            .split(/\r?\n/)
            .forEach((line, i) => {
              const t = line.trim();
              if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return;
              if (/\bBureau\b/.test(line)) hits.push(`${path.relative(ROOT, p)}:${i + 1}`);
            });
        }
      }
    };
    walk(path.join(ROOT, 'web', 'src'));
    assert.deepEqual(hits, []);
  });

  await check('the page title, the install manifest and the offline reply use the same name', () => {
    const html = read('web/index.html');
    assert.match(html, new RegExp(`<title>${name}</title>`));
    assert.match(html, new RegExp(`name="apple-mobile-web-app-title" content="${name}"`));
    const m = JSON.parse(read('web/public/manifest.webmanifest')) as { name: string; short_name: string; start_url: string };
    assert.equal(m.name, name);
    assert.equal(m.short_name, name);
    assert.equal(m.start_url, '/#/today', 'the installed app opens on Today');
    assert.match(read('web/public/sw.js'), new RegExp(`'${name} is offline\\.'`));
    assert.doesNotMatch(read('web/public/favicon.svg'), /#8E1B1B|#F2EADB/i, 'the old crimson and cream mark is gone');
  });
}
