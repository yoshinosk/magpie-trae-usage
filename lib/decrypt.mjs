// SQLCipher 4 page decryption for Trae's local ai-agent database.
//
// The file is page-by-page AES-256-CBC: each 4096-byte page carries its IV in
// the last 80 bytes (16-byte IV + 64-byte HMAC reserve), page 1 starts with
// the 16-byte salt instead of SQLite's header, and the HMAC of page 1 proves
// the key. This is the same layout the reference project's decrypt.js uses;
// nothing here reads prompts or replies, only what the database holds.

import { createDecipheriv, createHash, createHmac, pbkdf2Sync, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

export const PAGE_SIZE = 4096;
const KEY_SIZE = 32;
const SALT_SIZE = 16;
const IV_SIZE = 16;
const HMAC_SIZE = 64;
const RESERVE_SIZE = 80;

// deriveMacKey is SQLCipher 4's HMAC key: PBKDF2-SHA512 of the encryption key
// over the salt with every byte XORed by 0x3A, two iterations.
function deriveMacKey(encKey, salt) {
  const macSalt = Buffer.alloc(salt.length);
  for (let i = 0; i < salt.length; i++) macSalt[i] = salt[i] ^ 0x3a;
  return pbkdf2Sync(encKey, macSalt, 2, KEY_SIZE, "sha512");
}

// verifyPage1 says whether encKey is this database's key.
export function verifyPage1(encKey, page1) {
  if (!Buffer.isBuffer(page1) || page1.length < PAGE_SIZE) return false;
  try {
    const salt = page1.subarray(0, SALT_SIZE);
    const macKey = deriveMacKey(encKey, salt);
    const data = Buffer.concat([
      page1.subarray(SALT_SIZE, PAGE_SIZE - RESERVE_SIZE + 16),
      Buffer.from([1, 0, 0, 0]),
    ]);
    const actual = createHmac("sha512", macKey).update(data).digest();
    const expected = page1.subarray(PAGE_SIZE - HMAC_SIZE, PAGE_SIZE);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// readPage1 reads the first page, for the salt and the key check.
export function readPage1(dbPath) {
  const fd = openSync(dbPath, "r");
  try {
    const page = Buffer.alloc(PAGE_SIZE);
    const got = readSync(fd, page, 0, PAGE_SIZE, 0);
    return got === PAGE_SIZE ? page : null;
  } finally {
    closeSync(fd);
  }
}

export function saltOf(page1) {
  return page1.subarray(0, SALT_SIZE).toString("hex");
}

export function decryptPage(encKey, page, pgno) {
  if (page.length < PAGE_SIZE) {
    const padded = Buffer.alloc(PAGE_SIZE);
    page.copy(padded);
    page = padded;
  }
  const iv = page.subarray(PAGE_SIZE - RESERVE_SIZE, PAGE_SIZE - RESERVE_SIZE + IV_SIZE);
  const decipher = createDecipheriv("aes-256-cbc", encKey, iv);
  decipher.setAutoPadding(false);
  if (pgno === 1) {
    const encrypted = page.subarray(SALT_SIZE, PAGE_SIZE - RESERVE_SIZE);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return Buffer.concat([Buffer.from("SQLite format 3\u0000", "binary"), decrypted, Buffer.alloc(RESERVE_SIZE)]);
  }
  const encrypted = page.subarray(0, PAGE_SIZE - RESERVE_SIZE);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return Buffer.concat([decrypted, Buffer.alloc(RESERVE_SIZE)]);
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

// decryptDatabase decrypts dbPath to outputPath. It returns the page count and
// the output's byte size. onProgress gets {phase, page, pages, percent}.
export async function decryptDatabase({ dbPath, encKey, outputPath, onProgress = () => {} }) {
  if (!Buffer.isBuffer(encKey) || encKey.length !== KEY_SIZE) throw new Error("the key must be 32 bytes");
  const srcSize = statSync(dbPath).size;
  const pages = Math.ceil(srcSize / PAGE_SIZE);
  if (!pages) throw new Error("the database is empty");

  const first = readPage1(dbPath);
  if (!first || !verifyPage1(encKey, first)) throw new Error("this key doesn't open the database (HMAC check failed)");

  const tmp = `${outputPath}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(dirname(outputPath), { recursive: true });
  const inFd = openSync(dbPath, "r");
  const outFd = openSync(tmp, "w", 0o600);
  try {
    const page = Buffer.alloc(PAGE_SIZE);
    for (let pgno = 1; pgno <= pages; pgno++) {
      const got = readSync(inFd, page, 0, PAGE_SIZE, (pgno - 1) * PAGE_SIZE);
      if (got < PAGE_SIZE) page.fill(0, got);
      const out = decryptPage(encKey, page, pgno);
      writeSync(outFd, out, 0, PAGE_SIZE);
      if (pgno % 500 === 0 || pgno === pages) {
        onProgress({ phase: "decrypt", page: pgno, pages, percent: (pgno / pages) * 100 });
        await tick();
      }
    }
  } catch (e) {
    try { closeSync(outFd); } catch {}
    try { unlinkSync(tmp); } catch {}
    throw e;
  } finally {
    try { closeSync(inFd); } catch {}
    try { closeSync(outFd); } catch {}
  }
  // A decrypted database keeps the source's WAL mode; the old sidecars must
  // not be applied to the new file.
  for (const suffix of ["-wal", "-shm"]) {
    try { unlinkSync(outputPath + suffix); } catch {}
  }
  try {
    renameSync(tmp, outputPath);
  } catch (e) {
    // Windows won't replace a file another reader still holds open; the
    // report opens the cache read-only and closes it, so this is rare.
    try {
      unlinkSync(outputPath);
      renameSync(tmp, outputPath);
    } catch {
      try { unlinkSync(tmp); } catch {}
      throw e;
    }
  }
  return { pages, bytes: pages * PAGE_SIZE };
}

// applyWal replays the current WAL generation's committed frames onto the
// decrypted database. Trae keeps the database in WAL mode: the main file can
// be hours behind the latest turns, and the WAL's header salt is the only
// marker that separates the current generation from older frames left in the
// same file.
export async function applyWal({ dbPath, encKey, outputPath, onProgress = () => {} }) {
  const walPath = dbPath + "-wal";
  if (!existsSync(walPath)) return { frames: 0, applied: 0, dbSize: 0 };
  let wal;
  try {
    wal = readFileSync(walPath);
  } catch (e) {
    // Trae may hold the WAL for a moment; the main file is still readable.
    return { frames: 0, applied: 0, dbSize: 0, error: e?.message || String(e) };
  }
  if (wal.length < 32 + 24 + PAGE_SIZE) return { frames: 0, applied: 0, dbSize: 0 };
  const magic = wal.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return { frames: 0, applied: 0, dbSize: 0 };
  const pageSize = wal.readUInt32BE(8);
  if (pageSize !== PAGE_SIZE) return { frames: 0, applied: 0, dbSize: 0 };
  const salt = wal.subarray(16, 24).toString("hex");

  const frameSize = 24 + pageSize;
  const frameAt = (i) => 32 + i * frameSize;
  let frames = 0;
  let lastCommit = -1;
  let dbSize = 0;
  for (let at = 32; at + frameSize <= wal.length; at += frameSize) {
    const pgno = wal.readUInt32BE(at);
    if (!pgno) break;
    if (wal.subarray(at + 8, at + 16).toString("hex") !== salt) break;
    const commit = wal.readUInt32BE(at + 4);
    if (commit) { lastCommit = frames; dbSize = commit; }
    frames++;
  }
  if (lastCommit < 0) return { frames, applied: 0, dbSize: 0 };

  const fd = openSync(outputPath, "r+");
  try {
    for (let i = 0; i <= lastCommit; i++) {
      const at = frameAt(i);
      const pgno = wal.readUInt32BE(at);
      const page = wal.subarray(at + 24, at + 24 + pageSize);
      if (pgno === 1 && !verifyPage1(encKey, page)) throw new Error("the WAL's page 1 doesn't match the database key");
      const dec = decryptPage(encKey, page, pgno);
      writeSync(fd, dec, 0, PAGE_SIZE, (pgno - 1) * PAGE_SIZE);
      if (i % 500 === 0) {
        onProgress({ phase: "wal", page: i, pages: lastCommit + 1, percent: ((i + 1) / (lastCommit + 1)) * 100 });
        await tick();
      }
    }
    if (dbSize > 0) ftruncateSync(fd, dbSize * PAGE_SIZE);
  } finally {
    closeSync(fd);
  }
  return { frames, applied: lastCommit + 1, dbSize };
}

// cacheState reads the cache metadata for a source, null when there is none.
export function cacheState(cacheDir, sourceId) {
  try {
    return JSON.parse(readFileSync(join(cacheDir, `${sourceId}.json`), "utf8"));
  } catch {
    return null;
  }
}

// ensureDecrypted makes the decrypted copy at cacheDir/<sourceId>.db, reusing
// it when the source's size, mtime and WAL are unchanged. It returns
// {path, pages, reused, state}.
export async function ensureDecrypted({ dbPath, encKey, cacheDir, sourceId, onProgress = () => {} }) {
  mkdirSync(cacheDir, { recursive: true });
  const outPath = join(cacheDir, `${sourceId}.db`);
  const statePath = join(cacheDir, `${sourceId}.json`);
  const src = statSync(dbPath);
  const walOf = (p) => {
    try {
      const s = statSync(p);
      return { size: s.size, mtimeMs: s.mtimeMs };
    } catch {
      return { size: 0, mtimeMs: 0 };
    }
  };
  const wal = walOf(`${dbPath}-wal`);
  const page1 = readPage1(dbPath);
  if (!page1) throw new Error("the database is empty");
  const salt = saltOf(page1);
  const keyHash = createHash("sha256").update(encKey).digest("hex").slice(0, 16);
  const state = cacheState(cacheDir, sourceId);
  if (
    state &&
    state.source === dbPath &&
    state.size === src.size &&
    state.mtimeMs === src.mtimeMs &&
    state.walSize === wal.size &&
    state.walMtimeMs === wal.mtimeMs &&
    state.salt === salt &&
    state.key === keyHash &&
    existsSync(outPath)
  ) {
    return { path: outPath, pages: state.pages, reused: true, state };
  }
  const { pages } = await decryptDatabase({ dbPath, encKey, outputPath: outPath, onProgress });
  const walDone = await applyWal({ dbPath, encKey, outputPath: outPath, onProgress });
  const next = {
    version: 2,
    source: dbPath,
    size: src.size,
    mtimeMs: src.mtimeMs,
    walSize: wal.size,
    walMtimeMs: wal.mtimeMs,
    salt,
    key: keyHash,
    pages,
    walFrames: walDone.applied,
    walError: walDone.error || "",
    decryptedAt: new Date().toISOString(),
  };
  writeFileSync(statePath, JSON.stringify(next, null, 2), { mode: 0o600 });
  return { path: outPath, pages, reused: false, state: next };
}
