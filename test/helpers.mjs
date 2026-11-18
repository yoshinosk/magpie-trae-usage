// Test helpers: a tiny SQLCipher-4-format database, encrypted the way Trae's
// database is, so the decryptor can be checked without a real Trae install.

import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

const PAGE = 4096;
const RESERVE = 80;
const IV_AT = PAGE - RESERVE;
const HMAC_AT = PAGE - 64;

function macKey(key, salt) {
  const macSalt = Buffer.from(salt.map((b) => b ^ 0x3a));
  return pbkdf2Sync(key, macSalt, 2, 32, "sha512");
}

function hmac(key, salt, page, pgno, start = 0) {
  const data = Buffer.concat([page.subarray(start, IV_AT + 16), Buffer.from([pgno & 0xff, (pgno >> 8) & 0xff, (pgno >> 16) & 0xff, (pgno >> 24) & 0xff])]);
  return createHmac("sha512", macKey(key, salt)).update(data).digest();
}

export function encryptPage(key, salt, plain, pgno) {  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  cipher.setAutoPadding(false);
  if (pgno === 1) {
    const body = Buffer.concat([cipher.update(plain.subarray(16, IV_AT)), cipher.final()]);
    const out = Buffer.alloc(PAGE);
    salt.copy(out, 0);
    body.copy(out, 16);
    iv.copy(out, IV_AT);
    hmac(key, salt, out, 1, 16).copy(out, HMAC_AT);
    return out;
  }
  const body = Buffer.concat([cipher.update(plain.subarray(0, IV_AT)), cipher.final()]);
  const out = Buffer.alloc(PAGE);
  body.copy(out, 0);
  iv.copy(out, IV_AT);
  hmac(key, salt, out, pgno).copy(out, HMAC_AT);
  return out;
}

// makeEncryptedDb writes pages pages of a SQLCipher-format database. The
// plaintext pages are random, except page 1 starts with SQLite's header.
export function makeEncryptedDb(dir, { pages = 3, key = randomBytes(32) } = {}) {
  mkdirSync(dir, { recursive: true });
  const salt = randomBytes(16);
  const chunks = [];
  for (let pgno = 1; pgno <= pages; pgno++) {
    const plain = Buffer.alloc(PAGE);
    if (pgno === 1) Buffer.from("SQLite format 3\u0000", "binary").copy(plain, 0);
    randomBytes(PAGE - 16 - RESERVE).copy(plain, pgno === 1 ? 16 : 0);
    chunks.push(encryptPage(key, salt, plain, pgno));
  }
  const path = join(dir, "database.db");
  writeFileSync(path, Buffer.concat(chunks));
  return { path, key, salt: salt.toString("hex"), pages };
}

// encryptPlainDb wraps a real SQLite file in the same SQLCipher page format,
// so a test can query a decrypted database with the plugin's own SQL.
export function encryptPlainDb(plainPath, dir, { key = randomBytes(32) } = {}) {
  mkdirSync(dir, { recursive: true });
  const raw = readFileSync(plainPath);
  const pages = Math.max(1, Math.ceil(raw.length / PAGE));
  const salt = randomBytes(16);
  const chunks = [];
  for (let pgno = 1; pgno <= pages; pgno++) {
    const plain = Buffer.alloc(PAGE);
    raw.copy(plain, 0, (pgno - 1) * PAGE, Math.min(raw.length, pgno * PAGE));
    chunks.push(encryptPage(key, salt, plain, pgno));
  }
  const path = join(dir, "database.db");
  writeFileSync(path, Buffer.concat(chunks));
  return { path, key, salt: salt.toString("hex"), pages };
}

