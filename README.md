# slate

See inside an SQLite database in the browser. slate reads the file format itself, so there is no server, no upload and no SQL engine.
- Browse every table, index, view and trigger.
- Look at blobs as images or hex.
- See a map of every page in the file and what it holds.

**Live:** https://benbees27.github.io/slate/ (add `?demo` to open the sample bookshop database).

No install, no dependencies, no build step: plain HTML, CSS and JavaScript modules.

## Run it

```
npm start
```

Then open http://127.0.0.1:8799 (any static file server works).

```
npm test
```

The tests need Python 3. They use its built-in `sqlite3` module to write the databases slate is checked against.

## What it does

- **Data:** a virtual grid that only draws the rows on screen, so big tables scroll smoothly, with filter and sort. Click a row for the detail panel:
  - images stored as blobs (PNG, JPEG, GIF, WebP) are previewed;
  - any other blob gets a hex view;
  - each value's storage class (integer, real, text, blob, null) is shown.

  Export a table as CSV or JSON.
- **Schema:** the `CREATE` statement of every object, syntax-highlighted.
- **Pages:** one square per page of the file, coloured by its owner: a table, an index, the freelist, a pointer-map page or the lock-byte page. Pages no b-tree reaches are flagged. Click a page to see its bytes, with the header, cell pointers, cells and free space marked in colour.
- **File:** the 100-byte header in plain words: page size, encoding, auto-vacuum, schema format and write version.
- Light and dark themes.

## How it works

`src/sqlite.js` (about 370 lines) implements the [database file format](https://www.sqlite.org/fileformat2.html):

- **B-trees:** walks table and index b-trees (interior and leaf, all four page types) and follows overflow chains. It uses the format's exact local-payload formulas for table and index cells.
- **Records:** decodes varints and every serial type, including 64-bit integers beyond 2^53. It reads text as UTF-8, UTF-16le or UTF-16be, whichever the header says.
- **Rows:** maps `INTEGER PRIMARY KEY` columns to the rowid and reads `WITHOUT ROWID` tables from their primary-key b-trees.
- **Page accounting:** reads freelist trunk and leaf pages, pointer-map pages (auto-vacuum) and the lock-byte page, so every page in the file is accounted for.

## Tests

3 tests, all passing (about 8 seconds):

- **Against the real engine:** Python's `sqlite3` writes 7 random databases, with page sizes 512 to 65,536, UTF-8 and both UTF-16 byte orders, and auto-vacuum on and off. They contain huge text and blobs that overflow, 64-bit integers, extreme reals, NULLs, `WITHOUT ROWID` tables, VIRTUAL and STORED generated columns, and deleted rows.
  - Every row slate reads must equal what SQLite wrote, value for value and storage class for storage class.
  - Index entry counts must match.
  - Every page must have exactly one owner, and the free pages must equal `PRAGMA freelist_count`.
- **Units:** varint decoding and `CREATE TABLE` parsing.
- **Rejection:** files that aren't SQLite databases are rejected with a clear message.

The demo database (`samples/demo.db`, 1.1 MB, 271 pages) is built by `scripts/make_demo.py`. It has authors, books, cover images, a `WITHOUT ROWID` stock table, orders with a deleted range (so the freelist has pages), two indexes, a view and a trigger.

## Limits

- slate reads; it doesn't run SQL. Views and triggers are shown as their SQL, and views aren't evaluated.
- VIRTUAL generated columns are not stored in the file, so they show as "computed" rather than a value. STORED generated columns are read like any other column.
- Changes still sitting in a `-wal` file are not read. Only what has been checkpointed into the main file appears.
- Encrypted databases (SQLCipher and similar) can't be read.
