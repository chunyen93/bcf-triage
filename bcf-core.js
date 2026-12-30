/* CORENET X Model Checker .bcfzip -> mc_issues rows, CSV, workbook, snapshots.
 *
 * Ported from reference/parse_bcfzip.py, which stays in the repo as the reference: the CSV
 * this writes must be byte-identical to the CSV that script writes for the same archive
 * (test/test-bcf.js asserts exactly that against test/fixtures/mc_issues.golden.csv).
 * Schema v2 is FROZEN — reference/bcf-csv-standard.md is the contract, and Dynamo graphs
 * read it. Never rename a column, never reorder one.
 *
 * This file is logic only, with no DOM in it, so the browser page (app.js), the headless
 * runner (convert.js) and the test all drive the SAME code. ExcelJS is passed in rather
 * than imported for the same reason.
 *
 * fflate is imported from vendor/ because that one file works unchanged in both runtimes,
 * so the unzip path is shared too.
 */

import { unzipSync, zipSync } from "./vendor/fflate.js";

export const COLUMNS = ["IssueKey", "GlobalId", "RuleId", "Agency", "IfcEntity",
                        "PredefinedType", "ObjectType", "Level", "Name", "Message",
                        "StampText", "Code", "TopicGuid", "Model", "Description"];

/** The workbook's entity sheets, for a person reading them: where the element is and which
 *  model it is in come first, the other 12 follow in Schema v2 order. The CSV is NOT
 *  affected — COLUMNS above is the frozen contract, this is only how the xlsx lays it out
 *  (in Schema v2 order Model is the 14th column, a long scroll from its filter). */
const FIRST = ["Level", "Name", "Model"];
export const SHEET_COLUMNS = [...FIRST, ...COLUMNS.filter((c) => !FIRST.includes(c))];

// Size caps on an archive this tab is asked to read (a zip bomb must end in a message,
// not a crashed tab). A real Model Checker export is a few hundred MB, mostly snapshot
// PNGs that are already compressed, so its unpacked size stays close to its file size.
//   MAX_FILE_BYTES  1 GiB: ~3x the 292 MB synthetic test, ~7x the largest real export
//                   seen (136 MB); the browser holds the whole file in memory.
//   MAX_ENTRY_BYTES 128 MiB: the biggest legitimate entry is one snapshot image, a few MB.
//   MAX_TOTAL_BYTES 2 GiB: twice the file cap, room for the JSON/XML that does compress.
export const MAX_FILE_BYTES = 1024 ** 3;
export const MAX_ENTRY_BYTES = 128 * 1024 ** 2;
export const MAX_TOTAL_BYTES = 2 * 1024 ** 3;

const DEC = new TextDecoder("utf-8");      // drops a byte-order mark, as Python's utf-8-sig does
const ENC = new TextEncoder();

// Code-unit order, which is what Python's tuple sort gives for the BMP text a checker
// emits. Never localeCompare: its answer depends on the machine's locale, and the sort
// order is part of the frozen contract.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The topic folder an entry sits in — "<guid>/mc.json" -> "<guid>". */
function folderOf(name) {
  const cut = name.lastIndexOf("/");
  return cut < 0 ? name : name.slice(0, cut);
}

// ── the key ──────────────────────────────────────────────────────────────────

/** Strip volatile numbers so the same issue matches across checker cycles. */
export function normMsg(msg) {
  return String(msg || "").replace(/[\d.,]+/g, "#").trim();
}

/** sha1(GlobalId|RuleId|digit-stripped Message)[:10] — the primary key Dynamo stamps. */
export async function issueKey(globalId, ruleId, msg) {
  const raw = globalId + "|" + ruleId + "|" + normMsg(msg);
  const digest = await crypto.subtle.digest("SHA-1", ENC.encode(raw));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 10);
}

// ── markup.bcf ───────────────────────────────────────────────────────────────
// The page has no DOMParser in Node and the workbook is written in both places, so the
// Description is read by ONE small extractor rather than a parser per runtime. It handles
// what a markup.bcf actually contains: a BOM, the five predefined entities, numeric
// references (&#178;), CRLF line ends, and CDATA.

