// Import the new Trae CN client's model calls into magpie's usage ledger, so
// the Usage page's Requests and Sessions tabs (and the Sessions page) show
// them beside the gateway's own calls.
//
// A chat_turn's token_usage is only the turn's last call. server_history_info
// has every call, which is what a long agent turn actually sends; each call's
// exact_total_tokens_v1 wins over token_usage when Trae reports it. Every run
// reads only token counts, timestamps, model and session names from the
// decrypted database. Nothing is sent anywhere, and prompt/reply text is
// never returned.

import { join } from "node:path";
import { ensureKey } from "./key.mjs";
import { ensureDecrypted } from "./decrypt.mjs";
import { openReadOnly } from "./sqlite.mjs";
import { readCalls } from "./calls.mjs";
import { readTurns } from "./turns.mjs";
import { cacheRoot, detectSources, findSource } from "./sources.mjs";
import { appendRecords, inspectTraeRows, readImported, saveImported, usageLogPath } from "./ledger.mjs";
import { epochSeconds } from "./time.mjs";

export const DEFAULTS = {
  enabled: true,
  intervalMinutes: 5,
  processName: "Trae CN.exe",
  sourcePath: "",
  agent: "trae-cn",
  provider: "trae-cn",
  host: "api.trae.cn",
  includeDeleted: true,
};

const RID_PREFIX = "trae-cn:";

// tally clamps one record's parts to its total, then makes Input the exact
// remainder. A record never sums past what Trae recorded, and the split stays
// in the same total even when a provider's breakdown is short or inconsistent.
function tally(total, out, cacheRead, cacheWrite) {
  const cap = Math.max(0, Number(total) || 0);
  const o = Math.min(Math.max(0, Number(out) || 0), cap);
  const cr = Math.min(Math.max(0, Number(cacheRead) || 0), cap - o);
  const cw = Math.min(Math.max(0, Number(cacheWrite) || 0), cap - o - cr);
  return {
    in: Math.max(0, cap - o - cr - cw),
    out: o,
    cacheRead: cr,
    cacheWrite: cw,
  };
}

