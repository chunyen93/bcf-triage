/* The BCF overview's safety net: bcf-view.js, checked three ways.
 *
 *   node test/test-bcf-view.js              compare (exit 1 on any difference)
 *   node test/test-bcf-view.js --update     rewrite test/fixtures/bcf_view.golden.json
 *
 * (a) ANSWER KEY. test/fixtures/mc_fixture.bcfzip (synthetic) through the real view model,
 *     diffed against a committed golden: grouping entity -> sub-type -> issue type with
 *     counts, storey order, heat-map matrix and totals, Fix first, received date, agency
 *     tiles.
 * (b) EDGE CASES with made-up data: storey names, the 22-message measured-value battery
 *     (every parse exact or plain — a single wrong red number fails), single quantities.
 * (c) RECONCILIATION for every filter combination on the fixture: the heat map's number
 *     for the selection == the log's total == the CSV rows matching the filter, counted
 *     from the CSV bytes bcf-core writes. Unfiltered == every CSV row. No row dropped.
 *
 * bcf-core.js is only read here — the frozen CSV contract has its own test (test-bcf.js).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseBcfzip, csvBytes, COLUMNS } from "../bcf-core.js";
import { rank, storeyCode, orderStoreys, measure, range, issueMessage,
         receivedDate, buildView, filtered, heat, selectionCount, countBy, noFilter,
         matches, band, isFiltering, entityName } from "../bcf-view.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "fixtures", "mc_fixture.bcfzip");
const goldenPath = path.join(here, "fixtures", "bcf_view.golden.json");
const update = process.argv.includes("--update");
const ENC = new TextEncoder();

let failed = 0, passed = 0;
function ok(pass, what, detail) {
  if (pass) { passed += 1; return; }
  failed += 1;
  console.error("  FAIL  %s%s", what, detail === undefined ? "" : "  — " + detail);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

if (!fs.existsSync(fixture)) {
  console.error("no fixture — run: python reference/make_test_bcfzip.py");
  process.exit(2);
}
const { files, rows } = await parseBcfzip(new Uint8Array(fs.readFileSync(fixture)));
const V = buildView(rows, files);

// ── (a) the answer key ───────────────────────────────────────────────────────
// `source` is a label stored in the committed golden, not a path that is read.
const partsText = (parts) => parts.map((p) => (p.t === "text" ? p.s : "[" + p.t + ":" + p.s + "]")).join("");
const H0 = heat(V, noFilter());
const agTiles = countBy(V, noFilter(), "Agency", "ag");
const actual = {
  source: "test_models/mc_fixture.bcfzip",
  total: V.total,
  topics: V.topicCount,
  snapshots: V.snapshotCount,
  received: V.received,
  models: V.models,
  version: V.version,
  storeys: V.storeys.map((s) => [s.name || "(no storey)", s.zone, s.code]),
  unplacedStoreys: V.unplacedStoreys,
  agencies: V.agencies.map((a) => [a, agTiles.get(a) || 0]),
  entities: V.entities.map((e) => ({
    ch: e.ch, name: e.name, short: e.short, count: e.count,
    panels: e.panels.map((p) => ({
      sub: p.sub, count: p.count,
      issues: p.issues.map((is) => ({
        id: is.id, rule: is.rule, agencies: is.agencies, key: is.key,
        elements: is.rows.length, types: is.types, storeys: is.storeys, rank: is.rank,
        message: partsText(is.message.parts), measured: is.message.measured,
        topics: is.topics.map((t) => [t.seq, t.storey === null ? "(several)" : t.storey || "(no storey)",
                                      t.snaps.length]),
        globalIds: is.rows.map((r) => r.GlobalId),
      })),
    })),
  })),
  heat: { rows: H0.storeys.map((s) => s || "(no storey)"), cols: H0.entities, cells: H0.cells,
          types: H0.types, rowTotals: H0.rowTotals, colTotals: H0.colTotals, total: H0.total },
  fixFirst: V.fixFirst.map((is) => ({ rank: is.rank, id: is.id, entity: is.entity, sub: is.sub,
    rule: is.rule, elements: is.rows.length, types: is.types, storeys: is.storeys })),
};
const text = JSON.stringify(actual, null, 1) + "\n";

if (update) {
  fs.writeFileSync(goldenPath, text);
  console.log("bcf view golden updated: %d element-issues, %d issue types, %d storeys",
              V.total, V.issues.length, V.storeys.length);
  process.exit(0);
}
if (!fs.existsSync(goldenPath)) {
  console.error("no golden yet — create it with: node test/test-bcf-view.js --update");
  process.exit(2);
}
const golden = fs.readFileSync(goldenPath, "utf8");
ok(text === golden, "view model matches test/fixtures/bcf_view.golden.json");
if (text !== golden) {
  const a = text.split("\n"), b = golden.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      console.error("    line %d\n      ours:   %s\n      golden: %s", i + 1, a[i], b[i]);
      break;
    }
  }
  console.error("    if the change is intended: node test/test-bcf-view.js --update");
}

// ── (b) edge cases, made-up data ─────────────────────────────────────────────

// storey names -> rank
const R = {
  "B1": -1, "Basement 1": -1, "Basement 2": -2, "2nd Basement": -2, "Level -1": -1,
  "GF": 0.9, "Ground Floor": 0.9, "1st Storey": 1, "Storey 1": 1, "Level 01": 1, "L2": 2,
  "02": 2, "2nd Storey FL4 Mezz": 2.5, "2nd Storey Mezzanine": 2.5, "L1M": 1.5, "L01M_ARCH": 1.5, "B1M": -0.95,
  "Level 5 Roof Garden": 5, "5th Storey Roof Terrace": 5, "L5 Roof Garden": 5, "Roof Garden": 10001, "02 Roof": 10001, "3rd Storey A": 3.01,
  "3rd Storey B": 3.02, "Storey 3A": 3.01, "Level 3 Transfer": 3.4, "Roof": 10001,
  "RF": 10001, "Upper Roof": 10002, "LMR": 10002, "Lower Roof": 10000,
  "1ST STOREY_ARCH": 1, "Mezzanine": null, "Transfer": null, "Podium": null,
};
for (const [n, want] of Object.entries(R)) {
  const got = rank(n);
  ok(want === null ? got === null : Math.abs(got - want) < 1e-9, "rank " + JSON.stringify(n), got);
}
ok(eq(["Roof", "Upper Roof", "8th Storey", "GF", "B1", "Level -2", "SHD", "Podium", ""].map(storeyCode),
      ["RF", "UR", "8", "G", "B1", "B2", "S", "", ""]), "storey label codes");
ok(storeyCode("Ground Floor Mezzanine") === "GM" && storeyCode("GF A") === "G", "ground mezzanine reads GM");
ok(rank("Roof") < rank("Upper Roof") && rank("Roof") < rank("LMR"), "Roof sits below Upper Roof / LMR");

// order: roof on top, unknowns above ground in first-seen order, basements, then the
// site band, ties in first-seen order
{
  const names = ["Level 01", "B1", "Site", "Podium", "Roof", "1st Storey", "Basement 2", "SHD",
                 "2nd Storey", "Mezzanine", "Upper Roof", "GF", "Foundation", "Level -1",
                 "Existing Site", "LMR", "Pile Cap", "", "Transfer"];
  const o = orderStoreys(names);
  ok(eq(o.order, ["Upper Roof", "LMR", "Roof", "Podium", "Mezzanine", "Transfer", "2nd Storey",
                  "Level 01", "1st Storey", "GF", "B1", "Level -1", "Basement 2",
                  "Site", "SHD", "Foundation", "Existing Site", "Pile Cap"]),
     "storey order: roof family, unknowns first-seen above ground, ties stable, site band last",
     JSON.stringify(o.order));
  ok(eq(o.unplaced, ["Podium", "Mezzanine", "Transfer"]), "unplaced names reported in first-seen order",
     JSON.stringify(o.unplaced));
  ok(o.zone["GF"] === "above" && o.zone["Level -1"] === "below" && o.zone["SHD"] === "site"
     && o.zone["Podium"] === "above", "zones: ground above, Level -1 below, SHD site, unknown above");
  ok(!o.order.includes(""), "a blank Level is not a storey name (it is No storey)");
  ok(eq(orderStoreys(["Level 5", "Storey 1", "Level 1 Site Office"]).order,
        ["Level 5", "Storey 1", "Level 1 Site Office"]), "a numbered name containing 'Site' stays numbered");
  ok(eq(orderStoreys(["3rd Storey B", "3rd Storey A", "4th Storey", "Mezz", "Nth"]).order,
        ["Mezz", "Nth", "4th Storey", "3rd Storey B", "3rd Storey A"]),
     "Nth Storey A/B ordered A below B; unknowns keep first-seen order");
  ok(eq(orderStoreys(["Basement 1", "B1", "Basement"]).order, ["Basement 1", "B1", "Basement"]),
     "B1 / Basement 1 / Basement tie and keep first-seen order");
  ok(eq(orderStoreys(["Basement 2", "2nd Basement", "B3", "Basement 1"]).order,
        ["Basement 1", "Basement 2", "2nd Basement", "B3"]), "basements: 1 above 2 above 3");
  ok(eq(orderStoreys(["B1", "GF", "B2", "B1 Mezzanine"]).order, ["GF", "B1 Mezzanine", "B1", "B2"])
     && storeyCode("B1 Mezzanine") === "B1" && storeyCode("Level -1 Mezz") === "B1",
     "a basement mezzanine sits above its basement and keeps its number");
  ok(eq(orderStoreys(["B1", "L1M", "B2", "L2", "B1M", "L1", "Roof"]).order, ["Roof", "L2", "L1M", "L1", "B1M", "B1", "B2"]),
     "L1M sits between L1 and L2, B1M between B1 and L1");
  ok(eq(orderStoreys(["Roof", "Level 5 Roof Garden", "Level 6", "Level 4"]).order,
        ["Roof", "Level 6", "Level 5 Roof Garden", "Level 4"]) && storeyCode("Level 5 Roof Garden") === "5",
     "a numbered roof garden sits at its own storey, not with the main roof");
  ok(eq(orderStoreys(["8th Storey", "8th Storey Attic", "8th Storey Lower Roof", "8th Storey Roof", "8th Storey LMR", "9th Storey"]).order,
        ["9th Storey", "8th Storey LMR", "8th Storey Roof", "8th Storey Lower Roof", "8th Storey Attic", "8th Storey"])
     && storeyCode("8th Storey Roof") === "8", "a numbered storey's own roof sits above it, in roof-family order");
  ok(eq(orderStoreys(["1st Storey", "Podium", "8th Storey", "Mezzanine", "9th Storey Roof"]).order,
        ["9th Storey Roof", "Podium", "Mezzanine", "8th Storey", "1st Storey"]),
     "names it cannot place stay below a numbered roof");
  ok(rank("FL 45.50 Roof") === 10001, "an elevation in a roof name is not a storey number", rank("FL 45.50 Roof"));
  ok(rank("L5 M&E") === 5 && rank("L5 M/E") === 5 && rank("B1 M&E") === -1 && rank("L1M 104.50") === 1.5,
     "M&E is not a mezzanine, an elevation is not a mezzanine number");
  ok(eq(orderStoreys(["B1", "B1 Water Tank", "L1", "Roof", "Basement 2 Roof Slab"]).order,
        ["Roof", "L1", "B1 Water Tank", "B1", "Basement 2 Roof Slab"]) && storeyCode("B1 Water Tank") === "B1",
     "a basement number beats the roof words");
  for (const [n, code, r] of [["Level B1", "B1", -1], ["Basement Level 1", "B1", -1], ["Storey B2", "B2", -2],
    ["B1A", "B1", -0.999], ["Basement 1M", "B1", -0.95], ["Level B1M", "B1", -0.95], ["Basement Mezzanine", "B1", -0.95],
    ["Basement Water Tank", "B1", -0.915], ["Basement 2nd Storey", "B2", -2], ["First Basement", "B1", -1], ["Second Basement", "B2", -2], ["Second Storey", "2", 2], ["GM", "GM", 1.4], ["GFM", "GM", 1.4],
    ["1M", "1", 1.5], ["Level 1M", "1", 1.5], ["2nd Storey M", "2", 2.5], ["FL1M", "1", 1.5], ["L3B", "3", 3.02],
    ["Level 5 M&E", "5", 5], ["G M&E", "G", 0.9]]) {
    ok(Math.abs(rank(n) - r) < 1e-9 && storeyCode(n) === code, n + " reads " + code, rank(n) + " / " + storeyCode(n));
  }
  ok(eq(orderStoreys(["Podium"]).order, ["Podium"]) && orderStoreys(["Podium"]).zone.Podium === "above",
     "an archive of only unknown names keeps them, above ground");
}

// the 22-message battery: [message, measured, required] or null = must stay plain
const BATTERY = [
  ["Door leaf clear width is 0.812m; the required minimum is 0.850m.", 0.812, 0.85],
  ["Room area 1.982m2 is below the minimum 3.000m2 for this usage.", 1.982, 3],
  ["Remaining uncovered floor area is 12.75 m² across 3 spaces.", null],
  ["remaining area: 1.982m²", null],
  ["Storey name 'L1' does not follow the convention, expected 'Storey 1'.", null],
  ['ObjectType "Generic Model" is not a recognised IFC-SG classification.', null],
  ["Clear width 1,200mm is less than the minimum 1,500mm.", 1200, 1500],
  ["Headroom 1.98 m, required at least 2.0 m", 1.98, 2],
  ["Ramp gradient 1:10 exceeds the maximum 1:12", null],
  ["Riser 180mm exceeds maximum 175mm; tread 260mm", null],
  ["Width of 'M_Single-Flush:0915 x 2134mm' is 0.9m; minimum 0.85m", null],
  ["Clear height 2.1m is not less than 2.4m", null],
  ["Corridor width 1.2m; maximum 1.5m", null],
  ["Element QC003 found on Level 2 with offset 300mm", null],
  ["Area 45 m2 exceeds maximum 40 m2", 45, 40],
  ["Overlap of 0.25 m3 with element 2O2Fr$t4X7Zf8NOew3FLOH", null],
  ["Missing property 'ClearWidth'", null],
  ["Distance 3m to boundary; minimum 4.5m", 3, 4.5],
  ["Slab thickness 150mm less than 0.2m required", null],
  ["Value 12% exceeds the limit 10%", 12, 10],
  ["Opening 600 x 600mm smaller than minimum 750mm", null],
  // parseable by eye, but "required" also sits before the measured value: both look like
  // limits, so it stays plain — a safe miss, never a wrong red number
  ["Minimum 2.4m required; measured 2.1m", null],
];
ok(BATTERY.length === 22, "battery has 22 messages", BATTERY.length);
let wrong = 0, parsed = 0;
for (const [m, mv, rq] of BATTERY) {
  const p = measure(m);
  if (p) parsed += 1;
  const bad = p && (mv === null || p.measured !== mv || p.required !== rq);
  if (bad) wrong += 1;
  // exact: a parse where one is expected, plain where plain is expected
  ok(mv === null ? p === null : (p && p.measured === mv && p.required === rq),
     "measure " + JSON.stringify(m), p ? p.measured + " vs " + p.required : "plain");
}
ok(wrong === 0, "zero wrong parses in the battery", wrong);
// units: the "really fails its limit" guard compares in one base unit
ok(measure("Offset 300mm exceeds maximum 0.5m") === null, "300mm vs maximum 0.5m does not exceed it: plain");
ok(measure("Offset 600mm exceeds maximum 0.5m")?.measured === 600, "600mm vs maximum 0.5m does exceed it: parsed");
ok(measure("Width 0.8m is less than the minimum 900mm")?.measured === 0.8, "0.8m vs minimum 900mm fails it: parsed");
ok(measure("Area 1.9 sq. m is below the minimum 3 m2")?.measured === 1.9, "sq. m and m2 are one unit: parsed");
ok(parsed === 7, "7 of 22 battery messages parse (the rest stay plain)", parsed);

// the red span lands on the measured value even when the limit comes first
{
  const m = issueMessage(["Maximum 40 m2 exceeded: area is 45 m2"]);
  ok(eq(m.parts, [{ t: "text", s: "Maximum " }, { t: "lim", s: "40 m2" },
                  { t: "text", s: " exceeded: area is " }, { t: "v", s: "45 m2" }]),
     "limit-first message: limit and measured value each in their own span", JSON.stringify(m.parts));
}

// ranges across topics: every topic must parse, one unit, one limit
ok(eq(range(["Area 45 m2 exceeds maximum 40 m2", "Area 41 m2 exceeds maximum 40 m2"]) &&
      [range(["Area 45 m2 exceeds maximum 40 m2", "Area 41 m2 exceeds maximum 40 m2"]).lo,
       range(["Area 45 m2 exceeds maximum 40 m2", "Area 41 m2 exceeds maximum 40 m2"]).hi], [41, 45]),
   "range lo/hi across topics");
ok(range(["Area 45 m2 exceeds maximum 40 m2", "Corridor width 1.2m; maximum 1.5m"]) === null,
   "range is null when one topic does not parse");
ok(range(["Area 45 m2 exceeds maximum 40 m2", "Area 48 m2 exceeds maximum 42 m2"]) === null,
   "range is null when the limit differs between topics");
{
  const two = issueMessage(["Door leaf clear width is 0.812m; the required minimum is 0.850m.",
                            "Door leaf clear width is 0.782m; the required minimum is 0.850m."]);
  ok(partsText(two.parts) === "Door leaf clear width is [v:0.782–0.812m]; the required minimum is [lim:0.850m].",
     "two-value issue across topics shows the low–high range in red", partsText(two.parts));
  // one quantity is never a measurement: the lone number is often the limit itself
  const lone = issueMessage(["Clear width is below 850mm", "Clear width is below 850mm"]);
  ok(eq(lone.parts, [{ t: "text", s: "Clear width is below 850mm" }]) && lone.measured === null,
     "single-quantity message across two topics renders plain", JSON.stringify(lone));
  ok([two, lone, issueMessage(["remaining area: 1.982m²", "remaining area: 2.5m²"]), issueMessage([])]
       .every((m) => !("across" in m)) && V.issues.every((i) => !("across" in i.message)),
     "issueMessage() output never carries an 'across' field");
  const mixed = issueMessage(["Area 45 m2 exceeds maximum 40 m2", "Area 45 m2 within limits"]);
  ok(mixed.measured === null && !mixed.parts.some((p) => p.t === "v"),
     "two-value: a topic that does not parse leaves the message plain");
  ok(eq(issueMessage(["It isn't 'Door A' or 'B'"]).parts.filter((p) => p.t === "code").map((p) => p.s), ["Door A", "B"]),
     "an apostrophe inside a word opens no code span");
}

// received date: earliest topic CreationDate; none -> null
{
  const mk = (d, extra = "") => ENC.encode(`<?xml version="1.0"?><Markup><Topic Guid="x"><Title>T</Title>`
    + (d ? `<CreationDate>${d}</CreationDate>` : "") + `</Topic>${extra}</Markup>`);
  ok(receivedDate({ "a/markup.bcf": mk("2026-08-30T10:00:00+08:00"), "b/markup.bcf": mk("2026-08-30T01:30:00Z"),
                    "c/markup.bcf": mk(null) }) === "2026-08-30T01:30:00Z",
     "received = earliest CreationDate across topics (offsets compared as instants)");
  ok(receivedDate({ "a/markup.bcf": mk(null, "<Comment><CreationDate>2020-01-01T00:00:00Z</CreationDate></Comment>") }) === null,
     "a CreationDate outside the Topic is not the topic's");
  const t0 = performance.now();
  const huge = receivedDate({ "a/markup.bcf": ENC.encode("<Markup>" + "<Topic ".repeat(200000) + "<CreationDate>2026-01-01T00:00:00Z</CreationDate>") });
  const ms = performance.now() - t0;
  ok(huge === null && ms < 500, "a markup.bcf with no closing </Topic> (1.4 MB of '<Topic ') reads fast and gives null", ms.toFixed(0) + " ms");
  ok(receivedDate({ "a/markup.bcf": mk("not a date") }) === null, "an unreadable CreationDate is ignored");
  ok(V.received === null, "the fixture carries no CreationDate (page falls back to the file date)");
}

ok(eq([0, 1, 2, 3, 5, 6, 9, 10, 14, 15, 99].map(band), [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]),
   "heat-map bands 0 · 1–2 · 3–5 · 6–9 · 10–14 · 15+");

// the model filter: a Set like the agency filter, counted across its own filter
{
  const f0 = noFilter();
  ok(f0.md instanceof Set && f0.md.size === 0 && !isFiltering(f0), "noFilter().md is an empty Set");
  ok(eq(V.models, ["ARC_BlockA.ifc", "ARC_Site.ifc"]), "fixture carries two models", JSON.stringify(V.models));
  const mc = (f) => countBy(V, f, "Model", "md");
  ok(mc(f0).get("ARC_BlockA.ifc") === 10 && mc(f0).get("ARC_Site.ifc") === 1, "model counts unfiltered: 10 and 1",
     JSON.stringify([...mc(f0)]));
  const one = { ...noFilter(), md: new Set(["ARC_Site.ifc"]) };
  ok(isFiltering(one), "a model choice is filtering");
  ok(filtered(V, one).total === 1 && heat(V, one).total === 1, "md={ARC_Site.ifc}: log total 1, heat total 1",
     filtered(V, one).total + " / " + heat(V, one).total);
  ok(mc(one).get("ARC_BlockA.ifc") === 10 && mc(one).get("ARC_Site.ifc") === 1,
     "model counts stay 10 and 1 while one model is chosen (across their own filter)");
  ok(V.rows.every((r) => matches(r, one, "md")) && countBy(V, one, "Agency", "ag").size > 0
     && [...countBy(V, one, "Agency", "ag").values()].reduce((a, b) => a + b, 0) === 1,
     "agency tiles follow the model filter");
  const both = { ...noFilter(), md: new Set(V.models) };
  ok(filtered(V, both).total === 11 && heat(V, both).total === 11, "both models chosen: total 11");
  const ag = V.rows.find((r) => r.Model === "ARC_Site.ifc").Agency;
  const withAg = { ...noFilter(), ag: new Set([ag]) };
  const want = (m) => V.rows.filter((r) => r.Agency === ag && r.Model === m).length;
  ok(mc(withAg).get("ARC_BlockA.ifc") === (want("ARC_BlockA.ifc") || undefined) && mc(withAg).get("ARC_Site.ifc") === 1
     && want("ARC_BlockA.ifc") < 10, "model counts respect the agency filter", JSON.stringify([...mc(withAg)]));
  const legacy = { ag: new Set(), st: null, ent: null, q: "" };
  let threw = false;
  try { ok(V.rows.every((r) => matches(r, legacy)) && !isFiltering(legacy) && filtered(V, legacy).total === 11,
           "a filter without an md key is no model filter"); }
  catch (e) { threw = true; }
  ok(!threw, "a filter without an md key does not throw");
  const blank = { ...V.rows[0], Model: "" };
  ok(!matches(blank, one) && matches(blank, noFilter()), "a blank-Model row fails a model filter, passes none");
}

// ── (c) reconciliation, every filter combination ─────────────────────────────

/** RFC 4180 reader for what bcf-core writes (quoted fields, doubled quotes, LF). */
function readCsv(s) {
  const out = [];
  let row = [], f = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f); out.push(row); row = []; f = ""; }
    else f += c;
  }
  return out;
}
// the filter, written again from the spec rather than imported, so the two can disagree
const FIELDS = ["GlobalId", "Name", "Message", "RuleId", "ObjectType", "Code", "IfcEntity", "PredefinedType", "Level"];
const csvMatch = (r, f) => (!f.ag.size || f.ag.has(r.Agency)) && (!f.md.size || f.md.has(r.Model))
  && (f.st === null || r.Level === f.st)
  && (f.ent === null || r.IfcEntity === f.ent)
  && (!f.q || FIELDS.some((c) => r[c].toLowerCase().includes(f.q.toLowerCase())));
