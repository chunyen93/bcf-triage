/* The page's pure helpers (page-logic.js, version.js), checked without a browser.
 *
 *   node test/test-page.js
 *
 * Middle truncation of long model names, the collapse threshold, the version shown in the
 * footer, the line under the download row, the cover's filter line, and which rows the
 * printed report includes for a given filter.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseBcfzip } from "../bcf-core.js";
import { buildView, filtered, noFilter, matches } from "../bcf-view.js";
import { midTrunc, COLLAPSE_OVER, startCollapsed, filterNote, filterSummary,
         printView } from "../page-logic.js";
import { VERSION } from "../version.js";

const here = path.dirname(fileURLToPath(import.meta.url));
let failed = 0, passed = 0;
function ok(pass, what, detail) {
  if (pass) { passed += 1; return; }
  failed += 1;
  console.error("  FAIL  %s%s", what, detail === undefined ? "" : "  — " + JSON.stringify(detail));
}

// ── middle truncation ────────────────────────────────────────────────────────
ok(midTrunc("ARC_Site.ifc", 24) === "ARC_Site.ifc", "a short name is left alone");
ok(midTrunc("", 24) === "" && midTrunc(null, 24) === "" && midTrunc(undefined) === "",
   "nothing in, nothing out");
ok(midTrunc("BLK01_ARC_A_MAIN_R23.ifc", 19) === "BLK01_…MAIN_R23.ifc",
   "keeps the start and the distinguishing end", midTrunc("BLK01_ARC_A_MAIN_R23.ifc", 19));
{
  const long = "PRJ_2041_ARC_BLOCK_A_MAIN_BUILDING_FEDERATED_R23.ifc";
  for (const max of [12, 20, 28, 40]) {
    const t = midTrunc(long, max);
    const [head, tail] = t.split("…");
    ok([...t].length === max, "truncated to exactly " + max + " characters", t);
    ok(t.split("…").length === 2, "one ellipsis at " + max, t);
    ok(long.startsWith(head) && long.endsWith(tail), "head and tail come from the name at " + max, t);
    ok(tail.length >= head.length, "the end gets the larger share at " + max, t);
    ok(t.endsWith(".ifc"), "the extension survives at " + max, t);
  }
  ok(midTrunc(long, long.length) === long, "exactly max long is left alone");
  ok(midTrunc("A_B_C_D_E_F_G.ifc") === "A_B_C_D_E_F_G.ifc", "the default limit leaves short names alone");
  ok([...midTrunc(long)].length <= 28, "the default limit is 28 at most", midTrunc(long));
}

// ── entity groups start collapsed on big archives ────────────────────────────
ok(COLLAPSE_OVER === 300, "the collapse threshold is 300 element-issues", COLLAPSE_OVER);
ok(startCollapsed(0) === false && startCollapsed(11) === false && startCollapsed(300) === false,
   "300 or fewer element-issues: groups start open");
ok(startCollapsed(301) === true && startCollapsed(25000) === true,
   "more than 300 element-issues: groups start collapsed");

// ── the version in the footer ────────────────────────────────────────────────
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
ok(VERSION === pkg.version, "version.js equals package.json's version", [VERSION, pkg.version]);

// ── the fixture, for the filter-dependent parts ──────────────────────────────
const { files, rows } = await parseBcfzip(new Uint8Array(fs.readFileSync(path.join(here, "fixtures", "mc_fixture.bcfzip"))));
const V = buildView(rows, files);
const agency = (a) => ({ ...noFilter(), ag: new Set([a]) });

// ── the line under the download row ──────────────────────────────────────────
ok(filterNote(V, noFilter(), V.total) === "", "no filter: no line");
ok(filterNote(V, agency("BCA"), 6) === "PDF shows the 6 filtered; the other files hold all 11 element-issues.",
   "a filter: the line names both numbers", filterNote(V, agency("BCA"), 6));
ok(filterNote({ total: 5678 }, { ...noFilter(), q: "door" }, 1234)
   === "PDF shows the 1,234 filtered; the other files hold all 5,678 element-issues.",
   "thousands are separated", filterNote({ total: 5678 }, { ...noFilter(), q: "door" }, 1234));

// ── the cover's filter line ──────────────────────────────────────────────────
ok(filterSummary(V, noFilter(), V.total) === "", "no filter: no cover line");
ok(filterSummary(V, agency("SCDF"), 3) === "Filtered: SCDF — 3 of 11 element-issues",
   "one agency", filterSummary(V, agency("SCDF"), 3));
{
  const f = { ag: new Set(["BCA", "URA"]), md: new Set(["ARC_Site.ifc"]), st: "Level 01", ent: "IfcDoor", q: "door" };
  ok(filterSummary(V, f, 2) === "Filtered: BCA · URA · ARC_Site.ifc · Level 01 · IfcDoor · “door” — 2 of 11 element-issues",
     "every filter, in the order the chips show them", filterSummary(V, f, 2));
  ok(filterSummary(V, { ...noFilter(), st: "" }, 1) === "Filtered: No storey — 1 of 11 element-issues",
     "a blank storey reads No storey", filterSummary(V, { ...noFilter(), st: "" }, 1));
}

// ── which rows the printed report includes ───────────────────────────────────
const flat = (P) => P.sections.flatMap((s) => s.panels.flatMap((p) => p.items.map((it) => ({ s, p, it }))));
const countRows = (P) => flat(P).reduce((n, x) => n + x.it.rows.length, 0);
for (const [label, f] of [["unfiltered", noFilter()], ["BCA", agency("BCA")], ["SCDF", agency("SCDF")],
                          ["one model", { ...noFilter(), md: new Set(["ARC_Site.ifc"]) }],
                          ["a storey", { ...noFilter(), st: "Level 01" }],
                          ["a cell", { ...noFilter(), st: "Level 01", ent: "IfcDoor" }],
                          ["a search", { ...noFilter(), q: "wall" }],
                          ["nothing matches", { ...noFilter(), q: "zzz-no-such-thing" }]]) {
  const P = printView(V, f), L = filtered(V, f);
  ok(countRows(P) === L.total && P.total === L.total, label + ": the print holds exactly the rows on screen",
     [countRows(P), L.total]);
  ok(flat(P).every(({ it }) => it.rows.every((r) => matches(r, f))), label + ": every printed row passes the filter");
  const want = V.rows.filter((r) => matches(r, f)).map((r) => r.GlobalId + r.RuleId + r.TopicGuid).sort();
  const got = flat(P).flatMap(({ it }) => it.rows.map((r) => r.GlobalId + r.RuleId + r.TopicGuid)).sort();
  ok(JSON.stringify(want) === JSON.stringify(got), label + ": no row dropped, none added");
  ok(JSON.stringify(flat(P).map(({ it }) => it.issue.id)) === JSON.stringify(flat({ sections: L.sections }).map(({ it }) => it.issue.id)),
     label + ": same order as the screen (entity → sub-type → issue)");
  for (const { it } of flat(P)) {
    const first = it.topics.find((t) => t.snaps.length);
    ok(it.snap === (first ? first.snaps[0] : null), label + ": " + it.issue.id + " carries the first snapshot only", it.snap);
  }
}
{
  const P = printView(V, agency("BCA"));
  ok(flat(P).every(({ it }) => it.rows.every((r) => r.Agency === "BCA")), "BCA: no other agency printed");
  ok(flat(printView(V, noFilter())).some(({ it }) => it.snap === null), "an issue with no snapshot prints none");
}
{
  // more than 8 elements: the print lists them all (the screen shows the first 8)
  const many = Array.from({ length: 23 }, (_, i) => ({
    IssueKey: "k" + i, GlobalId: "G" + String(i).padStart(21, "0"), RuleId: "QC003B", Agency: "BCA",
    IfcEntity: "IfcWall", PredefinedType: "SOLIDWALL", ObjectType: "Basic Wall:RC 200mm",
    Level: "Level 0" + (1 + (i % 3)), Name: "Wall " + i, Model: "ARC_BlockA.ifc",
    Message: "Wall fire rating is not provided.", TopicGuid: "t" + (i % 4), Code: "QC003B-00010" + (i % 4),
  }));
  const P = printView(buildView(many, {}), noFilter());
  ok(flat(P).length === 1 && flat(P)[0].it.rows.length === 23, "all 23 elements are printed, not the first 8",
     flat(P).map(({ it }) => it.rows.length));
}

console.log("test-page: %d passed, %d failed", passed, failed);
process.exit(failed ? 1 : 0);
