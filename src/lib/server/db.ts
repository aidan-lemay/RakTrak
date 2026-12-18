import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export type SqlParam = string | number | null;

const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'home',
  notes TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS racks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  u_height INTEGER NOT NULL CHECK (u_height BETWEEN 1 AND 60),
  notes TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  rack_id INTEGER REFERENCES racks(id) ON DELETE SET NULL,
  u_start INTEGER,
  u_height INTEGER NOT NULL DEFAULT 1 CHECK (u_height BETWEEN 1 AND 60),
  mount_face TEXT NOT NULL DEFAULT 'both' CHECK (mount_face IN ('front','rear','both')),
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'server',
  make TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'installed',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ${NOW},
  CHECK (rack_id IS NULL OR u_start IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS interfaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  medium TEXT NOT NULL DEFAULT 'physical' CHECK (medium IN ('physical','virtual')),
  kind TEXT NOT NULL DEFAULT 'rj45',
  group_name TEXT NOT NULL DEFAULT '',
  speed TEXT NOT NULL DEFAULT '',
  face TEXT NOT NULL DEFAULT 'front' CHECK (face IN ('front','rear')),
  position INTEGER NOT NULL DEFAULT 0,
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  a_interface_id INTEGER NOT NULL REFERENCES interfaces(id) ON DELETE CASCADE,
  b_interface_id INTEGER REFERENCES interfaces(id) ON DELETE CASCADE,
  external_label TEXT NOT NULL DEFAULT '',
  link_kind TEXT NOT NULL DEFAULT 'cable' CHECK (link_kind IN ('cable','virtual')),
  protocol TEXT NOT NULL DEFAULT '',
  cable_type TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  length_m REAL,
  label TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ${NOW},
  CHECK (b_interface_id IS NOT NULL OR external_label <> '')
);

CREATE TABLE IF NOT EXISTS bay_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  face TEXT NOT NULL DEFAULT 'front' CHECK (face IN ('front','rear')),
  columns INTEGER NOT NULL DEFAULT 4 CHECK (columns BETWEEN 1 AND 48),
  sort_order INTEGER NOT NULL DEFAULT 0,
  form_factor TEXT NOT NULL DEFAULT '3.5"'
);