/** Raw inner XML of the first <tag …>…</tag>, or null when there is no such element. */
function innerXml(xml, tag) {
  // [^<>]: with "<" allowed, a file of unclosed "<Topic " is rescanned to its end each time
  const open = new RegExp("<" + tag + "(\\s[^<>]*)?>").exec(xml);
  if (!open) return null;
  const rest = xml.slice(open.index + open[0].length);
  const close = new RegExp("</" + tag + "\\s*>").exec(rest);
  return close ? rest.slice(0, close.index) : null;
}

// the characters XML 1.0 allows; a reference to any other stays as text
const XML_CHAR = /^[\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]$/u;
const ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
/** One pass, so "&amp;lt;" ends up as "&lt;" rather than as "<". */
function decodeEntities(s) {
  return s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|quot|apos|amp));/g, (all, hex, dec, name) => {
    if (name) return ENTITIES[name];
    const n = hex ? parseInt(hex, 16) : Number(dec);
    const c = n <= 0x10FFFF ? String.fromCodePoint(n) : "";
    return XML_CHAR.test(c) ? c : all;
  });
}

/** Element text as ElementTree hands it over: CDATA verbatim, entities decoded around it. */
function decodeXmlText(raw) {
  let out = "", at = 0;
  for (;;) {
    const start = raw.indexOf("<![CDATA[", at);
    if (start < 0) return out + decodeEntities(raw.slice(at));
    out += decodeEntities(raw.slice(at, start));
    const end = raw.indexOf("]]>", start);
    if (end < 0) return out + raw.slice(start + 9);        // unterminated: take the rest
    out += raw.slice(start + 9, end);
    at = end + 3;
  }
}

/** The topic's <Topic><Description> text, or "" when the file has none. */
export function topicDescription(bytes) {
  // an XML parser reads CRLF as LF, so the reference's Description never holds a CR
  const topic = innerXml(DEC.decode(bytes).replace(/\r\n?/g, "\n"), "Topic");
  if (topic === null) return "";
  const desc = innerXml(topic, "Description");
  return desc === null ? "" : decodeXmlText(desc).trim();
}

// ── parsing ──────────────────────────────────────────────────────────────────

/** mc.json is double-encoded (a JSON string holding JSON). null when it cannot be read —
 *  a topic nobody can parse is skipped, because one bad folder must not lose the run. */
function readMc(bytes) {
  try {
    let d = JSON.parse(DEC.decode(bytes).replace(/^\uFEFF/, ""));     // a second byte-order mark
    if (typeof d === "string") d = JSON.parse(d);
    return d && typeof d === "object" && !Array.isArray(d) ? d : null;
  } catch {
    return null;
  }
}

/** {zip entry name: bytes} -> mc_issues rows, sorted and deduped as the schema demands. */
export async function parseFiles(files) {
  const names = Object.keys(files);

  const descs = new Map();
  for (const name of names) {
    if (name.endsWith("markup.bcf")) descs.set(folderOf(name), topicDescription(files[name]));
  }

  const rows = [];
  for (const name of names) {
    if (!name.endsWith("mc.json")) continue;
    const d = readMc(files[name]);
    if (!d) continue;
    const code = d.sequenceCode || "";
    const ruleId = code.includes("-") ? code.split("-")[0] : code;
    const msg = (d.data || {}).Description || "";
    const agency = d.agency || "";
    const stamp = (ruleId + " | " + agency + " | " + msg).slice(0, 250);
    const desc = descs.get(folderOf(name)) || "";
    const elements = Array.isArray(d.elements) ? d.elements : [];
    for (const e of elements) {
      if (!e || typeof e !== "object") continue;
      rows.push({
        IssueKey: "",                       // filled after the sort, it plays no part in it
        GlobalId: e.globalId || "",
        RuleId: ruleId,
        Agency: agency,
        IfcEntity: e.productTypeName || "",
        PredefinedType: e.predefinedType || "",
        ObjectType: e.objectType || "",
        Level: e.storey || "",
        Name: e.longName || "",
        Message: msg,
        StampText: stamp,
        Code: code,
        TopicGuid: d.id || "",
        Model: e.model || "",
        Description: desc,
      });
    }
  }

  // Deterministic order first, then dedupe first-wins: two rows that collapse to the same
  // IssueKey differ only in the volatile fields (the run sequence, the measured value),
  // and the one that survives has to be the same one every time.
  rows.sort((a, b) => cmp(a.GlobalId, b.GlobalId) || cmp(a.RuleId, b.RuleId)
                   || cmp(normMsg(a.Message), normMsg(b.Message)));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    r.IssueKey = await issueKey(r.GlobalId, r.RuleId, r.Message);
    if (seen.has(r.IssueKey)) continue;
    seen.add(r.IssueKey);
    out.push(r);
  }
  return out;
}

