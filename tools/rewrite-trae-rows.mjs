#!/usr/bin/env node
// Remove this plugin's records from magpie's usage.jsonl, after a backup, and
// reset the importer's state so the next import can write them again. Stop
// magpie first so the log is not being written while it is replaced.
//
//   node tools/rewrite-trae-rows.mjs [--log <usage.jsonl>] [--dry-run]

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cacheRoot } from "../lib/sources.mjs";
import { repairTraeRows, usageLogPath } from "../lib/ledger.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

if (flag("--help") || flag("-h")) {
  console.log(`Usage: node tools/rewrite-trae-rows.mjs [--log <usage.jsonl>] [--dry-run]

Removes this plugin's records from magpie's usage log after backing it up, and
resets the importer's state so the next run rebuilds them.

  --log <path>   the usage.jsonl to edit (default: magpie's own log)
  --dry-run      report what would be removed, change nothing
  --help, -h     print this text

Stop magpie before running it.`);
  process.exit(0);
}

const logPath = value("--log", usageLogPath());
const dryRun = flag("--dry-run");
console.log("usage log:", logPath);
if (!existsSync(logPath)) {
  console.log("no usage log yet; nothing to remove");
  process.exit(0);
}
const r = repairTraeRows(logPath, { prefix: "trae-cn:", dryRun, label: "trae" });
console.log(`${dryRun ? "would remove" : "removed"} ${r.removed} Trae record(s)`);
if (r.backup) console.log("backup:", r.backup);
if (!dryRun && r.removed) {
  const state = join(cacheRoot(), "imported.json");
  try { rmSync(state, { force: true }); console.log("reset:", state); } catch {}
  console.log("restart magpie; the importer will rebuild the records on its next run");
}
