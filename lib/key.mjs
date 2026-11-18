// The database key: read from Trae's own process memory, then kept per
// database salt in magpie's cache. Trae's ai-agent process holds the key as
// SQLCipher's x'<key><salt>' string; tools/TraeKeyScan.ps1 reads it with
// Windows' ReadProcessMemory and checks it against page 1 before printing it.
//
// The scan reads only Trae's committed, readable memory on this computer.
// Nothing is sent anywhere.

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPage1, saltOf, verifyPage1 } from "./decrypt.mjs";
import { cacheRoot } from "./sources.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SCAN_SCRIPT = join(here, "..", "tools", "TraeKeyScan.ps1");
const KEY_FILE = () => join(cacheRoot(), "keys.json");
const SCAN_TIMEOUT = 180_000;

function readKeys() {
  try {
    const data = JSON.parse(readFileSync(KEY_FILE(), "utf8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function writeKeys(keys) {
  mkdirSync(dirname(KEY_FILE()), { recursive: true });
  writeFileSync(KEY_FILE(), JSON.stringify(keys, null, 2), { mode: 0o600 });
  try { chmodSync(KEY_FILE(), 0o600); } catch {}
}

function asKey(value) {
  const hex = String(value ?? "").trim().replace(/^x?'|'$/g, "");
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  return Buffer.from(hex, "hex");
}

// scan writes the key out as it goes; onLine gets PROGRESS/SCAN/PHASE lines.
function scan({ dbPath, processName, onProgress, timeoutMs = SCAN_TIMEOUT }) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      return reject(new Error(
        "reading Trae's database key needs Windows (ReadProcessMemory + PowerShell); " +
        "elsewhere, set TRAE_DB_KEY to the 64-hex key or copy a database already decrypted on Windows",
      ));
    }
    if (!existsSync(SCAN_SCRIPT)) return reject(new Error("the key scanner is missing: " + SCAN_SCRIPT));
    let child;
    try {
      child = spawn("powershell.exe", [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", SCAN_SCRIPT, "-DbPath", dbPath, "-ProcessName", processName,
      ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return reject(new Error("could not start PowerShell: " + e.message));
    }
    let out = "";
    let err = "";
    let key = "";
    let phase = 0;
    let last = 0;
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error("reading Trae's memory took too long; keep Trae CN open and try again"));
    }, timeoutMs);
    const finish = (fn, value) => {
      clearTimeout(timer);
      fn(value);
    };
    child.stdout.on("data", (d) => {
      out += d.toString();
      const lines = out.split(/\r?\n/);
      out = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith("KEY:")) {
          key = line.slice(4).trim();
        } else if (line.startsWith("PROGRESS:")) {
          const [, pct, mb, total] = line.split(":");
          const percent = Number(pct);
          if (Number.isFinite(percent) && Date.now() - last > 120) {
            last = Date.now();
            onProgress?.({ phase: "key", percent, detail: `${mb || 0} / ${total || 0} MB`, scanPhase: phase });
          }
        } else if (line.startsWith("PHASE:")) {
          phase = Number(line.slice(6)) || 0;
        } else if (line.startsWith("SCAN:")) {
          onProgress?.({ phase: "key", percent: 0, detail: "process " + line.slice(5).trim(), scanPhase: phase });
        } else if (line.startsWith("ERROR:")) {
          err = line.slice(6).trim();
        } else if (line.startsWith("NOTE:")) {
          // a process that couldn't be opened; try the next one
        }
      }
    });
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("error", (e) => finish(reject, new Error("could not start PowerShell: " + e.message)));
    child.on("close", () => {
      if (key && /^[0-9a-f]{64}$/i.test(key)) return finish(resolve, key.toLowerCase());
      finish(reject, new Error(err.trim() || "no database key was found in Trae's memory; keep Trae CN open and try again"));
    });
  });
}

// ensureKey answers the key for dbPath, reusing the cache when the database's
// salt is one seen before. source is "option", "env", "cache" or "scan".
export async function ensureKey({ dbPath, processName = "Trae CN.exe", keyOverride = "", onProgress }) {
  const page1 = readPage1(dbPath);
  if (!page1) throw new Error("the database is empty");
  const salt = saltOf(page1);

  for (const [source, value] of [["option", keyOverride], ["env", process.env.TRAE_DB_KEY]]) {
    const key = asKey(value);
    if (key && verifyPage1(key, page1)) return { key, salt, source };
  }

  const keys = readKeys();
  const cached = asKey(keys[salt]?.key);
  if (cached && verifyPage1(cached, page1)) return { key: cached, salt, source: "cache" };

  onProgress?.({ phase: "key", percent: 0, detail: "reading Trae's memory" });
  const hex = await scan({ dbPath, processName, onProgress });
  const key = asKey(hex);
  if (!key || !verifyPage1(key, page1)) throw new Error("the key read from Trae's memory doesn't open this database");
  keys[salt] = { key: hex, source: dbPath, at: new Date().toISOString() };
  try { writeKeys(keys); } catch {}
  return { key, salt, source: "scan" };
}
