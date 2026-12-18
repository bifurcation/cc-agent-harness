-- Creative Commons (CC-0 / CC-BY) Archive Schema for Cloudflare D1 (SQLite + FTS5)

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  content TEXT NOT NULL,
  author TEXT NOT NULL,
  license_code TEXT NOT NULL,            -- e.g. 'CC0-1.0', 'CC-BY-4.0', 'CC-BY-3.0', 'CC-BY-2.0'
  license_label TEXT NOT NULL,           -- e.g. 'CC0 1.0 Universal', 'CC BY 4.0'
  license_url TEXT NOT NULL,
  source_name TEXT NOT NULL,             -- e.g. 'Wikimedia Commons', 'Wikidata'
  source_url TEXT NOT NULL,
  attribution_required INTEGER NOT NULL CHECK (attribution_required IN (0, 1)),
  category TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '',
  thumbnail_url TEXT,
  date_created TEXT,                     -- Original creation/publication date when provided
  changes_note TEXT NOT NULL DEFAULT 'Summarized and synthesized by an AI agent.',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- External-content FTS5 virtual table for ranked keyword search (bm25)
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  title,
  summary,
  content,
  tags,
  category,
  author,
  content='items',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title, summary, content, tags, category, author)
  VALUES (new.rowid, new.title, new.summary, new.content, new.tags, new.category, new.author);
END;

CREATE TRIGGER IF NOT EXISTS items_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, summary, content, tags, category, author)
  VALUES ('delete', old.rowid, old.title, old.summary, old.content, old.tags, old.category, old.author);
END;

CREATE TRIGGER IF NOT EXISTS items_au AFTER UPDATE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, summary, content, tags, category, author)
  VALUES ('delete', old.rowid, old.title, old.summary, old.content, old.tags, old.category, old.author);
  INSERT INTO items_fts(rowid, title, summary, content, tags, category, author)
  VALUES (new.rowid, new.title, new.summary, new.content, new.tags, new.category, new.author);
END;

CREATE INDEX IF NOT EXISTS idx_items_license ON items(license_code);
CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);
