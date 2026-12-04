// slate: the UI. A database is read fully into memory once; everything after that is local.

import { openDatabase, SqliteError } from './src/sqlite.js';

const $ = (q) => document.querySelector(q);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const num = (n) => n.toLocaleString('en-US');
function toast(msg, bad = false) {
  const t = h('div', { class: `toast${bad ? ' bad' : ''}`, role: bad ? 'alert' : 'status', text: msg });
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 4000);
}

let db = null, fileName = '', map = null, colors = new Map(), stats = new Map();
const S = { obj: null, tab: 'data', sort: null, filter: '', sel: null, page: 1 };

// ---------- loading ----------
async function load(bytes, name) {
  try {
    db = openDatabase(new Uint8Array(bytes));
  } catch (e) {
    toast(e instanceof SqliteError ? e.message : `Could not read ${name}: ${e.message}`, true);
    return;
  }
  fileName = name;
  try { map = db.pageMap(); } catch (e) { map = null; toast(`Page map unavailable: ${e.message}`, true); }
  // Rows per object and pages per object, from one pass over the page map.
  stats = new Map();
  if (map) {
    for (let n = 1; n < map.owner.length; n++) {
      const o = map.owner[n], d = map.detail[n];
      if (!o) continue;
      const s = stats.get(o) || { pages: 0, overflow: 0, rows: 0 };
      s.pages++;
      if (d?.kind === 'overflow') s.overflow++;
      if (d?.kind === 'leaf table' || d?.kind === 'leaf index' || d?.kind === 'interior index') s.rows += d.cells;
      stats.set(o, s);
    }
  }
  const ranked = [...stats.entries()].filter(([o]) => !o.startsWith('(')).sort((a, b) => b[1].pages - a[1].pages).map(([o]) => o);
  colors = new Map(ranked.slice(0, 8).map((o, i) => [o, `var(--s${i + 1})`]));
  const first = db.objects.find((o) => o.type === 'table' && !o.name.startsWith('sqlite_')) || db.objects[0];
  Object.assign(S, { obj: first?.name ?? null, tab: first ? 'data' : 'pages', sort: null, filter: '', sel: null, page: 1 });
  $('#file-label').textContent = `${name} · ${fmtBytes(db.header.fileBytes)}`;
  if (db.header.wal) toast('This database uses WAL mode. Changes still in the -wal file are not shown until it is checkpointed.');
  render();
}

async function loadDemo() {
  const r = await fetch('samples/demo.db');
  if (!r.ok) return toast('The demo database could not be loaded.', true);
  load(await r.arrayBuffer(), 'bookshop-demo.db');
}

$('#btn-open').onclick = () => $('#file-input').click();
$('#file-input').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) load(await f.arrayBuffer(), f.name); };
let dragDepth = 0;
document.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files') && dragDepth++ === 0) document.body.append(h('div', { class: 'drop-hint', id: 'drop', text: 'Drop the database to open it' })); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop')?.remove(); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => { e.preventDefault(); dragDepth = 0; $('#drop')?.remove(); const f = e.dataTransfer.files[0]; if (f) load(await f.arrayBuffer(), f.name); });
$('#btn-theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('slate.theme', next); } catch { /* private mode */ }
};

// ---------- rendering ----------
function render() {
  renderSide();
  const main = $('#main');
  if (!db) return main.replaceChildren(welcome());
  const tabs = [['data', 'Data'], ['schema', 'Schema'], ['pages', 'Pages'], ['file', 'File']];
  const bar = h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label]) => h('button', { class: 'tab', role: 'tab', 'aria-selected': String(S.tab === id), onclick: () => { S.tab = id; render(); } }, label)));
  const view = h('div', { class: 'view' });
  main.replaceChildren(bar, view);
  ({ data: dataView, schema: schemaView, pages: pagesView, file: fileView })[S.tab](view);
}

