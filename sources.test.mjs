import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cacheRoot } from "./lib/sources.mjs";

let dirs = [];
function temp() {
  const d = mkdtempSync(join(tmpdir(), "trae-usage-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch {}
  }
  dirs = [];
});

test("the cache folder is named after the plugin", () => {
  const d = temp();
  expect(cacheRoot({ XDG_CACHE_HOME: d })).toBe(join(d, "magpie", "trae-usage"));
});
