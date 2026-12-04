"""Build samples/demo.db: a small bookshop database that exercises what slate can show.
Long descriptions spill into overflow pages, covers are real PNG blobs, one table is WITHOUT
ROWID, and deleted orders leave free pages behind. All names and data are invented."""
import os, random, sqlite3, struct, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "samples", "demo.db")
os.makedirs(os.path.dirname(OUT), exist_ok=True)
if os.path.exists(OUT):
    os.remove(OUT)
rng = random.Random(7)

def png(w, h, color):
    """A tiny solid-colour PNG with a darker spine, written by hand (no dependencies)."""
    rows = b""
    for y in range(h):
        row = bytearray([0])
        for x in range(w):
            c = tuple(max(0, v - 60) for v in color) if x < 3 else color
            row += bytes(c)
        rows += bytes(row)
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")

con = sqlite3.connect(OUT)
con.execute("PRAGMA page_size=4096")
con.executescript("""
CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL, born INTEGER, country TEXT);
CREATE TABLE books (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  author_id INTEGER REFERENCES authors(id),
  year INTEGER,
  price REAL,
  rating REAL,
  description TEXT,
  tags TEXT
);
CREATE TABLE covers (book_id INTEGER PRIMARY KEY, image BLOB);
CREATE TABLE stock (isbn TEXT, shop TEXT, copies INTEGER, PRIMARY KEY (isbn, shop)) WITHOUT ROWID;
CREATE TABLE orders (id INTEGER PRIMARY KEY, book_id INTEGER, quantity INTEGER, placed TEXT, note TEXT);
CREATE INDEX books_by_author ON books(author_id, year);
CREATE INDEX orders_by_day ON orders(placed);
CREATE VIEW best_rated AS SELECT title, rating FROM books WHERE rating >= 4.5 ORDER BY rating DESC;
CREATE TRIGGER orders_touch AFTER INSERT ON orders BEGIN SELECT 1; END;
""")
first = ["Ada", "Tomas", "Mirela", "Kenji", "Oluwaseun", "Ingrid", "Rafael", "Sana", "Pavel", "Lucia", "Idris", "Maren"]
last = ["Okafor", "Lindqvist", "Varga", "Moreau", "Tanaka", "Haddad", "Novak", "Quispe", "Brennan", "Sato", "Ferreira", "Kowal"]
countries = ["Nigeria", "Sweden", "Hungary", "France", "Japan", "Lebanon", "Czechia", "Peru", "Ireland", "Brazil", "Poland"]
for i in range(1, 41):
    con.execute("INSERT INTO authors VALUES (?, ?, ?, ?)", (i, f"{rng.choice(first)} {rng.choice(last)}", rng.randint(1930, 1995), rng.choice(countries)))
nouns = ["River", "Lantern", "Orchard", "Harbour", "Signal", "Glass", "Winter", "Atlas", "Garden", "Machine", "Salt", "Mountain", "Ledger", "Comet"]
adj = ["Quiet", "Last", "Hidden", "Northern", "Paper", "Long", "Silver", "Small", "Burning", "Patient"]
words = "the a of and to in river light city night years letters house sea map old new long story they found never always under".split()
for i in range(1, 601):
    title = f"The {rng.choice(adj)} {rng.choice(nouns)}" if rng.random() < 0.6 else f"{rng.choice(nouns)} of {rng.choice(nouns)}s"
    desc = " ".join(rng.choice(words) for _ in range(rng.choice([12, 30, 80, 900]))).capitalize() + "."
    con.execute("INSERT INTO books VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (i, title, rng.randint(1, 40), rng.randint(1950, 2025), round(rng.uniform(6, 40), 2), round(rng.uniform(2.5, 5), 1), desc, ",".join(rng.sample(["fiction", "history", "poetry", "travel", "science", "mystery", "essays"], 2))))
    if i <= 120:
        color = (rng.randint(60, 220), rng.randint(60, 220), rng.randint(60, 220))
        con.execute("INSERT INTO covers VALUES (?, ?)", (i, png(24, 36, color)))
for i in range(1, 301):
    for shop in rng.sample(["Leeds", "Porto", "Kraków", "Osaka"], rng.randint(1, 3)):
        con.execute("INSERT INTO stock VALUES (?, ?, ?)", (f"978-{rng.randint(10**8, 10**9 - 1)}", shop, rng.randint(0, 25)))
for i in range(1, 4001):
    note = None if rng.random() < 0.8 else "gift wrap, please" if rng.random() < 0.5 else "deliver after 6pm"
    con.execute("INSERT INTO orders VALUES (?, ?, ?, ?, ?)", (i, rng.randint(1, 600), rng.randint(1, 4), f"2026-{rng.randint(1, 11):02d}-{rng.randint(1, 28):02d}", note))
con.execute("DELETE FROM orders WHERE id BETWEEN 1500 AND 2600")  # a cancelled batch: leaves free pages to find
con.commit()
con.close()
print(os.path.getsize(OUT), "bytes")