function welcome() {
  const preview = h('div', { class: 'preview', 'aria-hidden': 'true' });
  const pal = ['var(--s1)', 'var(--s1)', 'var(--s3)', 'var(--s2)', 'var(--s1)', 'var(--s4)', 'var(--s3)', 'var(--s5)'];
  for (let i = 0; i < 128; i++) preview.append(h('i', { style: { background: i % 23 === 7 ? 'transparent' : pal[(i * 7 + (i >> 3)) % pal.length], opacity: i % 5 === 3 ? '0.5' : '1', boxShadow: i % 23 === 7 ? 'inset 0 0 0 1px var(--text-3)' : '' } }));
  return h('div', { class: 'welcome' },
    h('div', {},
      h('h1', { text: 'See inside an SQLite database' }),
      h('p', { text: 'Open a .db, .sqlite or app data file to browse every table, view blobs and images, and see how each page of the file is used.' }),
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => $('#file-input').click() }, 'Open database'), h('button', { onclick: loadDemo }, 'Try the demo bookshop')),
      h('p', { class: 'note', text: 'The file never leaves this tab. slate reads the format itself: no server, no upload.' })),
    preview);
}

function renderSide() {
  const side = $('#side');
  if (!db) return side.replaceChildren(h('p', { class: 'group-label', text: 'No database open' }));
  const groups = [['table', 'Tables'], ['view', 'Views'], ['index', 'Indexes'], ['trigger', 'Triggers']];
  side.replaceChildren(...groups.flatMap(([type, label]) => {
    const objs = db.objects.filter((o) => o.type === type);
    if (!objs.length) return [];
    return [h('div', { class: 'group-label', text: label }), ...objs.map((o) => h('button', {
      class: 'obj', 'aria-current': String(S.obj === o.name), title: o.name,
      onclick: () => { Object.assign(S, { obj: o.name, sort: null, filter: '', sel: null }); if (S.tab !== 'data' && S.tab !== 'schema') S.tab = 'data'; render(); },
    }, h('span', { class: 'sw', style: { background: colors.get(o.name) || 'var(--other)', opacity: o.rootpage ? 1 : 0.3 } }), h('span', { class: 'nm', text: o.name }),
    h('span', { class: 'ct', text: stats.get(o.name) ? num(stats.get(o.name).rows) : '' })))];
  }));
}

// ---------- data ----------
const isImage = (b) => (b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b[0] === 0x47 && b[1] === 0x49 ? 'image/gif' : b[0] === 0x52 && b[8] === 0x57 ? 'image/webp' : null);
function show(v, kind) {
  if (v === null) return kind === 'virtual' ? 'computed' : 'null';
  if (v instanceof Uint8Array) return `${isImage(v)?.split('/')[1].toUpperCase() || 'BLOB'} · ${fmtBytes(v.length)}`;
  if (kind === 'real' && Number.isInteger(v)) return `${v}.0`;
  if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 300)}…` : v.replace(/\n/g, ' ↵ ');
  return String(v);
}

function objectRows(o) {
  if (o.type === 'table') return db.tableRows(o);
  if (o.type === 'index' && o.rootpage) {
    const m = /\(([^)]*)\)\s*(WHERE|$)/i.exec(o.sql || '');
    const cols = m ? m[1].split(',').map((s) => s.trim().split(/\s+/)[0].replace(/^["`[]|["`\]]$/g, '')) : [];
    const rows = db.indexRows(o);
    const width = rows[0]?.length || cols.length;
    const columns = Array.from({ length: width }, (_, i) => cols[i] || (i === width - 1 ? 'rowid' : `key ${i + 1}`));
    return { columns, rows: rows.map((v) => ({ rowid: null, values: v, kinds: v.map((x) => (x === null ? 'null' : x instanceof Uint8Array ? 'blob' : typeof x === 'string' ? 'text' : Number.isInteger(x) ? 'int' : 'real')) })) };
  }
  return null;
}