// recordOf turns one chat_turn into a usage.Record line. `source` is left out
// on purpose: a reported record is kept out of the Sessions tab and the
// Sessions page, which is exactly where this data has to be. A record with no
// source is a call read from a local file, like the gateway's own rows.
export function recordOf(turn, opts, rid) {
  const prompt = Math.max(0, Number(turn.prompt) || 0);
  const completion = Math.max(0, Number(turn.completion) || 0);
  const cacheKnown = turn.cacheRead != null;
  const cacheRead = cacheKnown ? Math.max(0, Number(turn.cacheRead) || 0) : 0;
  const cacheWrite = cacheKnown && turn.cacheWrite != null ? Math.max(0, Number(turn.cacheWrite) || 0) : 0;
  // A reported total_tokens distinguishes the two provider shapes exactly:
  //   total == prompt + completion      -> prompt already includes the cache
  //   total >  prompt + completion      -> the cache counts sit beside it
  // Without a reported total, fall back to the old magnitude check. The total
  // reported by Trae wins over the split, so in + out + cache stays equal to it.
  const reported = turn.totalReported === false
    ? 0
    : Math.max(0, Number(turn.reportedTotal ?? turn.total) || 0);
  const sum = prompt + completion;
  const cacheSum = cacheRead + cacheWrite;
  const cacheSeparate = cacheKnown && (prompt < cacheSum || (reported > 0 && reported > sum));
  const preferredIn = Math.max(0, cacheSeparate ? prompt : prompt - cacheRead - cacheWrite);
  const natural = preferredIn + completion + cacheRead + cacheWrite;
  const total = reported > 0 ? reported : natural;
  const parts = tally(total, completion, cacheRead, cacheWrite);
  const record = {
    t: new Date((epochSeconds(turn.at) || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
    agent: opts.agent || DEFAULTS.agent,
    provider: opts.provider || DEFAULTS.provider,
    host: opts.host || DEFAULTS.host,
    model: turn.model || "unknown",
    req: turn.model || "unknown",
    served: turn.model || "unknown",
    in: parts.in,
    out: parts.out,
    cache_read: parts.cacheRead,
    cache_write: parts.cacheWrite,
    session: turn.session,
    session_provider: opts.provider || DEFAULTS.provider,
    ms: turn.ms || 0,
    status: 200,
    rid,
    trae_schema: 3,
    trae_kind: "turn",
  };
  if (!cacheKnown) record.cache_unknown = true;
  if (reported > 0 && reported !== natural) record.trae_total_mismatch = true;
  if (turn.reasoning > 0) record.reasoning = turn.reasoning;
  if (turn.effort) record.effort = turn.effort;
  return record;
}

// callRecordOf turns one of Trae's model calls into a ledger record. The
// provider's `exact_total_tokens_v1` is preferred when present; a difference
// from `token_usage` is recorded as `trae_total_mismatch`. Without an exact
// total, `token_usage` is the whole call, and the exact fields split it. When
// Trae has no exact output, the call's item tokens are the closest content
// count it has and are flagged as estimated.
export function callRecordOf(call, opts, rid, session) {
  const usageTotal = Math.max(0, Number(call.total) || 0);
  const exactTotal = call.exactTotal == null ? 0 : Math.max(0, Number(call.exactTotal) || 0);
  const total = exactTotal > 0 ? exactTotal : usageTotal;
  const exactOut = call.out == null ? null : Math.max(0, Number(call.out) || 0);
  const estimatedOut = exactOut == null;
  const cacheKnown = call.cacheRead != null;
  const cacheRead = cacheKnown ? Math.max(0, Number(call.cacheRead) || 0) : 0;
  const cacheWrite = cacheKnown && call.cacheWrite != null ? Math.max(0, Number(call.cacheWrite) || 0) : 0;
  const parts = tally(total, estimatedOut ? Number(call.item) || 0 : exactOut, cacheRead, cacheWrite);
  const record = {
    t: new Date((epochSeconds(call.at) || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
    agent: opts.agent || DEFAULTS.agent,
    provider: opts.provider || DEFAULTS.provider,
    host: opts.host || DEFAULTS.host,
    model: call.model || "unknown",
    req: call.model || "unknown",
    served: call.model || "unknown",
    in: parts.in,
    out: parts.out,
    cache_read: parts.cacheRead,
    cache_write: parts.cacheWrite,
    session,
    session_provider: opts.provider || DEFAULTS.provider,
    ms: 0,
    status: 200,
    rid,
    trae_schema: 3,
    trae_kind: "call",
  };
  if (!cacheKnown) record.cache_unknown = true;
  if (estimatedOut) record.trae_out_estimated = true;
  if (exactTotal > 0) {
    record.trae_total_source = "exact_total";
    if (exactTotal !== usageTotal) record.trae_total_mismatch = true;
  }
  if (call.reasoning > 0) record.reasoning = call.reasoning;
  return record;
}

// importOnce reads the database and appends only calls/turns the ledger
// hasn't been given. It returns { added, turns, calls, logPath, source, ... };
// a source that isn't there yet is a no-op, not an error.
export async function importOnce(options = {}, deps = {}) {
  const opts = { ...DEFAULTS, ...options };
  const sources = detectSources(opts);
  const source = findSource(sources, opts.sourceId || "");
  if (!source || !source.exists) return { added: 0, turns: 0, calls: 0, reason: "no source", source: source || null };

  const key = await (deps.ensureKey || ensureKey)({
    dbPath: source.path,
    processName: source.processName,
    keyOverride: opts.dbKey || "",
  });
  const dec = await (deps.ensureDecrypted || ensureDecrypted)({
    dbPath: source.path,
    encKey: key.key,
    cacheDir: cacheRoot(),
    sourceId: source.id,
  });
  const db = await (deps.openReadOnly || openReadOnly)(dec.path);
  let turns, calls;
  try {
    turns = (deps.readTurns || readTurns)(db, { includeDeleted: opts.includeDeleted !== false });
    calls = (deps.readCalls || readCalls)(db, { includeDeleted: opts.includeDeleted !== false });
  } finally {
    try { db.close(); } catch {}
  }

  const logPath = opts.usageLog || usageLogPath();
  const statePath = join(cacheRoot(), "imported.json");
  const stateVersion = 3;
  const usageMode = "calls";
  let state = readImported(statePath);
  let seeded = false;
  let recovered = 0;
  if (!state) {
    const seen = await inspectTraeRows(logPath, RID_PREFIX);
    state = { version: stateVersion, usageMode, rids: {}, lastAt: "" };
    for (const rid of seen) state.rids[rid] = 1;
    seeded = true;
  } else if (state.version !== stateVersion || state.usageMode !== usageMode) {
    throw new Error("imported.json uses an old format; remove it and this plugin's ledger rows, then import again");
  } else {
    // The log is written before the state file. After a crash between the two,
    // or a state restore from a backup, re-read the log and trust the rids
    // that are really there rather than appending the same records again.
    const seen = await inspectTraeRows(logPath, RID_PREFIX);
    for (const rid of seen) {
      if (state.rids[rid]) continue;
      state.rids[rid] = 1;
      recovered++;
    }
  }
  state.usageMode = usageMode;
  const turnByReply = new Map();
  for (const turn of turns) if (turn.reply) turnByReply.set(turn.reply, turn);
  const calledReplies = new Set();
  const calledSessions = new Set();
  const records = [];
  for (const call of calls) {
    const turn = turnByReply.get(call.reply);
    const session = call.session || turn?.session || "";
    if (!session || !call.id) continue;
    calledReplies.add(call.reply);
    calledSessions.add(session);
    const rid = `${RID_PREFIX}call:${call.id}`;
    if (state.rids[rid]) continue;
    records.push(callRecordOf(call, opts, rid, session));
  }
  // A canceled or pre-server-history turn has no model calls in
  // server_history_info. Keep its chat_turn row so its tokens are not lost;
  // turns with calls are already counted call by call. When a turn has no
  // reply id (an older schema), only fall back if its session has no calls
  // at all: otherwise the call rows already account for it.
  for (const turn of turns) {
    if (!turn.session) continue;
    if (turn.reply && calledReplies.has(turn.reply)) continue;
    if (!turn.reply && calledSessions.has(turn.session)) continue;
    const rid = `${RID_PREFIX}turn:${turn.turnId || String(turn.id || "")}`;
    if (!turn.turnId && !turn.id) continue;
    if (state.rids[rid]) continue;
    records.push(recordOf(turn, opts, rid));
  }
  if (records.length) {
    appendRecords(logPath, records);
    for (const r of records) state.rids[r.rid] = 1;
    state.lastAt = new Date().toISOString();
    saveImported(statePath, state);
  } else if (recovered) {
    saveImported(statePath, state);
  }
  return {
    added: records.length,
    turns: turns.length,
    calls: calls.length,
    recovered,
    logPath,
    source: { id: source.id, path: source.path },
    keySource: key.source,
    reused: dec.reused,
    seeded,
  };
}

// startImporter runs importOnce once soon after the host loads and then every
// intervalMinutes. It never throws into the host: a failure is said once, and
// the next run tries again.
export function startImporter(options = {}, deps = {}) {
  const opts = { ...DEFAULTS, ...options };
  let first = null;
  let timer = null;
  let running = false;
  let lastError = "";
  let lastLog = 0;

  const intervalMs = () => Math.max(1, Number(opts.intervalMinutes) || 5) * 60_000;
  const say = (msg) => {
    if (msg !== lastError) console.warn("[trae-usage] " + msg);
    lastError = msg;
  };
  const run = async () => {
    if (running || !opts.enabled) return;
    running = true;
    try {
      const r = await (deps.importOnce || importOnce)(opts, deps);
      if (r.added) {
        lastError = "";
        console.log(`[trae-usage] added ${r.added} Trae usage records (${r.calls} model calls) to ${r.logPath}`);
      } else if (r.reason) {
        say(r.reason);
      } else {
        lastError = "";
        // one line an hour at most when there is nothing to add
        if (Date.now() - lastLog > 3_600_000) {
          lastLog = Date.now();
          console.log(`[trae-usage] ${r.turns} turns / ${r.calls} calls read, nothing new`);
        }
      }
    } catch (e) {
      say(e?.message || String(e));
    } finally {
      running = false;
    }
  };
  const stop = () => {
    if (first) clearTimeout(first);
    if (timer) clearInterval(timer);
    first = timer = null;
  };
  const start = () => {
    if (!opts.enabled || timer) return;
    first = setTimeout(run, 4_000);
    first.unref?.();
    timer = setInterval(run, intervalMs());
    timer.unref?.();
  };
  const update = (next) => {
    const before = intervalMs();
    Object.assign(opts, next || {});
    if (!opts.enabled) return stop();
    if (!timer) return start();
    if (intervalMs() !== before) {
      stop();
      start();
    }
  };

  start();
  return { opts, run, update, stop };
}