const subsets = (xs) => xs.reduce((acc, x) => acc.concat(acc.map((s) => [...s, x])), [[]]);
const QS = ["", "door", "0QSPCE", "l1", "ZZZ-nothing", "qc003b-000101"];

/** Every filter combination over a row set: heat == log == CSV rows. Returns combos run. */
function reconcile(rowsIn, label) {
  const W = buildView(rowsIn, files);
  const table = readCsv(new TextDecoder().decode(csvBytes(rowsIn)));
  ok(eq(table[0], COLUMNS), label + ": CSV header is the frozen 15 columns");
  const csvRows = table.slice(1).map((cells) => Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i]])));
  const H = heat(W, noFilter());
  ok(csvRows.length === W.total, label + ": unfiltered view total == CSV rows", W.total + " vs " + csvRows.length);
  ok(filtered(W, noFilter()).total === csvRows.length && H.total === csvRows.length,
     label + ": unfiltered log total == heat-map total == CSV rows");
  ok(H.rowTotals.reduce((a, b) => a + b, 0) === H.total && H.colTotals.reduce((a, b) => a + b, 0) === H.total
     && H.cells.flat().reduce((a, b) => a + b, 0) === H.total, label + ": heat-map rows, columns and cells all sum to the total");
  ok(W.issues.reduce((a, i) => a + i.rows.length, 0) === W.total, label + ": every row sits in exactly one issue type");
  let combos = 0, bad = 0;
  const MDS = [[], ...W.models.map((m) => [m]), W.models];
  for (const ag of subsets(W.agencies)) for (const md of MDS) for (const st of [null, ...W.storeys.map((x) => x.name)])
  for (const ent of [null, ...W.entities.map((e) => e.name)]) for (const q of QS) {
    const f = { ag: new Set(ag), md: new Set(md), st, ent, q };
    const L = filtered(W, f);
    const Hf = heat(W, f);
    const want = csvRows.filter((r) => csvMatch(r, f)).length;
    const listed = L.sections.flatMap((x) => x.panels.flatMap((p) => p.items.flatMap((i) => i.rows)));
    const fine = L.total === want && selectionCount(Hf, f) === want && listed.length === want
      && new Set(listed).size === listed.length && listed.every((r) => matches(r, f))
      && Hf.total === csvRows.filter((r) => csvMatch(r, { ...f, st: null, ent: null })).length;
    combos += 1;
    if (!fine) {
      bad += 1;
      if (bad <= 3) console.error("    mismatch ag=%j md=%j st=%j ent=%j q=%j: log %d, heat %d, csv %d",
                                  ag, md, st, ent, q, L.total, selectionCount(Hf, f), want);
    }
  }
  ok(bad === 0, `${label}: reconciliation over ${combos} filter combinations: heat == log == CSV`, bad + " mismatched");
  return combos;
}

let combos = reconcile(rows, "fixture");

// a blank IfcEntity is an entity of its own: filtering by it (ent === "") must equal its
// CSV rows, not fall through to "no entity filter"
{
  const blankRows = rows.slice(0, 2).map((r, k) => ({ ...r, IfcEntity: "", GlobalId: "0QBLNK000" + k + "$".repeat(12) }));
  const mixed = [...rows, ...blankRows];
  combos += reconcile(mixed, "with blank-entity rows");
  const W = buildView(mixed, files);
  const f = { ...noFilter(), ent: "" };
  ok(isFiltering(f) && filtered(W, f).total === 2 && selectionCount(heat(W, f), f) === 2,
     "filter by the blank entity shows exactly its 2 rows", filtered(W, f).total);
  ok(entityName("") === "—" && entityName("IfcDoor") === "IfcDoor", "a blank entity is labelled —");
}

if (failed) {
  console.error("FAIL — %d of %d bcf-view checks failed", failed, failed + passed);
  process.exit(1);
}
console.log("PASS — bcf-view: golden, %d checks, %d filter combinations reconciled", passed, combos);