let cache = { key: null, data: null };
function dataView(view) {
  const o = db.objects.find((x) => x.name === S.obj);
  if (!o) return view.append(h('div', { class: 'empty', text: 'Pick a table on the left.' }));
  if (o.type === 'view' || o.type === 'trigger') {
    return view.append(h('div', { class: 'pad' }, h('p', { class: 'h1', text: o.name }),
      h('p', { class: 'sub', text: o.type === 'view' ? 'A view is a saved query, so it has no stored rows of its own. slate reads stored data and does not run SQL.' : 'A trigger is code that runs on changes; it stores no rows.' }),
      sqlBlock(o.sql)));
  }
  if (!o.rootpage) return view.append(h('div', { class: 'empty', text: `${o.name} has no stored data (a virtual table or one created without a b-tree).` }));
  if (cache.key !== o.name) {
    try { cache = { key: o.name, data: objectRows(o) }; } catch (e) { return view.append(h('div', { class: 'empty', text: `Could not read ${o.name}: ${e.message}` })); }
  }
  const { columns, rows } = cache.data;
  const showRowid = o.type === 'table' && !o.withoutRowid && o.rowidAlias < 0;
  const q = S.filter.toLowerCase();
  let list = q ? rows.filter((r) => r.values.some((v) => (typeof v === 'string' || typeof v === 'number') && String(v).toLowerCase().includes(q))) : rows.slice();
  if (S.sort) {
    const { col, dir } = S.sort;
    const key = (r) => (col < 0 ? r.rowid : r.values[col]);
    const rank = (v) => (v === null ? 0 : typeof v === 'number' || typeof v === 'bigint' ? 1 : typeof v === 'string' ? 2 : 3);
    list.sort((a, b) => {
      const x = key(a), y = key(b), rx = rank(x), ry = rank(y);
      if (rx !== ry) return (rx - ry) * dir;
      if (rx === 1) return (x < y ? -1 : x > y ? 1 : 0) * dir;
      if (rx === 2) return x.localeCompare(y) * dir;
      return 0;
    });
  }
  // Column widths from the header and a sample of values.
  const sample = rows.slice(0, 200);
  const widths = columns.map((c, i) => Math.max(72, Math.min(360, 20 + 7.6 * Math.max(c.length + 6, ...sample.map((r) => show(r.values[i], r.kinds[i]).length)))));
  const ridW = showRowid ? 72 : 0;
  const total = widths.reduce((a, b) => a + b, ridW);
  const typeOf = (i) => (o.columns?.[i]?.type || '').toLowerCase();

  const search = h('input', { type: 'search', placeholder: 'Filter rows', value: S.filter, 'aria-label': 'Filter rows', oninput: (e) => { S.filter = e.target.value; S.sel = null; refresh(); } });
  const count = h('span', { class: 'count' });
  const toolbar = h('div', { class: 'toolbar' }, search, count, h('div', { class: 'grow' }),
    h('button', { class: 'small', onclick: () => exportRows('csv', o, columns, list) }, 'Export CSV'),
    h('button', { class: 'small', onclick: () => exportRows('json', o, columns, list) }, 'Export JSON'));
  const grid = h('div', { class: 'grid', tabindex: '0', 'aria-label': `Rows of ${o.name}` });
  const header = h('div', { class: 'hrow', style: { width: `${total}px` } },
    showRowid ? h('div', { class: 'hcell', style: { width: `${ridW}px` }, onclick: () => sortBy(-1) }, 'rowid', sortMark(-1)) : null,
    columns.map((c, i) => h('div', { class: 'hcell', style: { width: `${widths[i]}px` }, title: `${c}${typeOf(i) ? ` (${typeOf(i)})` : ''}`, onclick: () => sortBy(i) }, c, h('span', { class: 'ty', text: typeOf(i) }), sortMark(i))));
  const body = h('div', { class: 'rows' });
  grid.append(header, body);
  const detail = h('aside', { class: 'detail', 'aria-label': 'Value detail' });
  const wrap = h('div', { class: 'data' }, h('div', { class: 'data-main' }, toolbar, grid), detail);
  view.append(wrap);
  view.style.overflow = 'hidden';

  const ROW = 30;
  function paint() {
    const top = grid.scrollTop, hgt = grid.clientHeight;
    const a = Math.max(0, Math.floor(top / ROW) - 10), b = Math.min(list.length, Math.ceil((top + hgt) / ROW) + 10);
    const frag = [];
    for (let k = a; k < b; k++) {
      const r = list[k];
      frag.push(h('div', { class: 'row', style: { top: `${k * ROW}px`, width: `${total}px` } },
        showRowid ? h('div', { class: 'cell rid', style: { width: `${ridW}px` }, text: String(r.rowid) }) : null,
        r.values.map((v, i) => h('div', {
          class: `cell${v === null ? ' null' : v instanceof Uint8Array ? ' blob' : ''}${typeof v === 'number' || typeof v === 'bigint' ? ' num' : ''}${S.sel && S.sel.r === r && S.sel.c === i ? ' sel' : ''}`,
          style: { width: `${widths[i]}px` }, onclick: () => { S.sel = { r, c: i }; paint(); renderDetail(); },
        }, show(v, r.kinds[i])))));
    }
    body.replaceChildren(...frag);
  }
  function refresh() {
    const q2 = S.filter.toLowerCase();
    list = q2 ? rows.filter((r) => r.values.some((v) => (typeof v === 'string' || typeof v === 'number') && String(v).toLowerCase().includes(q2))) : rows.slice();
    count.textContent = q2 ? `${num(list.length)} of ${num(rows.length)} rows` : `${num(rows.length)} ${rows.length === 1 ? 'row' : 'rows'}`;
    body.style.height = `${list.length * ROW}px`;
    paint();
  }
  function sortBy(col) {
    S.sort = S.sort?.col === col ? (S.sort.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 };
    render();
  }
  function sortMark(col) { return S.sort?.col === col ? (S.sort.dir === 1 ? ' ↑' : ' ↓') : ''; }
  function renderDetail() {
    if (!S.sel) return detail.replaceChildren(h('p', { class: 'k', text: 'Click a cell to see its full value.' }));
    const { r, c } = S.sel;
    const v = r.values[c], kind = r.kinds[c];
    const parts = [h('p', { class: 'k', text: `${columns[c]} · ${kind}${r.rowid !== null ? ` · rowid ${r.rowid}` : ''}` })];
    if (v instanceof Uint8Array) {
      const mime = isImage(v);
      if (mime) parts.push(h('img', { src: URL.createObjectURL(new Blob([v], { type: mime })), alt: `${columns[c]} image` }));
      parts.push(h('p', { class: 'k', text: `${fmtBytes(v.length)}${mime ? ` · ${mime}` : ''}` }), h('pre', { text: hexDump(v.subarray(0, 512)) + (v.length > 512 ? '\n…' : '') }),
        h('button', { class: 'small', onclick: () => download(`${columns[c]}-${r.rowid ?? 'value'}.${mime ? mime.split('/')[1] : 'bin'}`, v, mime || 'application/octet-stream') }, 'Download'));
    } else if (kind === 'virtual') {
      parts.push(h('p', { text: 'A VIRTUAL generated column is not stored in the file. SQLite computes it from the other columns each time it is read.' }));
    } else {
      let text = v === null ? 'null' : String(v);
      if (typeof v === 'string' && /^\s*[[{]/.test(v)) { try { text = JSON.stringify(JSON.parse(v), null, 2); parts.push(h('p', { class: 'k', text: 'JSON' })); } catch { /* not JSON */ } }
      if (typeof v === 'string') parts.push(h('p', { class: 'k', text: `${num(v.length)} characters` }));
      parts.push(h('pre', { text }));
    }
    detail.replaceChildren(...parts);
  }
  grid.addEventListener('scroll', paint, { passive: true });
  new ResizeObserver(paint).observe(grid);
  refresh();
  renderDetail();
}

function hexDump(b, base = 0) {
  const lines = [];
  for (let i = 0; i < b.length; i += 16) {
    const s = b.subarray(i, i + 16);
    lines.push(`${(base + i).toString(16).padStart(6, '0')}  ${[...s].map((x) => x.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${[...s].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '.')).join('')}`);
  }
  return lines.join('\n');
}
function download(name, data, type) {
  const a = h('a', { href: URL.createObjectURL(new Blob([data], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportRows(kind, o, columns, list) {
  const plain = (v) => (v instanceof Uint8Array ? Array.from(v, (x) => x.toString(16).padStart(2, '0')).join('') : typeof v === 'bigint' ? String(v) : v);
  if (kind === 'json') return download(`${o.name}.json`, JSON.stringify(list.map((r) => Object.fromEntries(columns.map((c, i) => [c, plain(r.values[i])]))), null, 2), 'application/json');
  const cell = (v) => { const s = v === null ? '' : String(plain(v)); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  download(`${o.name}.csv`, [columns.map(cell).join(','), ...list.map((r) => r.values.map(cell).join(','))].join('\r\n'), 'text/csv');
}

// ---------- schema ----------
const KW = /\b(CREATE|TABLE|INDEX|UNIQUE|VIEW|TRIGGER|AS|SELECT|FROM|WHERE|ORDER|BY|DESC|ASC|PRIMARY|KEY|NOT|NULL|DEFAULT|REFERENCES|WITHOUT|ROWID|INTEGER|TEXT|REAL|BLOB|ON|AFTER|BEFORE|INSERT|UPDATE|DELETE|BEGIN|END|IF|EXISTS|CHECK|FOREIGN|AND|OR)\b/gi;
function sqlBlock(sql) {
  const pre = h('pre', { class: 'sql' });
  let last = 0;
  const re = new RegExp(`${KW.source}|'(?:[^']|'')*'`, 'gi');
  for (const m of sql.matchAll(re)) {
    pre.append(sql.slice(last, m.index), h('span', { class: m[0][0] === "'" ? 'str' : 'kw', text: m[0] }));
    last = m.index + m[0].length;
  }
  pre.append(sql.slice(last));
  return pre;
}
function schemaView(view) {
  view.append(h('div', { class: 'pad' }, h('p', { class: 'h1', text: 'Schema' }), h('p', { class: 'sub', text: `${db.objects.length} objects, stored in the sqlite_schema table on page 1.` }),
    db.objects.filter((o) => o.sql).map((o) => [h('p', { class: 'sql-name', text: `${o.type} ${o.name}${o.rootpage ? ` · root page ${o.rootpage}` : ''}` }), sqlBlock(o.sql)])));
}

// ---------- pages ----------
function pageColor(owner) { return colors.get(owner) || 'var(--other)'; }
function pagesView(view) {
  const { header } = db;
  if (!map) return view.append(h('div', { class: 'empty', text: 'This file could not be mapped page by page.' }));
  const counts = { free: 0, overflow: 0 };
  for (let n = 1; n <= header.pageCount; n++) { if (map.owner[n] === '(free)') counts.free++; if (map.detail[n]?.kind === 'overflow') counts.overflow++; }
  const facts = h('div', { class: 'facts' }, [[num(header.pageCount), 'pages'], [fmtBytes(header.pageSize), 'page size'], [num(counts.overflow), 'overflow pages'], [num(counts.free), 'free pages'], [`${(100 * counts.free / header.pageCount).toFixed(1)}%`, 'reclaimable by VACUUM']]
    .map(([v, l]) => h('div', { class: 'fact' }, h('div', { class: 'v', text: v }), h('div', { class: 'l', text: l }))));
  const grid = h('div', { class: 'map', role: 'grid', 'aria-label': 'Pages of the file in order' });
  const cells = [];
  for (let n = 1; n <= header.pageCount; n++) {
    const o = map.owner[n], d = map.detail[n];
    const cls = o === '(free)' ? 'free' : o?.startsWith('(') ? 'sys' : d?.kind === 'overflow' ? 'ovf' : '';
    const el = h('i', { class: `${cls}${n === S.page ? ' on' : ''}`, style: { background: o ? pageColor(o) : 'var(--s8)' }, 'data-n': String(n) });
    cells.push(el);
  }
  grid.append(...cells);
  const tip = $('#tip');
  grid.addEventListener('mousemove', (e) => {
    const n = +e.target.dataset?.n;
    if (!n) { tip.hidden = true; return; }
    const o = map.owner[n], d = map.detail[n];
    tip.textContent = `Page ${n} · ${o || 'unaccounted'}${d ? ` · ${d.kind}` : ''}${d?.cells != null ? ` · ${d.cells} cells · ${Math.round(d.fill * 100)}% full` : ''}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(innerWidth - 330, e.clientX + 14)}px`;
    tip.style.top = `${e.clientY + 14}px`;
  });
  grid.addEventListener('mouseleave', () => { tip.hidden = true; });
  grid.addEventListener('click', (e) => { const n = +e.target.dataset?.n; if (n) { S.page = n; tip.hidden = true; render(); } });
  const owners = [...stats.entries()].sort((a, b) => b[1].pages - a[1].pages);
  const legend = h('div', { class: 'legend' }, owners.map(([o, s]) => h('div', { class: 'li', title: `Select ${o}`, onclick: () => { const obj = db.objects.find((x) => x.name === o); if (obj) { S.obj = o; S.tab = 'data'; render(); } } },
    h('span', { class: 'sw', style: o === '(free)' ? { boxShadow: 'inset 0 0 0 1px var(--text-3)' } : { background: o.startsWith('(') ? 'var(--panel-3)' : pageColor(o) } }),
    h('span', { text: o }), h('span', { class: 'ct', text: `${num(s.pages)}${s.overflow ? ` · ${num(s.overflow)} overflow` : ''}` }),
    h('span', { class: 'bar' }, h('i', { style: { width: `${(100 * s.pages) / header.pageCount}%`, background: o.startsWith('(') ? 'var(--text-3)' : pageColor(o) } })))));
  view.append(h('div', { class: 'pad' },
    h('p', { class: 'h1', text: 'Pages' }),
    h('p', { class: 'sub', text: 'Every page of the file, in order. Colour shows which table or index owns it; faded squares are overflow pages holding the tail of long values, outlined squares are free.' }),
    facts,
    h('div', { class: 'pages-layout' }, grid, legend),
    inspector(S.page)));
  if (map.lost.length) toast(`${map.lost.length} pages are not reachable from any table, index or the freelist.`, true);
}

function inspector(n) {
  const info = db.inspectPage(n);
  const o = map.owner[n] || 'unaccounted', d = map.detail[n];
  const bytes = db.page(n);
  const head = h('div', { class: 'head' }, h('span', { class: 'h1', text: `Page ${n}` }), h('span', { class: 'muted', text: `${o} · ${d?.kind || 'unknown'}` }),
    h('div', { class: 'grow' }),
    h('button', { class: 'small', disabled: n <= 1, onclick: () => { S.page = n - 1; render(); } }, 'Previous'),
    h('button', { class: 'small', disabled: n >= db.header.pageCount, onclick: () => { S.page = n + 1; render(); } }, 'Next'));
  const kv = [];
  const regions = new Array(bytes.length).fill('');
  if (info.btree && d?.kind !== 'overflow' && o !== '(free)') {
    kv.push(['Type', info.kind], ['Cells', num(info.cells)], ['Free bytes', num(info.free)], ['Content starts at', String(info.contentStart)], ['Fragmented bytes', String(info.fragmented)]);
    if (!info.leaf) kv.push(['Right-most child', `page ${info.right}`]);
    if (n === 1) for (let i = 0; i < 100; i++) regions[i] = 'rh';
    for (let i = info.h; i < info.h + info.hdrLen; i++) regions[i] = 'rh';
    for (let i = info.h + info.hdrLen; i < info.h + info.hdrLen + 2 * info.cells; i++) regions[i] = 'rp';
    for (let i = info.h + info.hdrLen + 2 * info.cells; i < info.contentStart && i < bytes.length; i++) regions[i] = 'ru';
    [...info.cellsInfo].sort((a, b) => a.off - b.off).forEach((c, k) => { for (let i = c.off; i < c.off + c.size && i < bytes.length; i++) regions[i] = k % 2 ? 'rb' : 'ra'; });
  } else if (d?.kind === 'overflow') {
    kv.push(['Next overflow page', String(new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) || 'none (last)')]);
    for (let i = 0; i < 4; i++) regions[i] = 'rh';
  } else if (o === '(free)') {
    kv.push(['Contents', 'Unused. VACUUM would remove this page.']);
  }
  const hex = h('div', { class: 'hex', 'aria-label': `Bytes of page ${n}` });
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i += 16) {
    const line = [h('span', { class: 'off', text: `${(i).toString(16).padStart(5, '0')}  ` })];
    for (let j = i; j < i + 16; j++) line.push(h('span', { class: regions[j] || '', text: bytes[j].toString(16).padStart(2, '0') }), j < i + 15 ? ' ' : '');
    line.push('  ', [...bytes.subarray(i, i + 16)].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '·')).join(''), '\n');
    hex.append(...line);
  }
  if (limit < bytes.length) hex.append(h('span', { class: 'off', text: `… ${num(bytes.length - limit)} more bytes` }));
  return h('div', { class: 'inspector' }, head,
    h('dl', { class: 'kv' }, kv.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
    info.btree && d?.kind !== 'overflow' && o !== '(free)' ? h('div', { class: 'hex-legend' }, [['rh', 'Header'], ['rp', 'Cell pointers'], ['ra', 'Cells (alternating)'], ['ru', 'Unallocated']].map(([c, l]) => h('span', {}, h('i', { class: c, style: { background: `var(--r-${{ rh: 'head', rp: 'ptr', ra: 'cell-a', ru: 'none' }[c]})`, boxShadow: c === 'ru' ? 'inset 0 0 0 1px var(--line-2)' : '' } }), l))) : null,
    hex);
}

// ---------- file ----------
function fileView(view) {
  const x = db.header;
  const rows = [['File', fileName], ['Size', `${fmtBytes(x.fileBytes)} (${num(x.fileBytes)} bytes)`], ['Page size', `${num(x.pageSize)} bytes`], ['Pages', num(x.pageCount)],
    ['Reserved bytes per page', String(x.reserved)], ['Text encoding', x.encoding], ['Journal mode', x.wal ? 'WAL' : 'rollback journal'],
    ['Auto-vacuum', x.autoVacuum ? (x.incrementalVacuum ? 'incremental' : 'full') : 'off'], ['Free pages', num(x.freelistCount)],
    ['Schema format', String(x.schemaFormat)], ['Schema cookie', String(x.schemaCookie)], ['Change counter', num(x.changeCounter)],
    ['User version', String(x.userVersion)], ['Application id', x.applicationId ? `0x${x.applicationId.toString(16)}` : '0'],
    ['Written by SQLite', `${Math.floor(x.sqliteVersion / 1e6)}.${Math.floor(x.sqliteVersion / 1e3) % 1000}.${x.sqliteVersion % 1000}`]];
  view.append(h('div', { class: 'pad' }, h('p', { class: 'h1', text: 'File header' }), h('p', { class: 'sub', text: 'The first 100 bytes of the file describe how the rest is laid out.' }),
    h('dl', { class: 'kv', style: { fontSize: '13px', gap: '6px 24px' } }, rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]))));
}

// ---------- start ----------
try { const t = localStorage.getItem('slate.theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* private mode */ }
render();
if (new URLSearchParams(location.search).has('demo')) loadDemo();
