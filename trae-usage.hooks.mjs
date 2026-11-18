// magpie-trae-usage ("Trae usage"): a magpie gateway hook that imports
// the new Trae CN client's local token usage into magpie's usage ledger, so
// Usage → Requests and Usage → Sessions show it beside the gateway's calls.
//
// It adds no page and no sidebar item. The hook host loads this module at
// magpie's start; the importer runs once a few seconds later and then every
// intervalMinutes. It reads only token counts and names from Trae's database.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { startImporter } from "./lib/importer.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let packageName = "";
let packageOptions = {};
try {
  const own = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
  packageName = own.name || "";
  packageOptions = own.magpie?.options || {};
} catch {}

// matchSpec is the package's own name, or the short names the Plugins page
// and a folder install can write.
function matchSpec(spec) {
  const raw = String(spec || "").trim();
  if (!raw) return false;
  const pathLike = raw.startsWith("/") || raw.startsWith(".") || raw.startsWith("~") || raw.startsWith("file:");
  if (pathLike) {
    let p = raw.replace(/^file:\/\//, "").replace(/^file:/, "");
    if (p === "~" || p.startsWith("~/")) p = join(homedir(), p === "~" ? "" : p.slice(2));
    try { return resolve(p) === here; } catch { return false; }
  }
  let clean = raw.split("#")[0];
  if (!clean.includes("://")) {
    const at = clean.lastIndexOf("@");
    if (at > 0) clean = clean.slice(0, at);
  }
  const names = new Set([
    packageName,
    packageName.replace(/^@[^/]+\//, ""),
    "magpie-trae-usage",
    "trae-usage",
  ].filter(Boolean));
  return names.has(clean) || names.has(clean.split(/[/:]/).filter(Boolean).pop() || "");
}

// readOptions reads this plugin's options from magpie's plugins.json, as the
// host writes them, before the first request arrives.
function readOptions() {
  const cfg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  for (const file of [join(process.cwd(), "plugins.json"), join(cfg, "magpie", "plugins.json")]) {
    let list;
    try { list = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
    const me = (list.plugins || []).find((p) => matchSpec(p?.spec));
    return me ? { ...packageOptions, ...(me.options || {}) } : null;
  }
  return null;
}

const importer = startImporter({ ...packageOptions, ...(readOptions() || {}) });

// Gateway hooks run on requests; this one changes no request. The request's
// options keep the importer current if the user saves them, though magpie
// usually restarts the host on an options change.
export async function onRequest(_body, ctx) {
  if (ctx?.options) importer.update(ctx.options);
  return undefined;
}

export async function onResponse() {}
