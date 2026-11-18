// One SQLite API for the plugin host (Bun) and for tests/Node.
//
// magpie's plugin host is a Bun process, where bun:sqlite is always there;
// Node 22+ has node:sqlite, which lets the tests and the CLI run the same
// queries. Both expose prepare(sql).all()/get().

let cached = null;

async function load() {
  if (cached) return cached;
  try {
    const bun = await import("bun:sqlite");
    if (typeof bun.Database === "function") {
      cached = {
        open: (path) => new bun.Database(path, { readonly: true }),
      };
      return cached;
    }
  } catch {}
  const node = await import("node:sqlite");
  if (typeof node.DatabaseSync !== "function") throw new Error("this runtime has no SQLite (need Bun or Node 22+)");
  cached = {
    open: (path) => new node.DatabaseSync(path, { readOnly: true }),
  };
  return cached;
}

// openReadOnly opens a decrypted database. The plugin never writes it.
export async function openReadOnly(path) {
  const { open } = await load();
  const db = open(path);
  try { db.exec("PRAGMA query_only = ON"); } catch {}
  return db;
}

// columnsOf lists a table's columns, so a database from an older Trae that
// lacks deleted_at or turn_status still reads.
export function columnsOf(db, table) {
  try {
    return new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((r) => r.name));
  } catch {
    return new Set();
  }
}

// tableExists says whether the decrypted database has a table.
export function tableExists(db, table) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  } catch {
    return false;
  }
}
