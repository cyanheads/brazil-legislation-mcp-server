/**
 * @fileoverview Version 1 of the SQLite index and sync state.
 * @module services/mirror/schema
 */

export const schema = `
  CREATE TABLE norms (
    id TEXT PRIMARY KEY,
    type TEXT,
    number TEXT,
    sequence TEXT,
    signed_date TEXT NOT NULL,
    year INTEGER NOT NULL,
    stf INTEGER NOT NULL,
    ementa TEXT NOT NULL,
    nicknames TEXT NOT NULL,
    aliases TEXT NOT NULL,
    summary TEXT NOT NULL
  ) STRICT;
  CREATE INDEX norms_signed_date ON norms(signed_date, id);
  CREATE INDEX norms_year ON norms(year);
  CREATE INDEX norms_type_number_year ON norms(type, number, year);
  CREATE TABLE norm_aliases (
    norm_id TEXT NOT NULL REFERENCES norms(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    PRIMARY KEY (norm_id, alias)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX norm_aliases_alias ON norm_aliases(alias, norm_id);
  CREATE VIRTUAL TABLE norms_fts USING fts5(
    ementa, nicknames, content='norms', tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER norms_insert AFTER INSERT ON norms BEGIN
    INSERT INTO norms_fts (rowid, ementa, nicknames) VALUES (new.rowid, new.ementa, new.nicknames);
    INSERT INTO norm_aliases (norm_id, alias) SELECT new.id, value FROM json_each(new.aliases);
  END;
  CREATE TRIGGER norms_update AFTER UPDATE ON norms BEGIN
    INSERT INTO norms_fts (norms_fts, rowid, ementa, nicknames) VALUES ('delete', old.rowid, old.ementa, old.nicknames);
    INSERT INTO norms_fts (rowid, ementa, nicknames) VALUES (new.rowid, new.ementa, new.nicknames);
    DELETE FROM norm_aliases WHERE norm_id = old.id;
    INSERT INTO norm_aliases (norm_id, alias) SELECT new.id, value FROM json_each(new.aliases);
  END;
  CREATE TRIGGER norms_delete AFTER DELETE ON norms BEGIN
    INSERT INTO norms_fts (norms_fts, rowid, ementa, nicknames) VALUES ('delete', old.rowid, old.ementa, old.nicknames);
  END;
  CREATE TABLE years (
    year INTEGER PRIMARY KEY,
    observed_at TEXT NOT NULL,
    count INTEGER NOT NULL,
    stf INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE dataset (
    slot INTEGER PRIMARY KEY CHECK(slot = 1),
    identity TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 0,
    last_complete_sweep TEXT
  ) STRICT;
  CREATE TABLE sync (
    slot INTEGER PRIMARY KEY CHECK(slot = 1),
    state TEXT NOT NULL DEFAULT '{"status":"pending"}',
    owner TEXT,
    lease_generation INTEGER NOT NULL DEFAULT 0,
    expires_ms INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT INTO sync (slot) VALUES (1);
`;