// makeTraeDb creates a small plaintext database with the tables and shapes
// Trae's ai-agent database has, for an importer test. With calls:false it
// leaves out server_history_info's model call, the shape of an old or
// canceled turn that only chat_turn knows. With reply:false it leaves out
// chat_turn.reply_to_message_id, the shape of an older schema that cannot
// join calls back to their turn.
export async function makeTraeDb(path, { calls = true, reply = true } = {}) {
  let Ctor;
  try { Ctor = (await import("bun:sqlite")).Database; } catch {}
  if (!Ctor) Ctor = (await import("node:sqlite")).DatabaseSync;
  const db = new Ctor(path);
  const replyColumn = reply ? "reply_to_message_id TEXT, " : "";
  db.exec(`
    CREATE TABLE chat_turn (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, turn_id TEXT, ${replyColumn}context TEXT, created_at INTEGER, agent_type TEXT, turn_status TEXT, deleted_at INTEGER DEFAULT 0);
    CREATE TABLE history_v2 (session_id TEXT, token_usage INTEGER, created_at INTEGER, agent_type TEXT, deleted_at INTEGER DEFAULT 0);
    CREATE TABLE server_history_info (history_id TEXT PRIMARY KEY, conversation_id TEXT, session_id TEXT, token_usage INTEGER, item_token_usage INTEGER, agent_type TEXT, created_at INTEGER, is_deleted INTEGER DEFAULT 0, source TEXT, extra_info TEXT);
    CREATE TABLE project (project_id TEXT, name TEXT, absolute_path TEXT);
    CREATE TABLE session_project (session_id TEXT, project_id TEXT, created_at INTEGER);
  `);
  db.exec(`
    INSERT INTO project VALUES ('p1', 'alpha', 'D:/work/alpha');
    INSERT INTO session_project VALUES ('s1', 'p1', 1);
  `);
  const now = Math.floor(Date.now() / 1000);
  const context = JSON.stringify({
    token_usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, reasoning_tokens: 5, cache_read_input_tokens: 80 },
    persist_user_message_context: { model_info: { config_name: "a", display_model_name: "Model A" } },
  });
  if (reply) {
    db.prepare("INSERT INTO chat_turn (session_id, turn_id, reply_to_message_id, context, created_at, agent_type, turn_status, deleted_at) VALUES (?,?,?,?,?,?,?,?)").run("s1", "turn-1", "msg-1", context, now - 60, "solo_agent", "completed", 0);
  } else {
    db.prepare("INSERT INTO chat_turn (session_id, turn_id, context, created_at, agent_type, turn_status, deleted_at) VALUES (?,?,?,?,?,?,?)").run("s1", "turn-1", context, now - 60, "solo_agent", "completed", 0);
  }
  db.prepare("INSERT INTO history_v2 VALUES (?,?,?,?,?)").run("s1", 30, now - 60, "solo_agent", 0);
  if (calls) {
    const extra = JSON.stringify({
      config_name: "model-a",
      exact_prompt_tokens_v1: "100",
      exact_output_tokens_v1: "20",
      exact_reasoning_tokens_v1: "5",
      exact_cache_read_input_tokens_v1: "80",
      exact_total_tokens_v1: "120",
    });
    db.prepare("INSERT INTO server_history_info VALUES (?,?,?,?,?,?,?,?,?,?)").run("call-1", "s1", "msg-1", 120, 20, "solo_agent", now - 60, 0, "llm_default", extra);
    // A tool item's token_usage is not an LLM call; the importer must skip it.
    db.prepare("INSERT INTO server_history_info VALUES (?,?,?,?,?,?,?,?,?,?)").run("tool-1", "s1", "msg-1", 999, 999, "solo_agent", now - 60, 0, "Read", "{}");
  }
  db.close();

  // SQLCipher reserves 80 bytes at the end of every page. SQLite records
  // that in the header's reserved-space byte; a VACUUM then rewrites every
  // page without using those bytes, which is what the encrypted file's
  // pages look like after decryption.
  const fd = openSync(path, "r+");
  const one = Buffer.alloc(1);
  readSync(fd, one, 0, 1, 20);
  one[0] = 80;
  writeSync(fd, one, 0, 1, 20);
  closeSync(fd);
  const again = new Ctor(path);
  again.exec("VACUUM");
  again.close();
  return path;
}
