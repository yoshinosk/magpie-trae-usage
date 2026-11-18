import { afterEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { encryptPlainDb, makeTraeDb } from "./test/helpers.mjs";
import { callRecordOf, importOnce, recordOf } from "./lib/importer.mjs";
import { cacheRoot } from "./lib/sources.mjs";

let dirs = [];
const saved = {};
function temp() {
  const d = mkdtempSync(join(tmpdir(), "trae-importer-"));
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

async function given({ calls = true, reply = true } = {}) {
  const d = temp();
  const appData = join(d, "appdata");
  const dbDir = join(appData, "Trae CN", "ModularData", "ai-agent");
  const plain = await makeTraeDb(join(d, "plain.db"), { calls, reply });
  const enc = encryptPlainDb(plain, join(d, "enc"), { key: Buffer.alloc(32, 9) });
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dbDir, { recursive: true });
  copyFileSync(enc.path, join(dbDir, "database.db"));
  saved.APPDATA = process.env.APPDATA;
  saved.XDG_CACHE_HOME = process.env.XDG_CACHE_HOME;
  saved.TRAE_DB_KEY = process.env.TRAE_DB_KEY;
  saved.MAGPIE_USAGE_LOG = process.env.MAGPIE_USAGE_LOG;
  process.env.APPDATA = appData;
  process.env.XDG_CACHE_HOME = join(d, "cache");
  process.env.TRAE_DB_KEY = enc.key.toString("hex");
  process.env.MAGPIE_USAGE_LOG = join(d, "usage.jsonl");
  return { d, log: process.env.MAGPIE_USAGE_LOG };
}

test("a turn record has no reported source and splits its cache once", () => {
  const r = recordOf({
    at: 1793593133, session: "s-1", turnId: "turn-1", model: "Model A",
    prompt: 100, completion: 20, reasoning: 5, cacheRead: 80, cacheWrite: 0, effort: "high", ms: 1200,
    totalReported: true, reportedTotal: 120,
  }, { agent: "trae-cn", provider: "trae-cn", host: "api.trae.cn" }, "trae-cn:turn:turn-1");
  expect(r.agent).toBe("trae-cn");
  expect(r.provider).toBe("trae-cn");
  expect(r.session).toBe("s-1");
  expect(r.rid).toBe("trae-cn:turn:turn-1");
  expect(r.in).toBe(20);
  expect(r.out).toBe(20);
  expect(r.cache_read).toBe(80);
  expect(r.source).toBeUndefined();
  expect(r.cache_unknown).toBeUndefined();
  expect(r.trae_total_mismatch).toBeUndefined();
  expect(r.trae_schema).toBe(3);
  expect(r.trae_kind).toBe("turn");
  expect(r.t).toBe("2026-11-02T04:18:53.000Z");
});

test("a turn whose reported total carries cache separately keeps its input", () => {
  const r = recordOf({
    at: 1793593133, session: "s-1", turnId: "turn-2", model: "Model A",
    prompt: 30, completion: 5, reasoning: 0, cacheRead: 10, cacheWrite: 0, ms: 0,
    totalReported: true, reportedTotal: 45,
  }, { agent: "trae-cn", provider: "trae-cn", host: "api.trae.cn" }, "trae-cn:turn:turn-2");
  expect(r.in).toBe(30);
  expect(r.out).toBe(5);
  expect(r.cache_read).toBe(10);
  expect(r.cache_write).toBe(0);
  expect(r.in + r.out + r.cache_read + r.cache_write).toBe(45);
  expect(r.trae_total_mismatch).toBeUndefined();
});

test("a millisecond created_at is normalized when the record is written", () => {
  const r = recordOf({
    at: 1793593133000, session: "s-1", turnId: "turn-3", model: "Model A",
    prompt: 100, completion: 20, cacheRead: 80, cacheWrite: 0, ms: 0,
  }, { agent: "trae-cn", provider: "trae-cn", host: "api.trae.cn" }, "trae-cn:turn:turn-3");
  expect(r.t).toBe("2026-11-02T04:18:53.000Z");
});

test("a model call record uses the provider's exact split", () => {
  const r = callRecordOf({
    at: 1793593133, model: "Model A", total: 120, exactTotal: 120, item: 20, prompt: 100, out: 20,
    reasoning: 5, cacheRead: 80, cacheWrite: 0,
  }, { agent: "trae-cn", provider: "trae-cn" }, "trae-cn:call:c1", "s-1");
  expect(r.session).toBe("s-1");
  expect(r.rid).toBe("trae-cn:call:c1");
  expect(r.in).toBe(20);
  expect(r.out).toBe(20);
  expect(r.cache_read).toBe(80);
  expect(r.reasoning).toBe(5);
  expect(r.cache_unknown).toBeUndefined();
  expect(r.trae_out_estimated).toBeUndefined();
  expect(r.trae_total_source).toBe("exact_total");
  expect(r.trae_total_mismatch).toBeUndefined();
  expect(r.trae_schema).toBe(3);
  expect(r.trae_kind).toBe("call");
});

test("a call prefers exact_total_tokens_v1 over a stale token_usage", () => {
  const r = callRecordOf({
    at: 1793593133, model: "DeepSeek-V4.1-Flash", total: 5441, exactTotal: 292973,
    item: 252, prompt: 292721, out: 252, reasoning: null, cacheRead: null, cacheWrite: null,
  }, { agent: "trae-cn", provider: "trae-cn" }, "trae-cn:call:c3", "s-1");
  expect(r.in).toBe(292721);
  expect(r.out).toBe(252);
  expect(r.cache_read).toBe(0);
  expect(r.cache_write).toBe(0);
  expect(r.cache_unknown).toBe(true);
  expect(r.trae_out_estimated).toBeUndefined();
  expect(r.trae_total_source).toBe("exact_total");
  expect(r.trae_total_mismatch).toBe(true);
  expect(r.in + r.out + r.cache_read + r.cache_write).toBe(292973);
});

test("a call without an exact split keeps the total and marks the split estimated", () => {
  const r = callRecordOf({
    at: 1793593133, model: "M", total: 100, item: 20,
    prompt: null, out: null, cacheRead: null,
  }, { agent: "trae-cn", provider: "trae-cn" }, "trae-cn:call:c2", "s-1");
  expect(r.in).toBe(80);
  expect(r.out).toBe(20);
  expect(r.cache_read).toBe(0);
  expect(r.cache_unknown).toBe(true);
  expect(r.trae_out_estimated).toBe(true);
});

test("a run appends one line per model call, and the next run adds nothing", async () => {
  const { log } = await given();
  const first = await importOnce();
  expect(first.added).toBe(1);
  expect(first.turns).toBe(1);
  expect(first.calls).toBe(1);
  const lines = readFileSync(log, "utf8").trim().split("\n");
  expect(lines.length).toBe(1);
  const rec = JSON.parse(lines[0]);
  expect(rec.agent).toBe("trae-cn");
  expect(rec.provider).toBe("trae-cn");
  expect(rec.session).toBe("s1");
  expect(rec.rid).toBe("trae-cn:call:call-1");
  expect(rec.in).toBe(20);
  expect(rec.out).toBe(20);
  expect(rec.cache_read).toBe(80);
  expect(rec.trae_kind).toBe("call");
  expect(rec.source).toBeUndefined();

  const again = await importOnce();
  expect(again.added).toBe(0);
  expect(readFileSync(log, "utf8").trim().split("\n").length).toBe(1);
});

test("a turn with no server calls falls back to its chat_turn record", async () => {
  const { log } = await given({ calls: false });
  const first = await importOnce();
  expect(first.calls).toBe(0);
  expect(first.added).toBe(1);
  const rec = JSON.parse(readFileSync(log, "utf8").trim());
  expect(rec.rid).toBe("trae-cn:turn:turn-1");
  expect(rec.trae_kind).toBe("turn");
  expect(rec.in).toBe(20);
});

test("a schema without reply_to_message_id does not double count calls as turns", async () => {
  const { log } = await given({ reply: false });
  const first = await importOnce();
  expect(first.added).toBe(1);
  expect(first.turns).toBe(1);
  expect(first.calls).toBe(1);
  const rec = JSON.parse(readFileSync(log, "utf8").trim());
  expect(rec.rid).toBe("trae-cn:call:call-1");
  expect(rec.trae_kind).toBe("call");
});

test("a schema without reply_to_message_id still keeps a turn that has no call", async () => {
  const { log } = await given({ calls: false, reply: false });
  const first = await importOnce();
  expect(first.added).toBe(1);
  expect(JSON.parse(readFileSync(log, "utf8").trim()).rid).toBe("trae-cn:turn:turn-1");
});

test("a state file that missed a ledger rid is repaired, not duplicated", async () => {
  const { log } = await given();
  await importOnce();
  const statePath = join(cacheRoot(), "imported.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  delete state.rids["trae-cn:call:call-1"];
  writeFileSync(statePath, JSON.stringify(state));
  const again = await importOnce();
  expect(again.added).toBe(0);
  expect(again.recovered).toBe(1);
  const repaired = JSON.parse(readFileSync(statePath, "utf8"));
  expect(repaired.rids["trae-cn:call:call-1"]).toBe(1);
  expect(readFileSync(log, "utf8").trim().split("\n").length).toBe(1);
});

test("a lost state file is rebuilt from the ledger, so nothing is duplicated", async () => {
  const { log } = await given();
  await importOnce();
  const state = join(cacheRoot(), "imported.json");
  expect(existsSync(state)).toBe(true);
  rmSync(state);
  const again = await importOnce();
  expect(again.added).toBe(0);
  expect(again.seeded).toBe(true);
  expect(readFileSync(log, "utf8").trim().split("\n").length).toBe(1);
});

test("an old state file is refused instead of mixing record formats", async () => {
  const { log } = await given();
  await importOnce();
  writeFileSync(join(cacheRoot(), "imported.json"), JSON.stringify({ version: 1, rids: {} }));
  await expect(importOnce()).rejects.toThrow("old format");
  expect(readFileSync(log, "utf8").trim().split("\n").length).toBe(1);
});
