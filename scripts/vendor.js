/* Refresh vendor/ from node_modules: ExcelJS's browser build and fflate's ESM build.
 *
 *   npm ci && npm run vendor
 *
 * vendor/ is committed, so the page runs from a plain clone with no build step; run this
 * only after changing a pinned version in package.json, then commit the new files.
 *
 * fflate's ESM browser build is plain self-contained JavaScript with no DOM references on
 * the paths this app uses, so the SAME file is imported by the browser and by Node —
 * bcf-core.js has one import for both, not a per-runtime pair.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const to = path.join(root, "vendor");

const files = [["exceljs", "dist/exceljs.bare.min.js", "exceljs.bare.min.js"],
               ["fflate", "esm/browser.js", "fflate.js"]];

fs.mkdirSync(to, { recursive: true });
for (const [pkg, src, dst] of files) {
  const from = path.join(root, "node_modules", pkg, src);
  if (!fs.existsSync(from)) {
    console.error("node_modules/%s missing — run `npm ci` first", pkg);
    process.exit(1);
  }
  fs.copyFileSync(from, path.join(to, dst));
  // its licence text travels with it (test/test-licences.js checks it is verbatim)
  fs.copyFileSync(path.join(root, "node_modules", pkg, "LICENSE"), path.join(to, "LICENSE-" + pkg));
  const version = JSON.parse(fs.readFileSync(path.join(root, "node_modules", pkg, "package.json"))).version;
  console.log("  %s  %s MB  (%s %s)", dst.padEnd(22),
              (fs.statSync(path.join(to, dst)).size / 1048576).toFixed(2), pkg, version);
}
console.log("vendor/ ready");
