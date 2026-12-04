"""Build a random SQLite database with Python's sqlite3 and dump its contents as JSON, so the
JavaScript reader can be checked value for value against the real engine.

Usage: python make_db.py <out.db> <seed> <page_size> <encoding> <autovacuum 0|1>
Prints JSON: {"tables": {name: {"columns": [...], "rows": [[...], ...]}}, "page_count": N}
Blobs are {"blob": hex}, floats {"real": repr}, ints {"int": str} when beyond 2**53.
"""
import json, os, random, sqlite3, sys

out, seed, page_size, encoding, autovac = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5] == "1"
rng = random.Random(seed)
if os.path.exists(out):
    os.remove(out)
con = sqlite3.connect(out)
con.execute(f"PRAGMA page_size={page_size}")
con.execute(f"PRAGMA encoding='{encoding}'")
if autovac:
    con.execute("PRAGMA auto_vacuum=FULL")

def rand_value(kind):
    r = rng.random()
    if r < 0.08:
        return None
    if kind == "int":
        return rng.choice([0, 1, -1, 127, -128, 300, -40000, 8_000_000, -2_000_000_000, 2**40 + 7, -(2**47), 2**62 + 11, -(2**63)]) if rng.random() < 0.5 else rng.randint(-10**6, 10**6)
    if kind == "real":
        return rng.choice([0.5, -1e300, 3.141592653589793, 1e-310, rng.uniform(-1e6, 1e6)])
    if kind == "text":
        n = rng.choice([0, 1, 5, 40, 300, 3000, 20000])
        alphabet = "abcxyz ÄéßΩж中文😀\n\t"
        return "".join(rng.choice(alphabet) for _ in range(n))
    if kind == "blob":
        return bytes(rng.randrange(256) for _ in range(rng.choice([0, 3, 100, 5000])))
    return rand_value(rng.choice(["int", "real", "text", "blob"]))

con.execute("CREATE TABLE plain (id INTEGER PRIMARY KEY, name TEXT, score REAL, data BLOB, anything)")
con.execute('CREATE TABLE "odd ""name""" (a INT, b TEXT, c, PRIMARY KEY (b, a)) WITHOUT ROWID')
con.execute("CREATE TABLE notes (body TEXT, n INTEGER)")
con.execute("CREATE INDEX notes_n ON notes(n, body)")
con.execute("CREATE VIEW v_plain AS SELECT id, name FROM plain")
for i in range(rng.randint(50, 400)):
    con.execute("INSERT INTO plain (name, score, data, anything) VALUES (?, ?, ?, ?)",
                (rand_value("text"), rand_value("real"), rand_value("blob"), rand_value("any")))
seen = set()
for i in range(rng.randint(20, 200)):
    a, b = rng.randint(0, 50), "k" + str(rng.randint(0, 300))
    if (a, b) in seen:
        continue
    seen.add((a, b))
    con.execute('INSERT INTO "odd ""name""" VALUES (?, ?, ?)', (a, b, rand_value("any")))
for i in range(rng.randint(30, 300)):
    con.execute("INSERT INTO notes VALUES (?, ?)", (rand_value("text"), rand_value("int")))
# Generated columns: VIRTUAL ones are not in the record, STORED ones are (in table order).
con.execute("CREATE TABLE gen (a, v1 AS (typeof(a)), b TEXT, s1 INT AS (length(b)) STORED, c, "
            "v2 TEXT GENERATED ALWAYS AS (substr(b, 1, 3) || 'x') VIRTUAL, s2 AS (b || '!') STORED)")
con.execute("CREATE TABLE genw (k TEXT PRIMARY KEY, v AS (k || k), s AS (length(k)) STORED, z) WITHOUT ROWID")
for i in range(rng.randint(20, 150)):
    con.execute("INSERT INTO gen (a, b, c) VALUES (?, ?, ?)", (rand_value("any"), rand_value("text"), rand_value("any")))
for i in range(rng.randint(10, 100)):
    con.execute("INSERT INTO genw (k, z) VALUES (?, ?)", (f"k{i:04d}", rand_value("any")))
con.execute("ALTER TABLE notes ADD COLUMN extra TEXT")
con.execute("UPDATE notes SET extra = 'x' WHERE rowid % 3 = 0")
# Deletions leave free pages behind (unless auto-vacuum reclaims them).
con.execute("DELETE FROM plain WHERE id % 4 = 0")
con.commit()

def enc(v):
    if isinstance(v, bytes):
        return {"blob": v.hex()}
    if isinstance(v, float):
        return {"real": repr(v)}
    if isinstance(v, int) and abs(v) > 2**53:
        return {"int": str(v)}
    return v

dump = {}
for name, order in [("plain", "id"), ('odd "name"', "b, a"), ("notes", "rowid"), ("gen", "rowid"), ("genw", "k")]:
    q = name.replace('"', '""')
    cur = con.execute(f'SELECT * FROM "{q}" ORDER BY {order}')
    cols = [d[0] for d in cur.description]
    virtual = [r[1] for r in con.execute(f'PRAGMA table_xinfo("{q}")') if r[6] == 2]
    dump[name] = {"columns": cols, "virtual": virtual, "rows": [[enc(v) for v in row] for row in cur.fetchall()]}
index_rows = con.execute("SELECT n, body, rowid FROM notes ORDER BY n, body, rowid").fetchall()
page_count = con.execute("PRAGMA page_count").fetchone()[0]
freelist = con.execute("PRAGMA freelist_count").fetchone()[0]
con.close()
print(json.dumps({"tables": dump, "index_rows": len(index_rows), "page_count": page_count, "freelist": freelist}))
