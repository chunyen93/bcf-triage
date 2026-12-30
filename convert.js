/* Convert a Model Checker .bcfzip headlessly — same code the page runs, no tab.
 *
 *   node convert.js <ModelChecker.bcfzip> <outdir> [--date YYYYMMDD] [--snapshots]
 *
 * bcf-core.js is the whole engine here, exactly as it is in the page, so a batch run and
 * a run in the browser cannot drift apart.
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

import { parseBcfzip, csvBytes, buildWorkbook, snapshotEntries, zipSnapshots,
         dateStamp, summarise } from "./bcf-core.js";

// "--date=20260101" reads as "--date 20260101", as argparse does in the reference
const args = process.argv.slice(2).flatMap((a) => (a.startsWith("--date=") ? ["--date", a.slice(7)] : [a]));
const dIdx = args.indexOf("--date");
const stamp = dIdx >= 0 ? args[dIdx + 1] : dateStamp();
const wantSnaps = args.includes("--snapshots");
// the -1 guard: without it the date value would be dropped from the wrong position when
// the flag is absent, shifting every path along by one
const skip = new Set([dIdx >= 0 ? dIdx + 1 : -1]);
const rest = args.filter((a, i) => !a.startsWith("--") && !skip.has(i));
if (rest.length < 2 || !/^\d{8}$/.test(stamp)) {
  console.error("usage: node convert.js <ModelChecker.bcfzip> <outdir>"
                + " [--date YYYYMMDD] [--snapshots]");
  process.exit(2);
}
const [src, outdir] = rest;
if (/\.bcfzip$/i.test(outdir)) {          // never let a slip write outputs over an archive
  console.error("refusing to treat a .bcfzip as the output directory: " + outdir);
  process.exit(2);
}
fs.mkdirSync(outdir, { recursive: true });

const { files, rows } = await parseBcfzip(new Uint8Array(fs.readFileSync(src)));
const s = summarise(rows);

const csvPath = path.join(outdir, "mc_issues_" + stamp + ".csv");
fs.writeFileSync(csvPath, csvBytes(rows));
console.log("mc_issues_%s.csv   %d element-issues", stamp, rows.length);

const ExcelJS = createRequire(import.meta.url)("exceljs");
const wb = buildWorkbook(rows, ExcelJS.Workbook);
await wb.xlsx.writeFile(path.join(outdir, "mc_issues_" + stamp + ".xlsx"));
console.log("mc_issues_%s.xlsx  %d entity sheets + Summary", stamp, s.entities);

if (wantSnaps) {
  const snaps = snapshotEntries(files);
  const count = Object.keys(snaps).length;
  if (count) {
    fs.writeFileSync(path.join(outdir, "mc_snapshots_" + stamp + ".zip"),
                     zipSnapshots(snaps));
    console.log("mc_snapshots_%s.zip  %d image(s)", stamp, count);
  } else {
    console.log("no snapshots in this archive — no snapshots zip written");
  }
}

console.log("top entities: %s",
            s.top.map(([name, n]) => name + " " + n).join("  ") || "none");
