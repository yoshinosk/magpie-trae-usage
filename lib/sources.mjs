// Where the new Trae client keeps its local ai-agent database.
//
// The unified Trae client writes %APPDATA%\Trae CN\ModularData\ai-agent\
// database.db (TRAE SOLO CN, the older app, has its own folder and is not
// read). A user can point the plugin at another copy with sourcePath.

import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";

export const DEFAULT_PROCESS = "Trae CN.exe";

const APP_DATA = () => process.env.APPDATA || join(homedir(), "AppData", "Roaming");

function entry(id, label, dbPath, processName, note = "") {
  let exists = false;
  let size = 0;
  let mtimeMs = 0;
  try {
    const st = statSync(dbPath);
    exists = st.isFile();
    size = st.size;
    mtimeMs = st.mtimeMs;
  } catch {}
  return { id, label, path: dbPath, processName, exists, size, mtimeMs, note };
}

// detectSources lists the Trae CN database, plus a configured one. Only
// sources that exist are returned first; a missing default is still listed
// so the page can say where it looked.
export function detectSources(options = {}) {
  const appData = APP_DATA();
  const custom = String(options.sourcePath || "").trim();
  const sources = [];
  if (custom) {
    sources.push(entry("custom", basename(custom.replace(/[\\/]+$/, "")) || "Custom", custom, String(options.processName || DEFAULT_PROCESS), "configured"));
  } else {
    sources.push(entry("trae-cn", "Trae CN", join(appData, "Trae CN", "ModularData", "ai-agent", "database.db"), String(options.processName || DEFAULT_PROCESS)));
  }
  return sources;
}

// cacheBase is magpie's per-user cache folder, without the plugin's own name.
function cacheBase(env = process.env) {
  if (env.XDG_CACHE_HOME) return join(env.XDG_CACHE_HOME, "magpie");
  if (process.platform === "win32") {
    return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "magpie");
  }
  return join(homedir(), ".cache", "magpie");
}

// cacheRoot is where decrypted copies and keys live. It follows magpie's
// XDG cache on Unix and LOCALAPPDATA on Windows, never the package folder.
export function cacheRoot(env = process.env) {
  return join(cacheBase(env), "trae-usage");
}

// findSource resolves a source id from a request, defaulting to the first.
export function findSource(sources, id) {
  if (!sources.length) return null;
  if (!id) return sources.find((s) => s.exists) || sources[0];
  return sources.find((s) => s.id === id) || null;
}
