import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, parseCreateTable, readVarint } from '../src/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const hex = (u8) => Buffer.from(u8).toString('hex');
// Bring our values into the JSON shape the Python side uses.
const norm = (v, kind) => {
  if (v instanceof Uint8Array) return { blob: hex(v) };
  if (kind === 'real') return { real: v };
  if (typeof v === 'bigint') return { int: String(v) };
  if (typeof v === 'number' && Math.abs(v) > 2 ** 53) return { int: String(v) };
  return v;
};
const pyNorm = (v) => (v && typeof v === 'object' && 'real' in v ? { real: Number(v.real) } : v);

test('reads every value exactly as sqlite3 wrote it, across page sizes, encodings and auto-vacuum', { timeout: 300000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'slate-'));
  const configs = [[512, 'UTF-8', 0], [1024, 'UTF-16le', 0], [4096, 'UTF-8', 1], [4096, 'UTF-16be', 0], [8192, 'UTF-8', 0], [65536, 'UTF-8', 0], [2048, 'UTF-16le', 1]];
  let rowsChecked = 0;
  try {
    configs.forEach(([ps, encName, av], k) => {
      const file = join(dir, `t${k}.db`);
      const r = spawnSync('python', [join(here, 'make_db.py'), file, String(100 + k), String(ps), encName, String(av)], { encoding: 'utf8', maxBuffer: 1 << 28 });
      assert.equal(r.status, 0, r.stderr);
      const want = JSON.parse(r.stdout);
      const db = openDatabase(readFileSync(file));
      assert.equal(db.header.pageSize, ps);
      assert.equal(db.header.encoding, encName);
      assert.equal(db.header.pageCount, want.page_count);
      assert.equal(db.header.autoVacuum, !!av);
      for (const [name, t] of Object.entries(want.tables)) {
        const obj = db.objects.find((o) => o.name === name);
        assert.ok(obj, `table ${name}`);
        const got = db.tableRows(obj);
        assert.deepEqual(got.columns, t.columns, `${name} columns`);
        assert.equal(got.rows.length, t.rows.length, `${name} row count (page size ${ps})`);
        // VIRTUAL generated columns aren't in the file: slate must flag exactly those, and read the rest.
        const virtual = t.columns.filter((c) => t.virtual.includes(c));
        if (got.rows.length) assert.deepEqual(got.columns.filter((c, j) => got.rows[0].kinds[j] === 'virtual'), virtual, `${name} virtual columns`);
        got.rows.forEach((row, i) => {
          const got = JSON.stringify(row.values.map((v, j) => norm(v, row.kinds[j])));
          const exp = JSON.stringify(t.rows[i].map((v, j) => (virtual.includes(t.columns[j]) ? null : pyNorm(v))));
          if (got !== exp) assert.fail(`${name} row ${i} (page size ${ps}, ${encName}): ${got.slice(0, 300)} vs ${exp.slice(0, 300)}`);
          rowsChecked++;
        });
      }
      const idx = db.objects.find((o) => o.name === 'notes_n');
      assert.equal(db.indexRows(idx).length, want.index_rows);
      // Every page is owned by exactly one thing, and the freelist size matches sqlite's own count.
      const map = db.pageMap();
      assert.deepEqual(map.lost, [], `unaccounted pages (page size ${ps})`);
      assert.equal(map.owner.filter((o) => o === '(free)').length, want.freelist);
      assert.ok(!map.detail.some((d) => d?.conflict), 'no page claimed twice');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.ok(rowsChecked > 1000, `checked ${rowsChecked} rows`);
});

test('varints and CREATE TABLE parsing', () => {
  assert.deepEqual(readVarint(Uint8Array.of(0x7f), 0), [127n, 1]);
  assert.deepEqual(readVarint(Uint8Array.of(0x81, 0x00), 0), [128n, 2]);
  assert.deepEqual(readVarint(new Uint8Array(9).fill(0xff), 0), [(1n << 64n) - 1n, 9]);
  const t = parseCreateTable('CREATE TABLE "a b" (id INTEGER PRIMARY KEY, [name] TEXT NOT NULL DEFAULT \'x,y\', `n` DECIMAL(10, 2), CHECK (n > 0))');
  assert.deepEqual(t.columns.map((c) => c.name), ['id', 'name', 'n']);
  assert.equal(t.rowidAlias, 0);
  assert.equal(t.columns[2].type, 'DECIMAL');
  const w = parseCreateTable('CREATE TABLE w (a INT, b TEXT, PRIMARY KEY (b, a)) WITHOUT ROWID');
  assert.equal(w.withoutRowid, true);
  assert.deepEqual(w.pk, [1, 0]);
  assert.equal(parseCreateTable('CREATE TABLE d (id INTEGER PRIMARY KEY DESC)').rowidAlias, -1);
  assert.equal(parseCreateTable('CREATE TABLE i (id INT PRIMARY KEY)').rowidAlias, -1);
});

test('rejects files that are not SQLite databases', () => {
  assert.throws(() => openDatabase(new TextEncoder().encode('hello world, not a database at all'.repeat(5))), /Not an SQLite 3 database/);
});
