// A reader for the SQLite 3 database file format, written from the published spec
// (https://www.sqlite.org/fileformat2.html). It walks every b-tree, decodes records, and accounts
// for every page in the file, so the UI can show both the data and how it is laid out on disk.

const enc = new TextDecoder('utf-8');

export class SqliteError extends Error {}

export function readVarint(b, i) {
  let v = 0n;
  for (let k = 0; k < 8; k++) {
    const x = b[i + k];
    v = (v << 7n) | BigInt(x & 0x7f);
    if (!(x & 0x80)) return [v, k + 1];
  }
  return [(v << 8n) | BigInt(b[i + 8]), 9];
}
// Small varints (lengths, header sizes) as plain numbers.
const vnum = (b, i) => { const [v, n] = readVarint(b, i); return [Number(v), n]; };

const PAGE_TYPE = { 2: 'interior index', 5: 'interior table', 10: 'leaf index', 13: 'leaf table' };

export function openDatabase(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 100 || enc.decode(b.subarray(0, 15)) !== 'SQLite format 3') throw new SqliteError('Not an SQLite 3 database (the file does not start with "SQLite format 3")');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const rawSize = dv.getUint16(16);
  const pageSize = rawSize === 1 ? 65536 : rawSize;
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1))) throw new SqliteError(`Invalid page size ${rawSize}`);
  const reserved = b[20];
  const usable = pageSize - reserved;
  const headerPages = dv.getUint32(28);
  const filePages = Math.floor(b.length / pageSize);
  // The in-header size is only trusted when the "version-valid-for" number matches the change counter.
  const pageCount = headerPages && dv.getUint32(24) === dv.getUint32(92) ? Math.min(headerPages, filePages) : filePages;
  const encoding = { 1: 'UTF-8', 2: 'UTF-16le', 3: 'UTF-16be' }[dv.getUint32(56)] || 'UTF-8';
  const textDecoder = new TextDecoder(encoding.toLowerCase());
  const header = {
    pageSize, reserved, pageCount, fileBytes: b.length, encoding,
    writeVersion: b[18], readVersion: b[19], wal: b[18] === 2 || b[19] === 2,
    changeCounter: dv.getUint32(24), freelistTrunk: dv.getUint32(32), freelistCount: dv.getUint32(36),
    schemaCookie: dv.getUint32(40), schemaFormat: dv.getUint32(44), autoVacuum: dv.getUint32(52) !== 0,
    incrementalVacuum: dv.getUint32(64) !== 0, userVersion: dv.getInt32(60), applicationId: dv.getUint32(68),
    sqliteVersion: dv.getUint32(96),
  };
  const page = (n) => {
    if (n < 1 || n > pageCount) throw new SqliteError(`Page ${n} is outside the file (1–${pageCount})`);
    return b.subarray((n - 1) * pageSize, n * pageSize);
  };

  function parsePageHeader(n) {
    const p = page(n);
    const h = n === 1 ? 100 : 0;
    const type = p[h];
    if (!PAGE_TYPE[type]) throw new SqliteError(`Page ${n} is not a b-tree page (type byte ${type})`);
    const leaf = type === 10 || type === 13;
    const cells = (p[h + 3] << 8) | p[h + 4];
    const contentStart = ((p[h + 5] << 8) | p[h + 6]) || 65536;
    const hdrLen = leaf ? 8 : 12;
    const ptrs = [];
    for (let k = 0; k < cells; k++) ptrs.push((p[h + hdrLen + 2 * k] << 8) | p[h + hdrLen + 2 * k + 1]);
    return {
      n, p, h, type, kind: PAGE_TYPE[type], leaf, table: type === 5 || type === 13, cells, ptrs, hdrLen,
      firstFreeblock: (p[h + 1] << 8) | p[h + 2], contentStart, fragmented: p[h + 7],
      right: leaf ? 0 : ((p[h + 8] << 24) >>> 0) + ((p[h + 9] << 16) | (p[h + 10] << 8) | p[h + 11]),
    };
  }

  // Local payload size for a cell whose total payload is P (spec section 1.6).
  function localSize(P, table) {
    const X = table ? usable - 35 : Math.floor(((usable - 12) * 64) / 255) - 23;
    if (P <= X) return P;
    const M = Math.floor(((usable - 12) * 32) / 255) - 23;
    const K = M + ((P - M) % (usable - 4));
    return K <= X ? K : M;
  }

  // Assemble a payload, following its overflow chain; `onOverflow` sees every overflow page.
  function payload(p, at, P, table, onOverflow) {
    const local = localSize(P, table);
    if (local === P) return { data: p.subarray(at, at + P), end: at + P };
    const out = new Uint8Array(P);
    out.set(p.subarray(at, at + local));
    let next = new DataView(p.buffer, p.byteOffset + at + local, 4).getUint32(0);
    let filled = local, guard = 0;
    while (filled < P) {
      if (!next || ++guard > pageCount) throw new SqliteError('Broken overflow chain');
      onOverflow?.(next);
      const op = page(next);
      const take = Math.min(usable - 4, P - filled);
      out.set(op.subarray(4, 4 + take), filled);
      filled += take;
      next = new DataView(op.buffer, op.byteOffset, 4).getUint32(0);
    }
    return { data: out, end: at + local + 4 };
  }

  // `kinds`, when given, receives each value's storage class: null, int, real, text or blob.
  function decodeRecord(rec, kinds) {
    const [hsize, a] = vnum(rec, 0);
    const types = [];
    for (let i = a; i < hsize;) { const [t, n] = vnum(rec, i); types.push(t); i += n; }
    const vals = [];
    let at = hsize;
    const dvr = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
    for (const t of types) {
      kinds?.push(t === 0 ? 'null' : t === 7 ? 'real' : t <= 9 ? 'int' : t % 2 ? 'text' : 'blob');
      switch (t) {
        case 0: vals.push(null); break;
        case 1: vals.push(dvr.getInt8(at)); at += 1; break;
        case 2: vals.push(dvr.getInt16(at)); at += 2; break;
        case 3: vals.push((dvr.getInt8(at) << 16) | (rec[at + 1] << 8) | rec[at + 2]); at += 3; break;
        case 4: vals.push(dvr.getInt32(at)); at += 4; break;
        case 5: vals.push(Number((BigInt(dvr.getInt16(at)) << 32n) | BigInt(dvr.getUint32(at + 2)))); at += 6; break;
        case 6: { const v = dvr.getBigInt64(at); vals.push(v >= -(2n ** 53n) && v <= 2n ** 53n ? Number(v) : v); at += 8; break; }
        case 7: vals.push(dvr.getFloat64(at)); at += 8; break;
        case 8: vals.push(0); break;
        case 9: vals.push(1); break;
        default:
          if (t >= 12 && t % 2 === 0) { const len = (t - 12) / 2; vals.push(rec.slice(at, at + len)); at += len; }
          else if (t >= 13) { const len = (t - 13) / 2; vals.push(textDecoder.decode(rec.subarray(at, at + len))); at += len; }
          else throw new SqliteError(`Unknown serial type ${t}`);
      }
    }
    return vals;
  }

  // Visit a b-tree depth first. Calls visit(page) for every page and cell(kind, ...) for each leaf
  // entry in key order. `pagesOf` collects every page owned by the tree, overflow included.
  function walkTree(root, { onPage, onRow, onOverflow } = {}) {
    const seen = new Set();
    const go = (n, depth) => {
      if (seen.has(n)) throw new SqliteError(`B-tree loop at page ${n}`);
      if (depth > 64) throw new SqliteError('B-tree too deep');
      seen.add(n);
      const pg = parsePageHeader(n);
      onPage?.(pg);
      const { p } = pg;
      for (const off of pg.ptrs) {
        if (pg.type === 13) {
          let i = off;
          const [P, a] = vnum(p, i); i += a;
          const [rowid, c] = readVarint(p, i); i += c;
          const { data } = payload(p, i, P, true, onOverflow);
          onRow?.(Number(rowid), data);
        } else if (pg.type === 5) {
          go(new DataView(p.buffer, p.byteOffset + off, 4).getUint32(0), depth + 1);
        } else if (pg.type === 10) {
          let i = off;
          const [P, a] = vnum(p, i); i += a;
          // Outside the optional call: the overflow chain must be walked even with no onRow.
          const { data } = payload(p, i, P, false, onOverflow);
          onRow?.(null, data);
        } else {
          let i = off;
          go(new DataView(p.buffer, p.byteOffset + off, 4).getUint32(0), depth + 1);
          i += 4;
          const [P, a] = vnum(p, i); i += a;
          // Interior index cells hold a key too: it is an entry in its own right.
          const { data } = payload(p, i, P, false, onOverflow);
          onRow?.(null, data);
        }
      }
      if (!pg.leaf) go(pg.right, depth + 1);
    };
    go(root, 0);
  }

  function readTree(root, withRowid = true) {
    const rows = [];
    walkTree(root, { onRow: (rowid, data) => rows.push(withRowid && rowid !== null ? [rowid, decodeRecord(data)] : [null, decodeRecord(data)]) });
    return rows;
  }

  // ---------- schema ----------
  const schemaRows = readTree(1);
  const objects = schemaRows.map(([, v]) => ({ type: v[0], name: v[1], tblName: v[2], rootpage: v[3] || 0, sql: v[4] || '' }));
  for (const o of objects) {
    if (o.type === 'table') Object.assign(o, parseCreateTable(o.sql));
  }

  function tableRows(obj, { limit = Infinity } = {}) {
    if (!obj.rootpage) return { columns: obj.columns?.map((c) => c.name) || [], rows: [] };
    const cols = obj.columns || [];
    const out = [];
    const stop = {};
    try {
      walkTree(obj.rootpage, {
        onRow: (rowid, data) => {
          if (out.length >= limit) throw stop;
          const k0 = [];
          const vals = decodeRecord(data, k0);
          if (obj.withoutRowid) {
            // WITHOUT ROWID records store the primary key columns first, then the rest in order.
            const order = [...obj.pk, ...cols.map((_, i) => i).filter((i) => !obj.pk.includes(i))];
            const row = new Array(cols.length).fill(null), kinds = new Array(cols.length).fill('null');
            order.forEach((ci, k) => { if (k < vals.length) { row[ci] = vals[k]; kinds[ci] = k0[k]; } });
            out.push({ rowid: null, values: row, kinds });
          } else {
            const row = cols.map((c, i) => (i === obj.rowidAlias ? rowid : i < vals.length ? vals[i] : null));
            const kinds = cols.map((c, i) => (i === obj.rowidAlias ? 'int' : i < vals.length ? k0[i] : 'null'));
            if (!cols.length) { row.push(...vals); kinds.push(...k0); }
            out.push({ rowid, values: row, kinds });
          }
        },
      });
    } catch (e) { if (e !== stop) throw e; }
    return { columns: cols.map((c) => c.name), rows: out };
  }

  function indexRows(obj) { return readTree(obj.rootpage, false).map(([, v]) => v); }

  // ---------- page accounting ----------
  // Every page is owned by exactly one thing: a b-tree (table or index), an overflow chain of one,
  // the freelist, a pointer-map page, or the lock-byte page. Anything left over is reported as lost.
  function pageMap() {
    const owner = new Array(pageCount + 1).fill(null);
    const detail = new Array(pageCount + 1).fill(null);
    const claim = (n, who, info) => {
      if (n < 1 || n > pageCount) return;
      if (owner[n] && owner[n] !== who) detail[n] = { ...info, conflict: owner[n] };
      owner[n] = who;
      if (!detail[n] || !detail[n].conflict) detail[n] = info;
    };
    const trees = objects.filter((o) => o.rootpage > 0).map((o) => ({ name: o.name, type: o.type, root: o.rootpage }));
    trees.unshift({ name: 'sqlite_schema', type: 'table', root: 1 });
    for (const t of trees) {
      walkTree(t.root, {
        onPage: (pg) => claim(pg.n, t.name, { kind: pg.kind, cells: pg.cells, fill: Math.max(0, Math.min(1, 1 - freeBytes(pg) / usable)) }),
        onOverflow: (n) => claim(n, t.name, { kind: 'overflow' }),
      });
    }
    // Freelist: trunk pages list leaf pages.
    let trunk = header.freelistTrunk, guard = 0;
    while (trunk && guard++ < pageCount) {
      const p = page(trunk);
      const dvp = new DataView(p.buffer, p.byteOffset, p.byteLength);
      claim(trunk, '(free)', { kind: 'freelist trunk' });
      const count = dvp.getUint32(4);
      for (let k = 0; k < count && 8 + 4 * k + 4 <= pageSize; k++) claim(dvp.getUint32(8 + 4 * k), '(free)', { kind: 'freelist leaf' });
      trunk = dvp.getUint32(0);
    }
    // Pointer-map pages exist only with auto-vacuum: page 2, then every (usable/5 + 1) pages.
    if (header.autoVacuum) {
      const span = Math.floor(usable / 5) + 1;
      for (let n = 2; n <= pageCount; n += span) claim(n, '(pointer map)', { kind: 'pointer map' });
    }
    const lockPage = Math.floor(1073741824 / pageSize) + 1;
    if (lockPage <= pageCount) claim(lockPage, '(lock byte)', { kind: 'lock-byte page' });
    const lost = [];
    for (let n = 1; n <= pageCount; n++) if (!owner[n]) lost.push(n);
    return { owner, detail, lost };
  }

  function freeBytes(pg) {
    // Space between the end of the cell pointer array and the start of cell content, plus freeblocks.
    const { p, h } = pg;
    let free = pg.contentStart - (h + pg.hdrLen + 2 * pg.cells);
    let fb = pg.firstFreeblock, guard = 0;
    while (fb && guard++ < 10000 && fb + 4 <= p.length) { free += (p[fb + 2] << 8) | p[fb + 3]; fb = (p[fb] << 8) | p[fb + 1]; }
    return free + pg.fragmented;
  }

  function inspectPage(n) {
    try {
      const pg = parsePageHeader(n);
      const cells = pg.ptrs.map((off) => {
        let i = off, size = 0, rowid = null;
        if (pg.type === 13) { const [P, a] = vnum(pg.p, i); i += a; const [r, c] = readVarint(pg.p, i); i += c; rowid = Number(r); size = i - off + localSize(P, true) + (localSize(P, true) < P ? 4 : 0); }
        else if (pg.type === 5) { i += 4; const [r, c] = readVarint(pg.p, i); rowid = Number(r); size = 4 + c; }
        else { if (pg.type === 2) i += 4; const [P, a] = vnum(pg.p, i); i += a; size = i - off + localSize(P, false) + (localSize(P, false) < P ? 4 : 0); }
        return { off, size, rowid };
      });
      return { ...pg, p: undefined, cellsInfo: cells, free: freeBytes(pg), btree: true };
    } catch {
      return { n, btree: false };
    }
  }

  return { header, objects, page, tableRows, indexRows, pageMap, inspectPage, decodeRecord, localSize };
}

