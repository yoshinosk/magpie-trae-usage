import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureKey } from "./lib/key.mjs";
import { saltOf, readPage1 } from "./lib/decrypt.mjs";
import { cacheRoot } from "./lib/sources.mjs";
import { makeEncryptedDb } from "./test/helpers.mjs";

let dirs = [];
const saved = {};
function temp() {
  const d = mkdtempSync(join(tmpdir(), "trae-key-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    delete saved[k];
  }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
  dirs = [];
});

test("a key from the environment opens the database without a memory scan", async () => {
  const d = temp();
  const { path, key } = makeEncryptedDb(d);
  saved.XDG_CACHE_HOME = process.env.XDG_CACHE_HOME;
  saved.TRAE_DB_KEY = process.env.TRAE_DB_KEY;
  process.env.XDG_CACHE_HOME = join(d, "cache");
  process.env.TRAE_DB_KEY = key.toString("hex");
  const r = await ensureKey({ dbPath: path });
  expect(r.source).toBe("env");
  expect(r.key.equals(key)).toBe(true);
});

test("a cached key is reused for the same salt", async () => {
  const d = temp();
  const { path, key, salt } = makeEncryptedDb(d);
  saved.XDG_CACHE_HOME = process.env.XDG_CACHE_HOME;
  saved.TRAE_DB_KEY = process.env.TRAE_DB_KEY;
  process.env.XDG_CACHE_HOME = join(d, "cache");
  delete process.env.TRAE_DB_KEY;
  const dir = cacheRoot();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "keys.json"), JSON.stringify({ [salt]: { key: key.toString("hex") } }));
  expect(saltOf(readPage1(path))).toBe(salt);
  const r = await ensureKey({ dbPath: path });
  expect(r.source).toBe("cache");
  expect(r.key.equals(key)).toBe(true);
});
