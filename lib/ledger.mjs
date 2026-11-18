// The usage ledger magpie's Requests and Sessions tabs read:
// ~/.config/magpie/usage.jsonl (XDG-aware, or portable). A record written
// here without `source:"reported"` is counted as one read from a local file:
// the Requests tab lists it, and the Sessions tab and Sessions page group it
// by its session, exactly as they do a gateway call.
//
// This is the one place the plugin touches magpie's own state. A record is
// one JSON line, the shape usage.Record marshals; appends are one line each,
// as magpie's own Append writes them. A Trae model call is one record, so a
// turn with many tool steps writes many lines.

import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

// usageLogPath finds the log. MAGPIE_USAGE_LOG wins (tests and a portable
// install can say it outright); otherwise the plugin host's own folder, the
// XDG folder, and ~/.config/magpie are tried, preferring a file that exists
// or a folder that already holds magpie's providers/settings/plugins.
export function usageLogPath(env = process.env) {
  if (env.MAGPIE_USAGE_LOG) return env.MAGPIE_USAGE_LOG;
  const cwd = process.cwd();
  const candidates = [
    join(cwd, "usage.jsonl"),
    env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, "magpie", "usage.jsonl") : "",
    join(homedir(), ".config", "magpie", "usage.jsonl"),
    env.APPDATA ? join(env.APPDATA, "magpie", "usage.jsonl") : "",
  ].filter(Boolean);
  for (const p of candidates) if (existsSync(p)) return p;
  for (const p of candidates) {
    const dir = dirname(p);
    if (["providers.json", "settings.json", "plugins.json"].some((f) => existsSync(join(dir, f)))) return p;
  }
  return candidates[0] || join(cwd, "usage.jsonl");
}

// readImported reads the plugin's own record of what it has appended.
export function readImported(path) {
  try {
    const state = JSON.parse(readFileSync(path, "utf8"));
    if (!state || typeof state !== "object" || !state.rids || typeof state.rids !== "object") return null;
    return state;
  } catch {
    return null;
  }
}

// saveImported writes the state beside the decrypted cache.
export function saveImported(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  try {
    try { renameSync(tmp, path); }
    catch {
      try { unlinkSync(path); } catch {}
      renameSync(tmp, path);
    }
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
}

// inspectTraeRows lists the ids already in the log for this plugin. It is
// used when the state file is missing: current rows can be seeded, so nothing
// is appended twice.
export async function inspectTraeRows(logPath, prefix) {
  const rids = new Set();
  if (!existsSync(logPath)) return rids;
  const needle = `"rid":"${prefix}`;
  let buf = "";
  const look = (line) => {
    const m = line.match(/"rid":"([^"]+)"/);
    if (m && m[1].startsWith(prefix)) rids.add(m[1]);
  };
  for await (const chunk of createReadStream(logPath, { encoding: "utf8", highWaterMark: 1 << 20 })) {
    buf += chunk;
    let at;
    while ((at = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, at);
      buf = buf.slice(at + 1);
      if (line.includes(needle)) look(line);
    }
  }
  if (buf.includes(needle)) look(buf);
  return rids;
}

// repairTraeRows removes this plugin's records from the log, after a backup.
// The log is written by magpie too: the size is checked again before the
// rename, and a log that changed under us is an error for the next run rather
// than a lost call.
export function repairTraeRows(logPath, { prefix, dryRun = false, label = "trae" } = {}) {
  if (!existsSync(logPath)) return { removed: 0, kept: 0, backup: "", dryRun };
  const before = statSync(logPath).size;
  const raw = readFileSync(logPath, "utf8");
  const lines = raw.split("\n");
  const keep = [];
  let removed = 0;
  for (const line of lines) {
    if (line.includes(`"rid":"${prefix}`)) {
      removed++;
      continue;
    }
    keep.push(line);
  }
  if (!removed || dryRun) return { removed, kept: keep.length, backup: "", dryRun };
  if (statSync(logPath).size !== before) throw new Error("usage.jsonl changed while repairing; the next run will try again");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${logPath}.${label}.bak-${stamp}`;
  writeFileSync(backup, raw, { mode: 0o600 });
  const tmp = `${logPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, keep.join("\n"), { mode: 0o600 });
  try {
    try { renameSync(tmp, logPath); }
    catch {
      try { unlinkSync(logPath); } catch {}
      renameSync(tmp, logPath);
    }
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
  return { removed, kept: keep.length, backup, dryRun };
}

// appendRecords writes each record as one JSON line, one write per line, the
// way magpie's own Append writes them. A failed write throws: the caller
// keeps the ids it did not record so the next run tries again.
export function appendRecords(logPath, records) {
  if (!records.length) return 0;
  mkdirSync(dirname(logPath), { recursive: true });
  const fd = openSync(logPath, "a", 0o600);
  try {
    for (const r of records) writeSync(fd, Buffer.from(JSON.stringify(r) + "\n"));
  } finally {
    closeSync(fd);
  }
  return records.length;
}