// ---------- CREATE TABLE parsing ----------

function tokenize(sql) {
  const toks = [];
  for (let i = 0; i < sql.length;) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? sql.length : e + 2; continue; }
    if (c === '"' || c === '`' || c === "'" || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1, s = '';
      while (j < sql.length) {
        if (sql[j] === close) { if (close !== ']' && sql[j + 1] === close) { s += close; j += 2; continue; } break; }
        s += sql[j++];
      }
      toks.push({ t: c === "'" ? 'str' : 'id', v: s, q: true });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_0-9]/.test(c)) { const m = /^[A-Za-z_0-9$]+/.exec(sql.slice(i))[0]; toks.push({ t: 'id', v: m }); i += m.length; continue; }
    toks.push({ t: c, v: c });
    i++;
  }
  return toks;
}

const TABLE_CONSTRAINT = new Set(['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN']);

export function parseCreateTable(sql) {
  const toks = tokenize(sql);
  const open = toks.findIndex((t) => t.t === '(');
  const out = { columns: [], rowidAlias: -1, withoutRowid: false, pk: [] };
  if (open < 0) return out; // CREATE TABLE ... AS SELECT, virtual tables
  // Split the parenthesised list on top-level commas.
  const parts = [];
  let depth = 0, cur = [], k = open + 1;
  for (; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === '(') depth++;
    if (t.t === ')') { if (depth === 0) break; depth--; }
    if (t.t === ',' && depth === 0) { parts.push(cur); cur = []; continue; }
    cur.push(t);
  }
  parts.push(cur);
  const tail = toks.slice(k + 1).map((t) => t.v.toUpperCase());
  out.withoutRowid = tail.some((v, i) => v === 'WITHOUT' && tail[i + 1] === 'ROWID');
  let tablePk = null;
  for (const p of parts) {
    if (!p.length) continue;
    const first = p[0].q ? '' : p[0].v.toUpperCase();
    if (TABLE_CONSTRAINT.has(first)) {
      const up = p.map((t) => (t.q ? t.v : t.v.toUpperCase()));
      const at = up.indexOf('PRIMARY');
      if (at >= 0 && up[at + 1] === 'KEY') {
        const lp = p.findIndex((t, i) => i > at && t.t === '(');
        const names = [];
        for (let i = lp + 1; i < p.length && p[i].t !== ')'; i++) if (p[i].t === 'id' && !['ASC', 'DESC', 'COLLATE'].includes(p[i].v.toUpperCase()) && p[i - 1]?.v?.toUpperCase() !== 'COLLATE') names.push(p[i].v);
        tablePk = names;
      }
      continue;
    }
    const name = p[0].v;
    const rest = p.slice(1);
    const typeToks = [];
    for (const t of rest) {
      if (t.t !== 'id' || ['CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK', 'DEFAULT', 'COLLATE', 'REFERENCES', 'GENERATED', 'AS'].includes(t.v.toUpperCase())) break;
      typeToks.push(t.v);
    }
    const up = rest.map((t) => (t.q ? '' : t.v.toUpperCase()));
    const pkAt = up.findIndex((v, i) => v === 'PRIMARY' && up[i + 1] === 'KEY');
    const generated = up.includes('GENERATED') || (up.includes('AS') && rest[up.indexOf('AS') + 1]?.t === '(');
    out.columns.push({ name, type: typeToks.join(' '), pk: pkAt >= 0, pkDesc: pkAt >= 0 && up[pkAt + 2] === 'DESC', generated });
  }
  const pkCols = tablePk ? tablePk.map((n) => out.columns.findIndex((c) => c.name.toLowerCase() === n.toLowerCase())).filter((i) => i >= 0) : out.columns.map((c, i) => (c.pk ? i : -1)).filter((i) => i >= 0);
  out.pk = pkCols;
  // INTEGER PRIMARY KEY (one column, exact type, not DESC) is an alias for the rowid.
  if (!out.withoutRowid && pkCols.length === 1) {
    const c = out.columns[pkCols[0]];
    if (c.type.toUpperCase() === 'INTEGER' && !(c.pk && c.pkDesc)) out.rowidAlias = pkCols[0];
  }
  // Generated VIRTUAL columns are not stored in the record.
  return out;
}