const MB = (n) => Math.round(n / 1024 ** 2) + " MB";

/** fflate unzipSync `filter`: throws once one entry, or the running total, claims more than
 *  the caps above. unzipBcf runs it over every entry before anything is inflated. fflate sizes each inflate buffer from
 *  originalSize and never grows it, so the declared size is what gets allocated; `size`
 *  is counted too, because stored entries are copied by their compressed size. */
export function sizeGuard() {
  let total = 0;
  return (entry) => {
    const n = Math.max(entry.size || 0, entry.originalSize || 0);
    if (n > MAX_ENTRY_BYTES) {
      throw new Error("the archive entry " + entry.name + " unpacks to " + MB(n)
                      + ", more than the " + MB(MAX_ENTRY_BYTES) + " limit for one entry");
    }
    total += n;
    if (total > MAX_TOTAL_BYTES) {
      throw new Error("the archive unpacks to more than " + MB(MAX_TOTAL_BYTES)
                      + ", the limit for one .bcfzip");
    }
    return true;
  };
}

const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bytes) {
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

/** The CRC-32 of every entry, in directory order: fflate reads the directory but neither
 *  checks nor hands out the CRC. Finds the directory the way unzipSync does. */
function directoryCrcs(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (v.getUint32(end, true) !== 0x06054b50) end -= 1;
  let at = v.getUint32(end + 16, true);
  if (end >= 20 && v.getUint32(end - 20, true) === 0x07064b50) {       // ZIP64
    const z = Number(v.getBigUint64(end - 12, true));
    if (v.getUint32(z, true) === 0x06064b50) at = Number(v.getBigUint64(z + 48, true));
  }
  const out = [];
  while (at + 46 <= bytes.length && v.getUint32(at, true) === 0x02014b50) {
    out.push(v.getUint32(at + 16, true));
    at += 46 + v.getUint16(at + 28, true) + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return out;
}

/** Unzip a .bcfzip into {entry name: bytes}, within the size caps. The files the rows come
 *  from must match their CRC, so damage ends in a message and never in a missing or altered
 *  row; a damaged snapshot costs only that picture. */
export function unzipBcf(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const guard = sizeGuard(), names = [];
  let packed = 0;
  unzipSync(bytes, { filter: (entry) => {          // sizes only: nothing is inflated here
    guard(entry);
    packed += entry.size;
    if (packed > bytes.length) throw new Error("the archive's entries overlap");
    names.push(entry.name);
    return false;
  } });
  const crcs = directoryCrcs(bytes);
  if (crcs.length !== names.length) throw new Error("the archive's file list is damaged");
  const files = unzipSync(bytes);
  // a Map, so for a name listed twice the last entry counts, as it does in files
  for (const [name, crc] of new Map(names.map((n, i) => [n, crcs[i]]))) {
    if (/(mc\.json|markup\.bcf)$/.test(name) && crc32(files[name]) !== crc) {
      throw new Error("the archive entry " + name + " is damaged");
    }
  }
  return files;
}

/** The whole read: archive bytes in, rows plus the raw entries out. */
export async function parseBcfzip(bytes) {
  const files = unzipBcf(bytes);
  return { files, rows: await parseFiles(files) };
}

// ── outputs ──────────────────────────────────────────────────────────────────

// A cell starting with one of these is run as a formula by Excel; a plain number is not.
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[-+]?[0-9]*\.?[0-9]+$/;

/** Python's csv writer on QUOTE_MINIMAL: quote a field only when it holds the delimiter,
 *  a quote or a line break, and double an embedded quote. LF endings, no trailing blank
 *  line beyond the final one. Before that, a field Excel would run as a formula gets a
 *  leading ' (CSV/formula injection: .bcfzip text is untrusted); plain numbers such as
 *  -100 stay as they are. Identical to parse_bcfzip.csv_safe. */
export function toCsv(rows, columns = COLUMNS) {
  const field = (v) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [columns.map(field).join(",")];
  for (const r of rows) lines.push(columns.map((c) => field(r[c])).join(","));
  return lines.join("\n") + "\n";
}

/** UTF-8, no BOM — the encoding half of the same contract. */
export function csvBytes(rows, columns = COLUMNS) {
  return ENC.encode(toCsv(rows, columns));
}

const IMAGE = /\.(png|jpe?g)$/i;

/** {file name: bytes} for the snapshot zip: every image in every topic folder, named
 *  after the topic that holds it, extras suffixed _2, _3. Bytes are the archive's own.
 *  The name is the folder's LAST path segment only, and an entry with a ".." segment or
 *  no folder name is skipped, so an output name can never climb out of the zip. */
export function snapshotEntries(files) {
  const out = {};
  const taken = new Map();
  for (const name of Object.keys(files)) {
    const ext = IMAGE.exec(name);
    if (!ext || !name.includes("/")) continue;
    const parts = name.split(/[\\/]/);
    const folder = parts[parts.length - 2];
    if (!folder || parts.includes("..")) continue;
    const n = (taken.get(folder) || 0) + 1;
    taken.set(folder, n);
    out[folder + (n > 1 ? "_" + n : "") + "." + ext[1].toLowerCase()] = files[name];
  }
  return out;
}

/** Stored, never re-compressed: the point of the zip is that the images come out of it
 *  byte-for-byte as they went into the .bcfzip. */
export function zipSnapshots(entries) {
  return zipSync(entries, { level: 0 });
}

// Long text WRAPS (WRAP) inside narrower columns, so a row reads without scrolling sideways;
// GlobalId (22 chars) and TopicGuid (36) stay wide enough never to wrap. No width may be 9:
// ExcelJS treats 9 as its default and drops it from the file (Agency was 9 and never stuck).
const WIDTHS = { IssueKey: 12, GlobalId: 24, RuleId: 10, Agency: 10, IfcEntity: 24,
                 PredefinedType: 16, ObjectType: 28, Level: 16, Name: 30, Message: 40,
                 StampText: 36, Code: 15, TopicGuid: 38, Model: 30, Description: 45,
                 Issues: 10 };
const WRAP = new Set(["Name", "ObjectType", "Message", "StampText", "Description"]);
const LINK = { color: { argb: "FF0563C1" }, underline: true };
// Header: white bold text on teal.
const HEAD = { font: { bold: true, color: { argb: "FFFFFFFF" } },
               fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E8C7C" } },
               alignment: { vertical: "middle" } };
const RULE = { bottom: { style: "thin", color: { argb: "FFD9D9D9" } } };
// Shared style objects, one per column kind: no per-cell allocation on 60,000-row sheets.
// No fills on data rows — zebra banding goes wrong once a filter hides rows.
const CELL = { alignment: { vertical: "top" }, border: RULE };
const CELL_WRAP = { alignment: { vertical: "top", wrapText: true }, border: RULE };
const COUNT = { alignment: { horizontal: "right" }, numFmt: "#,##0", border: RULE };
/** A blank IfcEntity is a legitimate row (the checker named no product type), but ExcelJS
 *  refuses an empty sheet name — one such row used to fail the whole download. */
const NO_ENTITY = "(no entity)";
const entityLabel = (ent) => ent || NO_ENTITY;
const sheetNameOf = (ent) => entityLabel(ent).slice(0, 31);

/** Summary + one sheet per IFC entity. Sheet names and order, the Summary, the back-link
 *  row, the header row and the freeze are parse_bcfzip.write_xlsx's. Two things are the
 *  browser's own: the entity sheets' COLUMN ORDER (SHEET_COLUMNS — the Python reference
 *  still writes Schema v2 order) and the styling — filters, the accent header, wrapped
 *  long text, row rules.
 *  Workbook = the ExcelJS Workbook class, passed in by the caller. */
export function buildWorkbook(rows, Workbook) {
  const wb = new Workbook();
  const entities = [...new Set(rows.map((r) => r.IfcEntity))].sort(cmp);

  // Summary: counts per IfcEntity/Agency/RuleId, the entity cell linking to its sheet.
  // The tuple stays in the value — a joined key would have to be split back apart.
  const ws = wb.addWorksheet("Summary");
  ["IfcEntity", "Agency", "RuleId", "Issues"].forEach((h, i) => {
    ws.getCell(1, i + 1).value = h;
  });
  const counts = new Map();
  for (const r of rows) {
    // NUL joins the parts: no checker field holds one, so grouping is exact
    const k = r.IfcEntity + "\u0000" + r.Agency + "\u0000" + r.RuleId;
    const hit = counts.get(k);
    if (hit) hit.n += 1;
    else counts.set(k, { key: [r.IfcEntity, r.Agency, r.RuleId], n: 1 });
  }
  const lines = [...counts.values()].sort((a, b) => cmp(a.key[0], b.key[0])
    || cmp(a.key[1], b.key[1]) || cmp(a.key[2], b.key[2]));
  let row = 1;
  for (const line of lines) {
    row += 1;
    const cell = ws.getCell(row, 1);
    cell.value = { text: entityLabel(line.key[0]),
                   hyperlink: "#'" + sheetNameOf(line.key[0]) + "'!A1" };
    cell.style = { font: LINK, border: RULE };
    ws.getCell(row, 2).value = line.key[1];
    ws.getCell(row, 3).value = line.key[2];
    ws.getCell(row, 4).value = line.n;
    ws.getCell(row, 2).style = ws.getCell(row, 3).style = { border: RULE };
    ws.getCell(row, 4).style = COUNT;
  }
  ws.autoFilter = "A1:D" + row;    // the data only: blank row and TOTAL stay outside
  row += 2;                        // the blank row the reference leaves before the total
  ws.getCell(row, 1).value = "TOTAL";
  ws.getCell(row, 2).value = "";
  ws.getCell(row, 3).value = "";
  ws.getCell(row, 4).value = rows.length;
  for (let c = 1; c <= 4; c++) {
    ws.getCell(row, c).style = { font: { bold: true }, border: { top: { style: "thin" } },
                                 ...(c === 4 ? { alignment: COUNT.alignment,
                                                 numFmt: COUNT.numFmt } : {}) };
  }

  // One sheet per entity: back-link on row 1, header on row 2, data from row 3.
  for (const ent of entities) {
    const sheet = wb.addWorksheet(sheetNameOf(ent));
    const back = sheet.getCell(1, 1);
    back.value = { text: "← Back to Summary", hyperlink: "#Summary!A1" };
    back.font = { ...LINK, bold: true };
    SHEET_COLUMNS.forEach((c, i) => { sheet.getCell(2, i + 1).value = c; });
    const styles = SHEET_COLUMNS.map((c) => (WRAP.has(c) ? CELL_WRAP : CELL));
    const mine = rows.filter((r) => r.IfcEntity === ent)
      .sort((a, b) => cmp(a.Level, b.Level) || cmp(a.Name, b.Name) || cmp(a.RuleId, b.RuleId));
    mine.forEach((r, i) => {
      SHEET_COLUMNS.forEach((c, j) => {
        const cell = sheet.getCell(i + 3, j + 1);
        cell.value = r[c];
        cell.style = styles[j];
      });
    });
    // every column filters, so the Model column gets its dropdown too
    sheet.autoFilter = "A2:" + String.fromCharCode(64 + SHEET_COLUMNS.length) + (mine.length + 2);
  }

  // accent header, frozen above it, and the widths that make the sheet readable
  for (const sheet of wb.worksheets) {
    const hdr = sheet.name === "Summary" ? 1 : 2;
    sheet.getRow(hdr).eachCell((cell, col) => {
      sheet.getColumn(col).width = WIDTHS[cell.value] || 14;
      cell.style = HEAD;
    });
    sheet.views = [{ state: "frozen", ySplit: hdr }];
  }
  return wb;
}

/** The counts convert.js prints. */
export function summarise(rows) {
  const counts = new Map();
  for (const r of rows) counts.set(r.IfcEntity, (counts.get(r.IfcEntity) || 0) + 1);
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).slice(0, 3);
  return { total: rows.length, entities: counts.size, top };
}

/** YYYYMMDD — the date the file is named after is the day it was asked for. */
export function dateStamp(when = new Date()) {
  return String(when.getFullYear()) + String(when.getMonth() + 1).padStart(2, "0")
       + String(when.getDate()).padStart(2, "0");
}
