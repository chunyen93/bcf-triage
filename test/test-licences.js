/* What this repo redistributes carries its licence text in the repo.
 *
 *   node test/test-licences.js
 *
 * - every file in vendor/ has a vendor/LICENSE-<package> text with its copyright line,
 *   verbatim from the package when node_modules/ is there (after `npm ci`);
 * - the fonts ship with their OFL text;
 * - THIRD_PARTY_LICENSES.md points at those texts and names every package bundled inside
 *   exceljs.bare.min.js: the names are read from the bundle's own require maps, kept where
 *   package-lock.json knows them, plus browserify's crypto / Node shims (not in the lock).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const has = (p) => fs.existsSync(path.join(root, p));
let failed = 0, passed = 0;
function ok(pass, what, detail) {
  if (pass) { passed += 1; return; }
  failed += 1;
  console.error("  FAIL  %s%s", what, detail === undefined ? "" : "  — " + JSON.stringify(detail));
}

const notices = has("THIRD_PARTY_LICENSES.md") ? read("THIRD_PARTY_LICENSES.md") : "";

// ── vendor/: one licence text per shipped file ───────────────────────────────
const shipped = fs.readdirSync(path.join(root, "vendor")).filter((f) => !f.startsWith("LICENSE-"));
ok(shipped.length >= 2, "vendor/ holds the shipped libraries", shipped);
for (const f of shipped) {
  const pkg = f.split(".")[0];                       // exceljs.bare.min.js -> exceljs
  const lic = "vendor/LICENSE-" + pkg;
  ok(has(lic), f + ": " + lic + " exists");
  if (!has(lic)) continue;
  const text = read(lic);
  ok(/^Copyright \(c\) .+/m.test(text), lic + " carries a copyright line");
  const upstream = path.join("node_modules", pkg, "LICENSE");
  if (has(upstream)) {
    const want = read(upstream).match(/^Copyright \(c\) .+$/m)?.[0];
    ok(want && text.includes(want), lic + " carries the package's own copyright line", want);
    ok(text === read(upstream), lic + " is the package's LICENSE verbatim");
  }
  ok(notices.includes(lic), "THIRD_PARTY_LICENSES.md points to " + lic);
}

// ── the fonts ────────────────────────────────────────────────────────────────
ok(has("design-system/fonts/OFL.txt") && /SIL Open Font License/.test(read("design-system/fonts/OFL.txt")),
   "design-system/fonts/OFL.txt is there");
ok(notices.includes("design-system/fonts/OFL.txt"), "THIRD_PARTY_LICENSES.md points to the OFL text");

// ── every package bundled inside the ExcelJS build is named ──────────────────
const bundle = read("vendor/exceljs.bare.min.js");
const required = new Set();
for (const m of bundle.matchAll(/[{,]"?((?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*)(?:\/[^"]*)?"?:\d+(?=[,}])/g)) required.add(m[1]);
const lock = JSON.parse(read("package-lock.json")).packages;
const locked = new Set(Object.keys(lock).map((k) => k.replace(/^.*node_modules\//, "")).filter(Boolean));
// browserify's shims for Node's crypto / stream / buffer, bundled but not in the lockfile
const SHIMS = ["asn1.js", "bn.js", "brorand", "browserify-aes", "browserify-cipher", "browserify-des",
  "browserify-rsa", "browserify-sign", "buffer-xor", "cipher-base", "create-ecdh", "create-hash",
  "create-hmac", "des.js", "diffie-hellman", "elliptic", "evp_bytestokey", "hash-base", "hash.js",
  "hmac-drbg", "md5.js", "miller-rabin", "minimalistic-assert", "minimalistic-crypto-utils",
  "parse-asn1", "pbkdf2", "public-encrypt", "randombytes", "randomfill", "ripemd160", "safer-buffer",
  "sha.js", "process"];
const bundled = [...required].filter((n) => locked.has(n) || SHIMS.includes(n)).sort();
ok(bundled.length > 60, "the bundle's package list was read", bundled.length);
const named = (n) => new RegExp("(^|[\\s`(,])" + n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + "([\\s`),:]|$)", "m").test(notices);
const missing = bundled.filter((n) => !named(n));
ok(missing.length === 0, "THIRD_PARTY_LICENSES.md names every package bundled in exceljs.bare.min.js", missing);
// named in the bundle's source map but not its module table: browserify's loader and stubs
for (const shim of ["crypto-browserify", "events", "stream-browserify", "util", "timers-browserify",
  "browser-pack", "browser-resolve", "browserify"]) {
  ok(named(shim), "THIRD_PARTY_LICENSES.md names the browserify shim " + shim);
}

console.log("test-licences: %d passed, %d failed", passed, failed);
process.exit(failed ? 1 : 0);
