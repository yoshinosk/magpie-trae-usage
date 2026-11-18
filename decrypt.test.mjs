import { afterEach, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { applyWal, decryptDatabase, ensureDecrypted, readPage1, saltOf, verifyPage1 } from "./lib/decrypt.mjs";
import { encryptPage, makeEncryptedDb } from "./test/helpers.mjs";

let dirs = [];
function temp() {
  const d = mkdtempSync(join(tmpdir(), "trae-usage-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} }
  dirs = [];
});

test("a SQLCipher page 1 verifies against its key, and decrypts back", async () => {
  const d = temp();
  const { path, key, salt } = makeEncryptedDb(d, { pages: 3 });
  const page1 = readPage1(path);
  expect(saltOf(page1)).toBe(salt);
  expect(verifyPage1(key, page1)).toBe(true);
  expect(verifyPage1(Buffer.alloc(32, 1), page1)).toBe(false);
  const out = join(d, "out.db");
  const r = await decryptDatabase({ dbPath: path, encKey: key, outputPath: out });
  expect(r.pages).toBe(3);
  const dec = readFileSync(out);
  expect(dec.length).toBe(3 * 4096);
  expect(dec.subarray(0, 16).toString("binary")).toBe("SQLite format 3\u0000");
});

test("a wrong key stops before writing", async () => {
  const d = temp();
  const { path } = makeEncryptedDb(d);
  const out = join(d, "out.db");
  await expect(decryptDatabase({ dbPath: path, encKey: Buffer.alloc(32, 7), outputPath: out })).rejects.toThrow(/HMAC/);
});

test("a decrypted copy is reused while the source is unchanged", async () => {
  const d = temp();
  const { path, key } = makeEncryptedDb(d);
  const cache = join(d, "cache");
  const a = await ensureDecrypted({ dbPath: path, encKey: key, cacheDir: cache, sourceId: "trae-cn" });
  expect(a.reused).toBe(false);
  const b = await ensureDecrypted({ dbPath: path, encKey: key, cacheDir: cache, sourceId: "trae-cn" });
  expect(b.reused).toBe(true);
  expect(b.path).toBe(a.path);
});

test("the current WAL generation's committed frames are replayed", async () => {
  const d = temp();
  const { path, key } = makeEncryptedDb(d, { pages: 3 });
  const out = join(d, "out.db");
  await decryptDatabase({ dbPath: path, encKey: key, outputPath: out });
  const salt = Buffer.from(saltOf(readPage1(path)), "hex");
  const page2 = Buffer.alloc(4096, 0x42);
  const page3 = Buffer.alloc(4096, 0x43);
  const wal = Buffer.alloc(32 + 2 * (24 + 4096));
  wal.writeUInt32BE(0x377f0682, 0);
  wal.writeUInt32BE(3007000, 4);
  wal.writeUInt32BE(4096, 8);
  wal.writeUInt32BE(1, 12);
  salt.copy(wal, 16, 0, 8);
  const at = 32;
  wal.writeUInt32BE(2, at); wal.writeUInt32BE(0, at + 4); salt.copy(wal, at + 8, 0, 8);
  encryptPage(key, salt, page2, 2).copy(wal, at + 24);
  const at2 = at + 24 + 4096;
  wal.writeUInt32BE(3, at2); wal.writeUInt32BE(3, at2 + 4); salt.copy(wal, at2 + 8, 0, 8);
  encryptPage(key, salt, page3, 3).copy(wal, at2 + 24);
  writeFileSync(path + "-wal", wal);

  const r = await applyWal({ dbPath: path, encKey: key, outputPath: out });
  expect(r.applied).toBe(2);
  expect(r.dbSize).toBe(3);
  const dec = readFileSync(out);
  expect(dec.subarray(4096, 4096 + 16).toString("hex")).toBe(page2.subarray(0, 16).toString("hex"));
  expect(dec.subarray(8192, 8192 + 16).toString("hex")).toBe(page3.subarray(0, 16).toString("hex"));
});

