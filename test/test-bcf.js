/* The converter's safety net: the page's own code, checked against the reference's output.
 *
 *   node test/test-bcf.js
 *
 * The CSV is a FROZEN contract that Dynamo graphs read, so the assertion that matters is
 * a byte comparison, not a spot check: bcf-core.js parses test/fixtures/mc_fixture.bcfzip
 * and the bytes have to equal test/fixtures/mc_issues.golden.csv, which was written by
 * reference/parse_bcfzip.py — the Python reference — from the same archive. A single moved
 * character fails this.
 *
 * Everything here imports bcf-core.js, the same module the browser page and convert.js
 * import. There is no second implementation to keep in step.
 *
 * The unreadable-mc.json cases live in their own fixture (mc_fixture_corrupt.bcfzip)
 * because parse_bcfzip.py has no error handling around json.loads: a corrupt topic in the
 * golden fixture would make the reference run — and so the golden — impossible. The
 * browser must survive one, which is what the last block checks.
 *
 * The fixtures are deliberately NOT called ModelChecker.bcfzip. That is the name the real
 * checker exports under, and a real 136 MB export once overwrote the fixture at that path.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

import { parseBcfzip, parseFiles, csvBytes, buildWorkbook, snapshotEntries, zipSnapshots,
         unzipBcf, topicDescription, summarise, sizeGuard, MAX_ENTRY_BYTES, MAX_TOTAL_BYTES,
         COLUMNS, SHEET_COLUMNS } from "../bcf-core.js";
import { zipSync } from "../vendor/fflate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const models = path.join(here, "fixtures");
const ENC = new TextEncoder();
const STAMP = "20260825";          // the date the committed golden was generated with

let failed = 0;
function ok(pass, what, detail) {
  if (pass) return console.log("  ok    %s", what);
  failed += 1;
  console.error("  FAIL  %s%s", what, detail === undefined ? "" : "  — " + detail);
}

const fixture = path.join(models, "mc_fixture.bcfzip");
if (!fs.existsSync(fixture)) {
  console.error("no fixture — run: python reference/make_test_bcfzip.py");
  process.exit(2);
}

// ── (a) the CSV, byte for byte against the Python reference ──────────────────
const { files, rows } = await parseBcfzip(new Uint8Array(fs.readFileSync(fixture)));
const golden = fs.readFileSync(path.join(models, "mc_issues.golden.csv"));
const csv = Buffer.from(csvBytes(rows));

ok(csv.equals(golden), "CSV is byte-identical to the Python reference's output",
   csv.length + " bytes vs " + golden.length);
if (!csv.equals(golden)) {
  const mine = csv.toString("utf8").split("\n"), theirs = golden.toString("utf8").split("\n");
  for (let i = 0; i < Math.max(mine.length, theirs.length); i++) {
    if (mine[i] !== theirs[i]) {
      console.error("    line %d\n      ours:   %s\n      golden: %s", i + 1, mine[i], theirs[i]);
      break;
    }
  }
}
ok(rows.length === 11, "11 element-issues survive the dedupe", rows.length);
ok(!golden.includes(0x0D) && golden[golden.length - 1] === 0x0A,
   "LF endings, no CR, final newline");
// the duplicate topic carries a later run sequence, so first-wins is visible in the row
const dup = rows.find((r) => r.GlobalId === "0QDOOR0001$$$$$$$$$$$$");
ok(dup && dup.Code === "QC003B-000101",
   "the duplicate IssueKey kept the FIRST occurrence", dup && dup.Code);
ok(rows.some((r) => r.IfcEntity === "IfcSpace" && r.Level && r.Name),
   "IfcSpace rows carry Level and Name");
ok(summarise(rows).entities === 7, "7 IFC entities", summarise(rows).entities);
// formula injection: text Excel would run gets a leading ', plain negative numbers do not
const csvText = csv.toString("utf8");
ok(csvText.includes(",'=1+1\n") && csvText.includes(",'@SUM(1+1)\n"),
   "a Description starting = or @ is written with a leading '");
ok(csvText.includes(",'-Basic Wall:RC 100mm,-1,-0.5,"),
   "text starting - is prefixed, the plain numbers -1 and -0.5 are not");

// numeric references, CRLF and double-escaping, as Python's ElementTree reads them
{
  const xml = "<Markup><Topic><Description>5m&#178; &#x2265; 3\r\n&amp;lt;</Description></Topic></Markup>";
  const got = topicDescription(new TextEncoder().encode(xml));
  ok(got === "5m² ≥ 3\n&lt;", "a Description's numeric references and CRLF are decoded", JSON.stringify(got));
}
// references XML forbids stay as text: U+FFFF makes the workbook unreadable
{
  const xml = "<Markup><Topic><Description>a&#xFFFF;b&#xFFFE;c&#0;d&#xD800;e&#x1F600;</Description></Topic></Markup>";
  const got = topicDescription(new TextEncoder().encode(xml));
  ok(got === "a&#xFFFF;b&#xFFFE;c&#0;d&#xD800;e\u{1F600}", "illegal character references are not decoded", JSON.stringify(got));
}
// two byte-order marks on mc.json: the topic is read, not silently skipped
{
  const mc = JSON.stringify({ id: "t", sequenceCode: "QC1-1", elements: [{ globalId: "G" }] });
  const got = await parseFiles({ "t/mc.json": new TextEncoder().encode("\uFEFF\uFEFF" + mc) });
  ok(got.length === 1, "an mc.json with two byte-order marks is read", got.length);
}
// a broken ZIP64 archive (size fields 0xFFFFFFFF, no ZIP64 record): fflate 0.8.2 never returned
{
  const u16 = (...n) => n.flatMap((x) => [x & 255, x >>> 8]), u32 = (...n) => n.flatMap((x) => u16(x & 65535, x >>> 16));
  const MAX = 0xFFFFFFFF;
  const entry = [...u32(0x02014b50), ...u16(45, 45, 0, 0, 0, 0), ...u32(0, MAX, MAX), ...u16(0, 0, 0, 0, 0), ...u32(0, 0)];
  const z64 = [...u32(0x06064b50, 44, 0), ...u16(45, 45), ...u32(0, 0, 1, 0, 1, 0, entry.length, 0, 0, 0)];
  const locator = [...u32(0x07064b50, 0, entry.length, 0, 1)];
  const end = [...u32(0x06054b50), ...u16(0, 0, 0xFFFF, 0xFFFF), ...u32(entry.length, MAX), ...u16(0)];
  let threw = false;
  try { unzipBcf(new Uint8Array([...entry, ...z64, ...locator, ...end])); } catch { threw = true; }
  ok(threw, "a malformed ZIP64 archive is refused, not looped on forever");
}

// ── (b) the workbook, re-opened ──────────────────────────────────────────────
const require = createRequire(import.meta.url);
const ExcelJS = require("exceljs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bcf-triage-"));
const xlsxPath = path.join(tmp, "mc_issues_" + STAMP + ".xlsx");
await buildWorkbook(rows, ExcelJS.Workbook).xlsx.writeFile(xlsxPath);

const back = new ExcelJS.Workbook();
await back.xlsx.readFile(xlsxPath);

const entities = [...new Set(rows.map((r) => r.IfcEntity))].sort();
const names = back.worksheets.map((w) => w.name);
ok(JSON.stringify(names) === JSON.stringify(["Summary", ...entities]),
   "Summary first, then one sheet per entity, sorted", names.join(", "));

const summary = back.getWorksheet("Summary");
ok(JSON.stringify(summary.getRow(1).values.slice(1))
   === JSON.stringify(["IfcEntity", "Agency", "RuleId", "Issues"]), "Summary header row");
ok(summary.getCell(2, 1).value && summary.getCell(2, 1).value.hyperlink
   === "#'" + entities[0] + "'!A1", "Summary entity cell links to its sheet");
const total = summary.getRow(summary.rowCount);
ok(total.getCell(1).value === "TOTAL" && total.getCell(4).value === rows.length,
   "TOTAL row after a blank row", JSON.stringify(total.values));
ok(summary.getRow(summary.rowCount - 1).cellCount === 0, "the row above TOTAL is blank");
ok(summary.views[0].state === "frozen" && summary.views[0].ySplit === 1,
   "Summary is frozen at A2");

ok(JSON.stringify(SHEET_COLUMNS) === JSON.stringify(
     ["Level", "Name", "Model", ...COLUMNS.filter((c) => !["Level", "Name", "Model"].includes(c))]),
   "sheet columns: Level, Name, Model first, the other 12 in Schema v2 order",
   String(SHEET_COLUMNS));
for (const ent of entities) {
  const sheet = back.getWorksheet(ent);
  const expected = rows.filter((r) => r.IfcEntity === ent).length;
  ok(sheet.getCell(1, 1).value && sheet.getCell(1, 1).value.hyperlink === "#Summary!A1",
     ent + ": row 1 links back to Summary");
  // Level, Name, Model come first on the SHEETS only (the CSV keeps Schema v2 order — the
  // byte-for-byte check above still pins it)
  ok(JSON.stringify(sheet.getRow(2).values.slice(1)) === JSON.stringify(SHEET_COLUMNS),
     ent + ": header row is Level, Name, Model, then the rest in Schema v2 order");
  // every data cell sits under its own header: read each row back BY HEADER NAME and find
  // the element-issue it came from
  const byKey = new Map(rows.map((r) => [r.IssueKey, r]));
  const header = sheet.getRow(2).values.slice(1);
  const stray = [];
  for (let n = 3; n <= sheet.rowCount; n++) {
    const got = Object.fromEntries(header.map((h, j) => [h, String(sheet.getCell(n, j + 1).value ?? "")]));
    const src = byKey.get(got.IssueKey);
    if (!src || COLUMNS.some((c) => String(src[c] ?? "") !== got[c])) stray.push(n);
  }
  ok(stray.length === 0, ent + ": every cell sits under its own header", "rows " + stray.join(" "));
  ok(sheet.rowCount === expected + 2,
     ent + ": " + expected + " data rows from row 3", sheet.rowCount);
  ok(sheet.views[0].state === "frozen" && sheet.views[0].ySplit === 2,
     ent + ": frozen at A3");
  ok(sheet.getCell(2, 1).font && sheet.getCell(2, 1).font.bold, ent + ": header is bold");
}

// ── (b2) the workbook's formatting, re-opened — styling only, no cell moved ──
const HEAD_FILL = "FF0E8C7C";      // the teal reference/bcf-csv-standard.md names
const filterRef = (af) => (typeof af === "string" ? af
  : af && af.from && af.to ? cellRef(af.from) + ":" + cellRef(af.to) : String(af));
function cellRef(x) {
  if (typeof x === "string") return x;
  return String.fromCharCode(64 + x.column) + x.row;
}
function headerStyled(sheet, hdr, cols, label) {
  const bad = [];
  for (let c = 1; c <= cols; c++) {
    const cell = sheet.getCell(hdr, c);
    const f = cell.font || {}, fill = cell.fill || {}, al = cell.alignment || {};
    if (!(f.bold && f.color && f.color.argb === "FFFFFFFF"
          && fill.type === "pattern" && fill.pattern === "solid"
          && fill.fgColor && fill.fgColor.argb === HEAD_FILL
          && al.vertical === "middle")) bad.push(cell.address);
  }
  ok(bad.length === 0, label + ": header is bold white on the teal fill, centred",
     bad.join(" "));
}
function rowsBordered(sheet, from, to, cols, label) {
  const bad = [];
  for (let r = from; r <= to; r++) {
    for (let c = 1; c <= cols; c++) {
      const b = (sheet.getCell(r, c).border || {}).bottom;
      if (!(b && b.style === "thin" && b.color && /^FF[CDE][0-9A-F]{5}$/.test(b.color.argb)))
        bad.push(sheet.getCell(r, c).address);
    }
  }
  ok(bad.length === 0, label + ": data rows carry a thin light-grey bottom border",
     bad.slice(0, 5).join(" "));
}
const WRAPPED = ["Name", "ObjectType", "Message", "StampText", "Description"];
const OLD_WIDTH = { Name: 55, ObjectType: 40, Message: 70, StampText: 70, Description: 90 };
const lastCol = String.fromCharCode(64 + COLUMNS.length);
{
  const lastData = summary.rowCount - 2;
  ok(filterRef(summary.autoFilter) === "A1:D" + lastData,
     "Summary filter covers A1:D" + lastData + " — blank row and TOTAL outside it",
     filterRef(summary.autoFilter));
  headerStyled(summary, 1, 4, "Summary");
  rowsBordered(summary, 2, lastData, 4, "Summary");
  const badNum = [];
  for (let r = 2; r <= summary.rowCount; r++) {
    if (r === lastData + 1) continue;
    const d = summary.getCell(r, 4);
    if (d.numFmt !== "#,##0" || !d.alignment || d.alignment.horizontal !== "right")
      badNum.push(d.address);
  }
  ok(badNum.length === 0, "Summary Issues column is right-aligned with #,##0",
     badNum.join(" "));
  const tot = summary.getRow(summary.rowCount);
  const badTot = [1, 2, 3, 4].filter((c) => {
    const cell = tot.getCell(c);
    return !(cell.font && cell.font.bold && cell.border && cell.border.top
             && cell.border.top.style);
  });
  ok(badTot.length === 0 && typeof tot.getCell(4).value === "number",
     "TOTAL row is bold with a top border, its count a plain number", badTot.join(" "));
}
for (const ent of entities) {
  const sheet = back.getWorksheet(ent);
  const last = sheet.rowCount;
  ok(filterRef(sheet.autoFilter) === "A2:" + lastCol + last,
     ent + ": filter on row 2 spans A.." + lastCol + " to the last row",
     filterRef(sheet.autoFilter));
  const a1 = sheet.getCell(1, 1);
  ok(a1.font && a1.font.bold && a1.font.underline && a1.font.color
     && a1.font.color.argb === "FF0563C1", ent + ": A1 back-link is bold, blue, underlined",
     JSON.stringify(a1.font));
  headerStyled(sheet, 2, COLUMNS.length, ent);
  rowsBordered(sheet, 3, last, COLUMNS.length, ent);
  const badAl = [];
  for (let r = 3; r <= last; r++) {
    SHEET_COLUMNS.forEach((c, j) => {
      const al = sheet.getCell(r, j + 1).alignment || {};
      if (al.vertical !== "top" || !!al.wrapText !== WRAPPED.includes(c))
        badAl.push(sheet.getCell(r, j + 1).address);
    });
  }
  ok(badAl.length === 0, ent + ": data top-aligned, only the long-text columns wrap",
     badAl.slice(0, 5).join(" "));
}
{
  const sheet = back.getWorksheet(entities[0]);
  const width = (c) => sheet.getColumn(SHEET_COLUMNS.indexOf(c) + 1).width;
  const narrower = WRAPPED.filter((c) => !(width(c) < OLD_WIDTH[c]));
  ok(narrower.length === 0, "wrapped columns are narrower than before", narrower.join(" "));
  const sum = COLUMNS.reduce((s, c) => s + width(c), 0);
  ok(sum <= 400, "entity sheet is clearly narrower than the old 519 characters", sum);
  const longest = (c) => Math.max(...rows.map((r) => String(r[c] || "").length));
  ok(width("GlobalId") >= longest("GlobalId") && width("TopicGuid") >= longest("TopicGuid"),
     "GlobalId and TopicGuid are wide enough to show unwrapped",
     width("GlobalId") + "/" + width("TopicGuid"));
}

// A row whose IfcEntity is blank (the checker named no product type) is legitimate — the
// overview shows it as "—" — and must not sink the download: ExcelJS refuses an empty
// sheet name, so a single such row used to fail the whole workbook.
{
  const blanked = rows.map((r, i) => (i === 0 ? { ...r, IfcEntity: "" } : r));
  let wbBlank = null, threw = "";
  try { wbBlank = buildWorkbook(blanked, ExcelJS.Workbook); } catch (err) { threw = err.message; }
  ok(wbBlank !== null, "a row with a blank IfcEntity still builds the workbook", threw);
  const sheet = wbBlank && wbBlank.getWorksheet("(no entity)");
  ok(!!sheet && sheet.rowCount === 3, "the blank-entity row lands on a '(no entity)' sheet");
  const link = wbBlank && wbBlank.getWorksheet("Summary").getCell(2, 1).value;
  ok(!!link && link.text === "(no entity)" && link.hyperlink === "#'(no entity)'!A1",
     "Summary names the blank entity and links to its sheet", JSON.stringify(link));
  // re-opened: the "(no entity)" sheet is formatted like every other entity sheet
  const blankPath = path.join(tmp, "mc_issues_blank.xlsx");
  await wbBlank.xlsx.writeFile(blankPath);
  const reBlank = new ExcelJS.Workbook();
  await reBlank.xlsx.readFile(blankPath);
  const ne = reBlank.getWorksheet("(no entity)");
  ok(!!ne && filterRef(ne.autoFilter) === "A2:" + lastCol + "3",
     "the '(no entity)' sheet gets the same filter", ne && filterRef(ne.autoFilter));
  if (ne) headerStyled(ne, 2, COLUMNS.length, "(no entity)");
}

// ── (c) the snapshots zip ────────────────────────────────────────────────────
const snaps = snapshotEntries(files);
const zipped = unzipBcf(zipSnapshots(snaps));
const snapNames = Object.keys(zipped).sort();
const topic = (n) => "2f9a1c40-000" + n + "-4a11-9b21-6d17c0de000" + n;
const wanted = [topic(1) + ".png", topic(1) + "_2.png", topic(2) + ".png", topic(3) + ".png",
                topic(4) + ".png", topic(5) + ".png", topic(6) + ".png", topic(7) + ".png"];
ok(JSON.stringify(snapNames) === JSON.stringify(wanted.sort()),
   "every topic snapshot is in the zip, named after its topic", snapNames.join(" "));
ok(Buffer.from(zipped[topic(1) + "_2.png"])
     .equals(Buffer.from(files[topic(1) + "/snapshot2.png"])),
   "image bytes are copied verbatim, not re-encoded");
{
  const png = new Uint8Array([1]);
  const evil = snapshotEntries({ "../../x/snapshot.png": png, "a/../snapshot.png": png,
                                 "/snapshot.png": png, "..\\..\\y/snapshot.png": png,
                                 "deep/topic/snapshot.png": png });
  ok(JSON.stringify(Object.keys(evil)) === JSON.stringify(["topic.png"]),
     "snapshot names: '..' segments and empty folders skipped, last segment only",
     Object.keys(evil).join(" "));
}

// ── (d) size caps: fflate's unzip filter, fed fake entries (no real bomb file) ──
{
  const throws = (fn) => { try { fn(); return false; } catch { return true; } };
  const g = sizeGuard();
  ok(g({ name: "t/mc.json", size: 100, originalSize: 4000 }) === true, "a normal entry passes the size guard");
  ok(throws(() => sizeGuard()({ name: "t/bomb.png", size: 1000, originalSize: 50 * 1024 ** 3 })),
     "an entry claiming 50 GB unpacked is refused");
  ok(throws(() => sizeGuard()({ name: "t/a.png", size: MAX_ENTRY_BYTES + 1, originalSize: 0 })),
     "a stored entry over the per-entry cap by its compressed size is refused");
  const many = sizeGuard();
  let refusedAt = 0;
  for (let i = 1; i <= 100 && !refusedAt; i++) {
    if (throws(() => many({ name: "t/" + i + ".png", size: 1, originalSize: MAX_ENTRY_BYTES }))) refusedAt = i;
  }
  ok(refusedAt === MAX_TOTAL_BYTES / MAX_ENTRY_BYTES + 1,
     "the archive is refused once the summed size passes the total cap", refusedAt);
}

// ── (d2) hostile or damaged archives end in a message ─────────────────────────
{
  const zip = (over = {}) => zipSync({ "a/mc.json": ENC.encode('{"id":"a"}'), "a/snapshot.png": ENC.encode("png!"), ...over }, { level: 0 });
  const why = (bytes) => { try { unzipBcf(bytes); return "read"; } catch (err) { return err.message; } };
  const flip = (text) => { const z = zip(); z[Buffer.from(z).indexOf(text)] ^= 1; return z; };
  ok(why(zip()) === "read", "an undamaged archive is read", why(zip()));
  ok(why(flip('{"id"')) === "the archive entry a/mc.json is damaged", "a flipped bit in mc.json is refused by name", why(flip('{"id"')));
  ok(why(flip("png!")) === "read", "a damaged snapshot does not cost the archive", why(flip("png!")));
  // both directory entries point at the first, biggest body
  const two = zip({ "a/big.png": new Uint8Array(1000) });
  const dir = Buffer.from(two).lastIndexOf("a/snapshot.png") - 46, big = Buffer.from(two).lastIndexOf("a/big.png") - 46;
  two.set(two.slice(big + 20, big + 28), dir + 20); two.set(two.slice(big + 42, big + 46), dir + 42);
  ok(why(two) === "the archive's entries overlap", "entries sharing one body are refused before unpacking", why(two));
  const t0 = performance.now();
  topicDescription(ENC.encode("<Markup>" + "<Topic ".repeat(200000)));
  ok(performance.now() - t0 < 500, "a markup.bcf of unclosed <Topic tags reads fast", performance.now() - t0);
}

// ── (d3) convert.js takes --date=YYYYMMDD as well as --date YYYYMMDD ─────────
{
  const out = path.join(tmp, "cli");
  execFileSync(process.execPath, [path.join(here, "..", "convert.js"), fixture, out, "--date=" + STAMP]);
  ok(fs.existsSync(path.join(out, "mc_issues_" + STAMP + ".csv")), "--date=" + STAMP + " names the files", fs.readdirSync(out).join(" "));
}

// ── (e) topics whose mc.json cannot be read ──────────────────────────────────
let survived = true, corruptRows = [];
try {
  const corrupt = await parseBcfzip(
    new Uint8Array(fs.readFileSync(path.join(models, "mc_fixture_corrupt.bcfzip"))));
  corruptRows = corrupt.rows;
} catch (err) {
  survived = false;
  console.error("    %s", err && err.message);
}
ok(survived, "a corrupt mc.json does not throw");
ok(corruptRows.length === 1,
   "the readable topic still reports, the four unreadable ones are skipped",
   corruptRows.length);

fs.rmSync(tmp, { recursive: true, force: true });

if (failed) {
  console.error("\nFAIL — %d assertion(s)", failed);
  process.exit(1);
}
console.log("PASS — %d element-issues, %d entity sheets, %d snapshot(s), CSV matches"
            + " reference/parse_bcfzip.py byte for byte",
            rows.length, entities.length, snapNames.length);
