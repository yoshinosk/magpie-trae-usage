import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// magpie reads a plugin's picture from package.json's magpie.icon: an https
// URL or a data:image URI, at most 3<<19 bytes (internal/plugin/market.go,
// ownIcon). A data URI is what an installed package can give without a
// network fetch, so icon.svg is embedded verbatim; this test keeps the two
// copies from drifting apart.
const root = dirname(fileURLToPath(import.meta.url));
const PREFIX = "data:image/svg+xml;base64,";
const lf = (s) => s.replace(/\r\n/g, "\n");

test("magpie.icon embeds icon.svg as a data URI magpie accepts", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const uri = String(pkg.magpie?.icon || "");
  expect(uri.startsWith(PREFIX)).toBe(true);
  expect(uri.length).toBeLessThan(3 << 19);

  const embedded = lf(Buffer.from(uri.slice(PREFIX.length), "base64").toString("utf8"));
  const file = lf(readFileSync(join(root, "icon.svg"), "utf8"));
  expect(embedded).toBe(file);
  expect(pkg.files).toContain("icon.svg");
});

test("the icon is a 64px SVG tile carrying TRAE's mark", () => {
  const svg = readFileSync(join(root, "icon.svg"), "utf8");
  expect(svg).toContain('viewBox="0 0 64 64"');
  // the glyph magpie bundles as internal/gui/assets/icons/trae.svg
  expect(svg).toContain("M24 20.541H3.428");
  expect(svg).not.toContain("currentColor");
});
