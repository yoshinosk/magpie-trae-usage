import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("the package is magpie-trae-usage, MIT, and points at this hook", () => {
  expect(pkg.name).toBe("magpie-trae-usage");
  expect(pkg.license).toBe("MIT");
  expect(existsSync(join(root, "LICENSE"))).toBe(true);
  expect(pkg.magpie?.hooks).toBe("./trae-usage.hooks.mjs");
  expect(existsSync(join(root, "trae-usage.hooks.mjs"))).toBe(true);
});

test("a release ships its hook, libraries, tools, icon and docs", () => {
  for (const f of ["trae-usage.hooks.mjs", "lib", "tools", "icon.svg", "README.md", "README.en.md", "LICENSE"]) {
    expect(pkg.files).toContain(f);
  }
});

test("the version is a plain semver number", () => {
  expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
});