CREATE TABLE IF NOT EXISTS bays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section_id INTEGER NOT NULL REFERENCES bay_sections(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  form_factor TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS pools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'zfs',
  usable_capacity_gb INTEGER NOT NULL DEFAULT 0,
  health TEXT NOT NULL DEFAULT 'healthy',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS drives (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bay_id INTEGER UNIQUE REFERENCES bays(id) ON DELETE SET NULL,
  pool_id INTEGER REFERENCES pools(id) ON DELETE SET NULL,
  label TEXT NOT NULL DEFAULT '',
  make TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  capacity_gb INTEGER NOT NULL DEFAULT 0,
  media TEXT NOT NULL DEFAULT 'hdd',
  interface TEXT NOT NULL DEFAULT '',
  form_factor TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'healthy',
  filesystem TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('device','rack','bay_section','pool')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('site','rack','device','template')),
  resource_id INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  show_notes INTEGER NOT NULL DEFAULT 0,
  show_serials INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  label TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sites_user ON sites(user_id);
CREATE INDEX IF NOT EXISTS idx_racks_user ON racks(user_id, site_id);
CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id, site_id);
CREATE INDEX IF NOT EXISTS idx_devices_rack ON devices(rack_id);
CREATE INDEX IF NOT EXISTS idx_interfaces_device ON interfaces(device_id);
CREATE INDEX IF NOT EXISTS idx_connections_user ON connections(user_id);
CREATE INDEX IF NOT EXISTS idx_connections_a ON connections(a_interface_id);
CREATE INDEX IF NOT EXISTS idx_connections_b ON connections(b_interface_id);
CREATE INDEX IF NOT EXISTS idx_bay_sections_device ON bay_sections(device_id);
CREATE INDEX IF NOT EXISTS idx_bays_section ON bays(section_id);
CREATE INDEX IF NOT EXISTS idx_pools_user ON pools(user_id);
CREATE INDEX IF NOT EXISTS idx_pools_owner ON pools(owner_device_id);
CREATE INDEX IF NOT EXISTS idx_drives_user ON drives(user_id);
CREATE INDEX IF NOT EXISTS idx_drives_pool ON drives(pool_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_drives_serial ON drives(user_id, serial) WHERE serial <> '';
CREATE INDEX IF NOT EXISTS idx_templates_user ON templates(user_id);
CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);
`;

declare global {
  // eslint-disable-next-line no-var
  var __raktrak_db: DatabaseSync | undefined;
  // eslint-disable-next-line no-var
  var __raktrak_bootstrapped: boolean | undefined;
}

export interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

/** Apply additive schema changes; SCHEMA above is the baseline (version 1). */
const MIGRATIONS: Migration[] = [
  {
    version: 2,
    name: 'passthrough interface pairs',
    up(db) {
      if (!columnExists(db, 'interfaces', 'pair_id')) {
        db.exec('ALTER TABLE interfaces ADD COLUMN pair_id INTEGER REFERENCES interfaces(id) ON DELETE SET NULL');
      }
    }
  },
  {
    version: 3,
    name: 'pool vdevs and RAID layouts',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pool_vdevs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          pool_id INTEGER NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
          name TEXT NOT NULL DEFAULT 'vdev-1',
          layout TEXT NOT NULL DEFAULT 'other',
          sort_order INTEGER NOT NULL DEFAULT 0
        );
      `);
      if (!columnExists(db, 'drives', 'vdev_id')) {
        db.exec('ALTER TABLE drives ADD COLUMN vdev_id INTEGER REFERENCES pool_vdevs(id) ON DELETE SET NULL');
      }
      const pools = db.prepare('SELECT id FROM pools ORDER BY id').all() as { id: number }[];
      for (const pool of pools) {
        const existing = db
          .prepare('SELECT id FROM pool_vdevs WHERE pool_id = ? ORDER BY sort_order, id LIMIT 1')
          .get(pool.id) as { id: number } | undefined;
        let vdevId = existing?.id;
        if (vdevId == null) {
          const res = db
            .prepare("INSERT INTO pool_vdevs(pool_id, name, layout, sort_order) VALUES(?, 'vdev-1', 'other', 1)")
            .run(pool.id);
          vdevId = Number(res.lastInsertRowid);
        }
        db.prepare('UPDATE drives SET vdev_id = ? WHERE pool_id = ? AND vdev_id IS NULL').run(vdevId, pool.id);
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_pool_vdevs_pool ON pool_vdevs(pool_id)');
    }
  },
  {
    version: 4,
    name: 'device locations for unracked gear',
    up(db) {
      if (!columnExists(db, 'devices', 'location')) {
        db.exec("ALTER TABLE devices ADD COLUMN location TEXT NOT NULL DEFAULT ''");
      }
    }
  }
];

function columnExists(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((r) => r.name === column);
}

function runMigrations(db: DatabaseSync): void {
  db.exec(SCHEMA);
  const current = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (current < 1) db.exec('PRAGMA user_version = 1');
  for (const migration of MIGRATIONS) {
    if (migration.version <= Math.max(1, current)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function getDb(): DatabaseSync {
  if (!globalThis.__raktrak_db) {
    const dir = process.env.DATA_DIR || './data';
    fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path.join(dir, 'raktrak.db'));
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db);
    globalThis.__raktrak_db = db;
  }
  return globalThis.__raktrak_db;
}

/** SQLite rows have a null prototype; spread into plain objects for SvelteKit serialization. */
export function all<T>(sql: string, params: SqlParam[] = []): T[] {
  const rows = getDb().prepare(sql).all(...params) as unknown[];
  return rows.map((row) => ({ ...(row as Record<string, unknown>) }) as T);
}

export function get<T>(sql: string, params: SqlParam[] = []): T | undefined {
  const row = getDb().prepare(sql).get(...params) as unknown;
  if (!row) return undefined;
  return { ...(row as Record<string, unknown>) } as T;
}

export function run(sql: string, params: SqlParam[] = []): { changes: number; id: number } {
  const res = getDb().prepare(sql).run(...params);
  return { changes: Number(res.changes), id: Number(res.lastInsertRowid) };
}

export function tx<T>(fn: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
