/* The overview's view model: grouping, storey order, heat map, Fix first,
 * measured values, received date. Pure functions over bcf-core's rows and the archive's
 * entry map; no DOM, so test/test-bcf-view.js drives the same code the page does.
 *
 * bcf-core.js stays the frozen contract (CSV / xlsx / snapshot zip, Schema v2). Nothing in
 * here feeds those downloads: they are always the whole archive. Only the PDF prints this view.
 *
 * Conservative by design: a storey name it cannot place keeps first-seen order above
 * ground, and a message it is not sure of stays plain. A wrong red number is worse than
 * no red number.
 */

import { normMsg } from "./bcf-core.js";

// Code-unit order, as bcf-core sorts: never localeCompare, whose answer is the machine's.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const DEC = new TextDecoder("utf-8");

// ── storey order ─────────────────────────────────────────────────────────────
// `Level` is a storey NAME only: the archive carries no elevation. Order comes from the
// name, built on Quality Check Rules Table 6A plus common variants.

const ORD = "(\\d+)(?:ST|ND|RD|TH)?";
const WORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7,
               eighth: 8, ninth: 9, tenth: 10 };

/** Table 6A names are "<base>_<free suffix>": only the base orders. */
const base = (raw) => String(raw || "").trim().split("_")[0].trim().toUpperCase()
  .replace(/\s+/g, " ");

/** A numbered storey's own roof ("8th Storey Roof"): the top of that storey, in roof-family
 *  order. Only when the name ends there: "Level 5 Roof Garden" is a place on 5. Else 0. */
const OWN_ROOF = [[/\b(?:UPPER ROOF|TOP ROOF|ROOF 2|LIFT MOTOR ROOM|LMR|WATER TANK)\W*$/, 0.85],
                  [/\bLOWER ROOF\W*$/, 0.75], [/\bROOF\W*$/, 0.8], [/\bATTIC\W*$/, 0.7]];
const ownRoof = (s) => (OWN_ROOF.find(([re]) => re.test(s)) || [null, 0])[1];

/** "M" for mezzanine after a storey number: "L1M", "1M", "Level B1M", "2nd Storey M"; not "L5 M&E". */
const SHORT_MEZZ = new RegExp("^((?:(?:BASEMENT|LEVEL|LVL|STOREY|STORY|FLOOR|FLR|FL|B|L|F) ?){0,2}-?\\d+"
  + "|" + ORD + " (?:STOREY|STORY|LEVEL|FLOOR)) ?M\\b(?! ?[&/+])");

/** Storey name -> a number, higher = further up; null when the name cannot be placed. */
export function rank(raw) {
  let s = base(raw);
  if (!s) return null;
  for (const [w, n] of Object.entries(WORD)) {
    s = s.replace(new RegExp("\\b" + w.toUpperCase() + "\\b( BASEMENT\\b)?"), (all, bsmt) => (bsmt ? "BASEMENT " + n : String(n)));
  }
  s = s.replace(SHORT_MEZZ, "$1 MEZZ").replace(/^GF? ?M\b(?! ?[&\/+])/, "G MEZZ");

  // fractional nudges within one storey number: letter A/B…, mezzanine, transfer
  const nudge = (rest) => {
    let f = 0;
    const letter = /^\s*(?:\d+)?([A-H])\b/.exec(rest);       // "3rd Storey A", "Storey 3A"
    if (letter) f += (letter[1].charCodeAt(0) - 64) * 0.01;
    if (ownRoof(rest)) return f + ownRoof(rest);
    // a mezzanine number, not an elevation: "L1 Mezz 2", never "L1 Mezz 104.50"
    if (/\bMEZZ(?:ANINE)?\b|\bMEZ\b/.test(rest)) f += 0.5 + (+(/\bMEZZ(?:ANINE)?\s+(\d{1,2})(?![\d.])/.exec(rest) || [0, 0])[1]) * 0.01;
    if (/\bTRANSFER\b/.test(rest)) f += 0.4;
    return f;
  };

  // numbered: the FIRST number tied to a storey word — "2nd Storey FL4 Mezz" is 2, not 4
  const pats = [
    new RegExp("^" + ORD + " (?:STOREY|STORY|LEVEL|FLOOR)\\b"),
    /^(?:STOREY|STORY|LEVEL|LVL|FLOOR|FLR)\s*(-?\d+)/,
    /^(?:L|FL|F)\s*(-?\d+)(?=[A-H]?\b)/,
    /^(-?\d+)(?=[A-Z]?\b)/,
  ];

  // basements: "Basement 2", "B2", "2nd Basement", "Level B1", "Basement Level 1", "B1A".
  // Before the roof words: "B1 Water Tank" is on B1.
  let m = /\bBASEMENT\s*(?:(?:LEVEL|LVL|STOREY|STORY|FLOOR)\s*)?(\d+)(?:ST|ND|RD|TH)?(?=[A-H]?\b)/.exec(s)
    || /^(?:(?:LEVEL|LVL|STOREY|STORY|FLOOR)\s*)?B\s*(\d+)(?=[A-H]?\b)/.exec(s)
    || /^(\d+)(?:ST|ND|RD|TH)\s+BASEMENT\b/.exec(s);
  if (m) return -(+m[1]) + nudge(s.slice(m.index + m[0].length)) / 10;
  if (/^BASEMENT\b/.test(s)) return -1 + nudge(s.slice(8)) / 10;

  // roof family on top; upper roof / LMR / tank above the roof. A storey number wins:
  // "Level 5 Roof Garden" is on 5. A bare number does not: "02 Roof" may just be a list prefix,
  // and the number in "FL 45.50 Roof" is an elevation.
  const whole = s.replace(/-?\d+\.\d+/g, "");
  if (!pats.slice(0, 3).some((p) => p.test(whole))) {
    if (/\b(UPPER ROOF|TOP ROOF|ROOF 2|LIFT MOTOR ROOM|LMR|WATER TANK)\b/.test(s)) return 10002;
    if (/\bLOWER ROOF\b/.test(s)) return 10000;
    if (/\bROOF\b|^RF\b|^R$/.test(s)) return 10001;
    if (/\bATTIC\b/.test(s)) return 9999;
  }

  // ground
  if (/^(GROUND|GF|G\/F|G)( (FLOOR|STOREY|LEVEL))?\b/.test(s)) return 0.9 + nudge(s.replace(/^(GROUND|GF|G\/F|G)( (FLOOR|STOREY|LEVEL))?/, ""));

  for (const p of pats) {
    m = p.exec(s);
    if (m) return +m[1] + nudge(s.slice(m.index + m[0].length));
  }
  return null;
}

/** Site / datum names: below every basement, just above "No storey". */
const SITE = /^(EXISTING )?(SITE|SHD|FOUNDATIONS?|PILES?|PILE CAPS?)\b/;
export const isSiteBand = (raw) => SITE.test(base(raw));

/** Storey names (first-seen order, blanks ignored) -> top-to-bottom order.
 *  zone: "above" (ground and up, plus names it cannot place), "below" (basements),
 *  "site" (the site / datum band). Names it cannot place sit just above the highest
 *  numbered storey, below the roof, in first-seen order; ties keep first-seen order. */
export function orderStoreys(names) {
  const seen = [...new Set(names.filter((n) => n))];
  const placed = [], unplaced = [], site = [];
  seen.forEach((n, i) => {
    if (isSiteBand(n)) return site.push(n);
    const r = rank(n);
    (r === null ? unplaced : placed).push({ n, r, i });
  });
  const top = placed.filter((p) => p.r < 9999 && !ownRoof(base(p.n))).reduce((a, p) => Math.max(a, p.r), 0);
  // top-to-bottom reads first-seen: the first unplaced name gets the highest rank
  unplaced.forEach((u, k) => { u.r = top + (unplaced.length - k) * 1e-6; });
  const all = [...placed, ...unplaced].sort((a, b) => b.r - a.r || a.i - b.i);
  const zone = {};
  for (const x of all) zone[x.n] = x.r < 0 ? "below" : "above";
  for (const n of site) zone[n] = "site";
  return { order: [...all.map((x) => x.n), ...site], zone, unplaced: unplaced.map((u) => u.n) };
}

/** A short code for a storey label: RF, 8, G, B1, S (site band); "" when it cannot say. */
export function storeyCode(name) {
  if (!name) return "";
  if (isSiteBand(name)) return "S";
  const r = rank(name);
  if (r === null) return "";
  if (r >= 9999) return { 9999: "AT", 10000: "LR", 10001: "RF", 10002: "UR" }[r];
  if (r < 0) return "B" + Math.ceil(-r);       // "B1 Mezzanine" is -0.95
  if (r >= 0.9 && r < 2 && /^(GROUND|GF|G\/F|GF?M|G)\b/.test(base(name))) return r >= 1.4 ? "GM" : "G";
  return String(Math.trunc(r));
}

// ── measured values in a message ─────────────────────────────────────────────

const NUM = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const UNIT = String.raw`(?:mm²|mm2|m²|m2|sqm|sq\.?\s?m|m³|m3|mm|cm|m|%|°|deg|kN|kPa|lux|L|l/s)`;
// a quantity: number not glued to a letter/hyphen/quote on the left, optional space, unit
const QTY = new RegExp(String.raw`(?<![A-Za-z0-9_'"#\-.])(${NUM})\s?(${UNIT})(?![A-Za-z0-9])`, "g");
const FREE = new RegExp(String.raw`(?<![A-Za-z0-9_$\-])${NUM}`);
const LIMIT = /\b(minimum|maximum|min\.?|max\.?|required|requirement|at least|at most|not less than|not more than|no less than|no more than|limit|threshold|allowed|permitted)\b|[≥≤<>]/i;
const NEG = /\b(not|no|never|nor|without)\b|n't\b/i;
const FAMILY = (u) => ({ "mm²": "a", mm2: "a", "m²": "a", m2: "a", sqm: "a", "sq m": "a", "sq.m": "a", "sq. m": "a",
  "m³": "v", m3: "v", mm: "l", cm: "l", m: "l", "%": "p", "°": "d", deg: "d" }[u.toLowerCase().replace(/\s/g, " ")] || u);
const val = (s) => parseFloat(s.replace(/,/g, ""));
/** value in its family's base unit (m, m², m³), so a limit in m and a value in mm compare */
const SCALE = { mm: 1e-3, cm: 1e-2, "mm²": 1e-6, mm2: 1e-6 };
const base1 = (m) => val(m[1]) * (SCALE[m[2].toLowerCase()] || 1);
/** quoted spans blanked to spaces of the same length: a quoted value is a name, never a
 *  measurement, and the blanks keep every index valid against the original text */
const unquote = (s) => String(s || "").replace(/'[^']*'|"[^"]*"|“[^”]*”/g, (m) => " ".repeat(m.length));
const blank = (t, m) => t.slice(0, m.index) + " ".repeat(m[0].length) + t.slice(m.index + m[0].length);

/** Measured value + required value from a message, or null when not sure. Exactly two
 *  quantities of one kind, one of them after a limit word, no other number, no negation,
 *  direction agreed, and the measured value really fails its limit. */
export function measure(msg) {
  const bare = unquote(msg);
  if (NEG.test(bare)) return null;
  const q = [...bare.matchAll(QTY)];
  if (q.length !== 2) return null;
  if (FREE.test(q.reduce(blank, bare))) return null;
  const [a, b] = q;
  if (FAMILY(a[2]) !== FAMILY(b[2])) return null;
  const before = (m, from) => bare.slice(Math.max(from, m.index - 40), m.index);
  const aLim = LIMIT.test(before(a, 0)), bLim = LIMIT.test(before(b, a.index + a[0].length));
  if (aLim === bLim) return null;
  const [mv, rq] = bLim ? [a, b] : [b, a];
  const lim = /max|at most|not more|no more|≤|</i.test(before(rq, 0)) ? "max"
            : /min|at least|not less|no less|≥|>/i.test(before(rq, 0)) ? "min" : null;
  const verb = /\b(exceed|exceeds|exceeding|more than|greater than|above|over|too (?:large|long|high|wide))\b/i.test(bare) ? "max"
             : /\b(below|less than|under|smaller than|short of|too (?:small|short|low|narrow))\b/i.test(bare) ? "min" : null;
  if (lim && verb && lim !== verb) return null;
  const kind = lim || verb;
  if (!kind) return null;
  if (kind === "min" ? !(base1(mv) < base1(rq)) : !(base1(mv) > base1(rq))) return null;
  return { measured: val(mv[1]), unit: mv[2], numText: mv[1], spaced: mv[0].includes(" "),
           measuredText: mv[0], required: val(rq[1]), requiredUnit: rq[2], requiredText: rq[0], kind,
           at: [mv.index, mv.index + mv[0].length], reqAt: [rq.index, rq.index + rq[0].length] };
}

/** Low/high across parses that all share one unit and one limit. */
function spread(ps, same) {
  if (!ps.length || ps.some((p) => !p)) return null;
  if (new Set(ps.map(same)).size !== 1) return null;
  const lo = ps.reduce((a, p) => (p.measured < a.measured ? p : a));
  const hi = ps.reduce((a, p) => (p.measured > a.measured ? p : a));
  return { lo: lo.measured, hi: hi.measured, loText: lo.numText, hiText: hi.numText,
           unit: ps[0].unit, spaced: ps[0].spaced };
}

/** Range across the topics of one issue type — only when EVERY topic parsed, one unit,
 *  one limit. */
export function range(msgs) {
  const ps = msgs.map(measure);
  const r = spread(ps, (p) => p.unit + "|" + p.required);
  return r && { ...r, required: ps[0].requiredText, kind: ps[0].kind };
}

const rangeText = (r) => (r.lo === r.hi ? r.loText : r.loText + "–" + r.hiText)
  + (r.spaced ? " " : "") + r.unit;

/** Text -> parts, quoted spans as code. Quotes count only on a word edge, so the
 *  apostrophe in "isn't" opens nothing. */
function quoteParts(text) {
  const out = [];
  const re = /(?<![A-Za-z0-9])('[^'\n]+'|"[^"\n]+"|“[^”\n]+”)(?![A-Za-z0-9])/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ t: "text", s: text.slice(at, m.index) });
    out.push({ t: "code", s: m[0].slice(1, -1) });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ t: "text", s: text.slice(at) });
  return out;
}

/** How an issue type's message is shown, from the messages of the topics on show (one per
 *  topic, topic order). Red measured value only for a genuine two-value parse of EVERY
 *  topic (one topic: its own value; several: their low–high); the limit set apart.
 *  Anything else is plain. A message with ONE quantity is never read as a measurement:
 *  "below 850mm", "up to 900mm", "must be 900mm" name the limit, and
 *  no list of limit phrasings reaches zero wrong reads. */
export function issueMessage(msgs) {
  const msg = msgs[0] || "";
  const r = msgs.length ? range(msgs) : null;
  let parts;
  if (r) {
    const p = measure(msg);
    // the limit can come first ("Minimum 2.4m required; measured 2.1m"), so cut in order
    const spans = [{ at: p.at, part: { t: "v", s: rangeText(r) } },
                   { at: p.reqAt, part: { t: "lim", s: msg.slice(p.reqAt[0], p.reqAt[1]) } }]
      .sort((x, y) => x.at[0] - y.at[0]);
    parts = [];
    let at = 0;
    for (const s of spans) {
      parts.push(...quoteParts(msg.slice(at, s.at[0])), s.part);
      at = s.at[1];
    }
    parts.push(...quoteParts(msg.slice(at)));
    parts = parts.filter((x) => x.s);
  } else parts = quoteParts(msg);
  return { parts, measured: r ? { lo: r.lo, hi: r.hi, unit: r.unit, required: r.required, kind: r.kind } : null };
}

// ── what the archive says beyond the rows ────────────────────────────────────

/** The first <Topic>'s <CreationDate> text, or null. indexOf scanning, linear in the file,
 *  like bcf-core's innerXml: a regex with a lazy body backtracks quadratically when a
 *  closing tag is missing. */
function topicCreationDate(xml) {
  let open = -1;
  for (let at = 0; (at = xml.indexOf("<Topic", at)) >= 0; at += 6) {
    const c = xml[at + 6];
    if (c === ">" || c === " " || c === "\t" || c === "\n" || c === "\r") { open = at; break; }
  }
  if (open < 0) return null;
  const close = xml.indexOf("</Topic", open);
  if (close < 0) return null;
  const a = xml.indexOf("<CreationDate>", open);
  if (a < 0 || a > close) return null;
  const b = xml.indexOf("</CreationDate>", a);
  if (b < 0 || b > close) return null;
  return xml.slice(a + 14, b).trim() || null;
}

/** Earliest topic <CreationDate> in the archive's markup.bcf files, as written; null when
 *  no topic carries one (then the page falls back to the file's own date). */
export function receivedDate(files) {
  let best = null, bestT = Infinity;
  for (const name of Object.keys(files)) {
    if (!name.endsWith("markup.bcf")) continue;
    const d = topicCreationDate(DEC.decode(files[name]));
    if (d === null) continue;
    const t = Date.parse(d);
    if (!Number.isFinite(t)) continue;
    if (t < bestT || (t === bestT && d < best)) { best = d; bestT = t; }
  }
  return best;
}

/** The BCF version the archive declares (bcf.version), or "" when it has none. */
export function bcfVersion(files) {
  const b = files["bcf.version"];
  const m = b && /VersionId\s*=\s*"([^"]+)"/.exec(DEC.decode(b));
  return m ? m[1] : "";
}

const IMAGE = /\.(png|jpe?g)$/i;

/** Topic folder -> its snapshot entry names, archive order (the same images, in the same
 *  order, that bcf-core's snapshotEntries zips). */
export function snapshotsByTopic(files) {
  const out = new Map();
  for (const name of Object.keys(files)) {
    if (!IMAGE.test(name) || !name.includes("/")) continue;
    const folder = name.slice(0, name.lastIndexOf("/"));
    if (!out.has(folder)) out.set(folder, []);
    out.get(folder).push(name);
  }
  return out;
}

// ── the view ─────────────────────────────────────────────────────────────────

/** PredefinedType names the sub-type, unless it is empty or a placeholder; then the
 *  Revit type (ObjectType) does. */
const GENERIC = new Set(["", "USERDEFINED", "NOTDEFINED"]);
export const subTypeOf = (r) => (GENERIC.has(r.PredefinedType)
  ? (r.ObjectType || r.PredefinedType || "—") : r.PredefinedType);

const SHORT = { IfcBuildingElementProxy: "Proxy", IfcGeographicElement: "Geo", IfcStairFlight: "Stair" };
export const shortEntity = (n) => SHORT[n] || n.replace(/^Ifc/, "") || "—";
/** An entity's label everywhere it is shown: a blank IfcEntity reads "—". */
export const entityName = (n) => n || "—";

/** The sequence number of a code: "QC003B-000101" -> "000101". */
export const seqOf = (code) => (code.includes("-") ? code.slice(code.indexOf("-") + 1) : code);

const pad2 = (n) => String(n).padStart(2, "0");

/** rows + entry map -> the whole overview, unfiltered. Orders fixed here (entity sections,
 *  heat-map columns, storeys, agencies) never move when a filter changes. */
export function buildView(rows, files = {}) {
  const st = orderStoreys(rows.map((r) => r.Level));
  const stIdx = new Map(st.order.map((n, i) => [n, i]));
  const hasNoStorey = rows.some((r) => !r.Level);
  const storeys = [...st.order.map((name) => ({ name, zone: st.zone[name], code: storeyCode(name) })),
                   ...(hasNoStorey ? [{ name: "", zone: "none", code: "" }] : [])];
  const levelOrder = (l) => (l ? stIdx.get(l) : st.order.length);

  // topics: storeys and snapshots
  const snaps = snapshotsByTopic(files);
  const topics = new Map();
  for (const r of rows) {
    let t = topics.get(r.TopicGuid);
    if (!t) topics.set(r.TopicGuid, t = { guid: r.TopicGuid, code: r.Code, seq: seqOf(r.Code),
      message: r.Message, levels: new Set(), rows: 0, snaps: snaps.get(r.TopicGuid) || [] });
    t.levels.add(r.Level);
    t.rows += 1;
  }
  for (const t of topics.values()) {
    t.storey = t.levels.size === 1 ? [...t.levels][0] : null;     // "" = no storey
    t.levels = [...t.levels].sort((a, b) => levelOrder(a) - levelOrder(b));
  }

  // entity -> sub-type -> issue type (RuleId + bcf-core's normMsg: the IssueKey grouping)
  const ents = new Map();
  for (const r of rows) {
    let e = ents.get(r.IfcEntity);
    if (!e) ents.set(r.IfcEntity, e = { name: r.IfcEntity, count: 0, panels: new Map() });
    e.count += 1;
    const sub = subTypeOf(r);
    let p = e.panels.get(sub);
    if (!p) e.panels.set(sub, p = { sub, count: 0, issues: new Map() });
    p.count += 1;
    const k = r.RuleId + "\u0000" + normMsg(r.Message);
    let is = p.issues.get(k);
    if (!is) p.issues.set(k, is = { entity: r.IfcEntity, sub, rule: r.RuleId, key: normMsg(r.Message),
                                    agencies: new Set(), rows: [], topicSet: new Set() });
    is.agencies.add(r.Agency);
    is.rows.push(r);
    is.topicSet.add(r.TopicGuid);
  }

  const issues = [];
  const entities = [...ents.values()].sort((a, b) => b.count - a.count || cmp(a.name, b.name));
  entities.forEach((e, k) => {
    e.ch = pad2(k + 1);
    e.short = shortEntity(e.name);
    e.panels = [...e.panels.values()].sort((a, b) => b.count - a.count || cmp(a.sub, b.sub));
    for (const p of e.panels) {
      p.issues = [...p.issues.values()];
      for (const is of p.issues) {
        is.agencies = [...is.agencies].sort(cmp);
        is.topics = [...is.topicSet].map((g) => topics.get(g)).sort((a, b) =>
          levelOrder(a.storey ?? a.levels[0]) - levelOrder(b.storey ?? b.levels[0]) || cmp(a.code, b.code));
        delete is.topicSet;
        is.rows.sort((a, b) => levelOrder(a.Level) - levelOrder(b.Level) || cmp(a.Name, b.Name)
                            || cmp(a.GlobalId, b.GlobalId));
        is.types = new Set(is.rows.map((r) => r.ObjectType).filter(Boolean)).size;
        is.storeys = new Set(is.rows.map((r) => r.Level).filter(Boolean)).size;
        is.score = is.types ? is.rows.length / is.types : 0;
        is.message = issueMessage(is.topics.map((t) => t.message));
        issues.push(is);
      }
    }
  });

  // Fix first: most elements per Revit type; tie -> more storeys, then more elements.
  // Issue types with no Revit type are never ranked: there is no single type to edit.
  const fixFirst = issues.filter((i) => i.types > 0).sort((a, b) => b.score - a.score
    || b.storeys - a.storeys || b.rows.length - a.rows.length || cmp(a.entity, b.entity)
    || cmp(a.sub, b.sub) || cmp(a.rule, b.rule) || cmp(a.key, b.key)).slice(0, 3);
  for (const is of issues) is.rank = 0;
  fixFirst.forEach((is, k) => { is.rank = k + 1; });

  // within a panel: Fix first first, then most elements
  for (const e of entities) for (const p of e.panels) {
    p.issues.sort((a, b) => (a.rank || 9) - (b.rank || 9) || b.rows.length - a.rows.length
      || cmp(a.rule, b.rule) || cmp(a.key, b.key));
  }
  // ids in display order
  let n = 0;
  for (const e of entities) for (const p of e.panels) for (const is of p.issues) is.id = "i" + (++n);
  entities.forEach((e, k) => { e.id = "e" + (k + 1); e.panels.forEach((p, j) => { p.id = e.id + "p" + (j + 1); }); });

  const issueOf = new Map();
  for (const is of issues) for (const r of is.rows) issueOf.set(r, is);

  const agCount = new Map();
  for (const r of rows) agCount.set(r.Agency, (agCount.get(r.Agency) || 0) + 1);
  const agencies = [...agCount.keys()].sort(cmp);

  return {
    rows, total: rows.length, storeys, entities, issues, issueOf, topics, fixFirst, agencies,
    models: [...new Set(rows.map((r) => r.Model).filter(Boolean))].sort(cmp),
    topicCount: topics.size,
    snapshotCount: [...snaps.values()].reduce((a, s) => a + s.length, 0),
    received: receivedDate(files),
    version: bcfVersion(files),
    unplacedStoreys: st.unplaced,
  };
}

// ── filters ──────────────────────────────────────────────────────────────────
// f = { ag: Set of agencies (empty = all), md: Set of models (empty = all; an older
//       filter with no md key means all), st: Level or null ("" = No storey),
//       ent: IfcEntity or null ("" = a blank entity), q: search text }

export const SEARCH_FIELDS = ["GlobalId", "Name", "Message", "RuleId", "ObjectType", "Code",
                              "IfcEntity", "PredefinedType", "Level"];

export const noFilter = () => ({ ag: new Set(), md: new Set(), st: null, ent: null, q: "" });
export const isFiltering = (f) => f.ag.size > 0 || f.md?.size > 0 || f.st !== null || f.ent !== null || !!f.q;

/** Does a row pass the filters? `skip` names the filters a count ignores ("ag", "md",
 *  "st", "ent") — a tile counts across its own filter, so the other choices stay readable. */
export function matches(r, f, skip = "") {
  if (!skip.includes("ag") && f.ag.size && !f.ag.has(r.Agency)) return false;
  if (!skip.includes("md") && f.md?.size && !f.md.has(r.Model)) return false;
  if (!skip.includes("st") && f.st !== null && r.Level !== f.st) return false;
  if (!skip.includes("ent") && f.ent !== null && r.IfcEntity !== f.ent) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    if (!SEARCH_FIELDS.some((c) => String(r[c]).toLowerCase().includes(q))) return false;
  }
  return true;
}

/** The log under a filter: sections -> panels -> issue types, each with its rows on show.
 *  Empty ones drop out; the order stays the unfiltered one. */
export function filtered(V, f) {
  const sections = [];
  let total = 0;
  for (const e of V.entities) {
    const panels = [];
    let en = 0;
    const tops = new Set();
    for (const p of e.panels) {
      const items = [];
      let pn = 0;
      for (const is of p.issues) {
        const rs = is.rows.filter((r) => matches(r, f));
        if (!rs.length) continue;
        const shown = new Set(rs.map((r) => r.TopicGuid));
        items.push({ issue: is, rows: rs, topics: is.topics.filter((t) => shown.has(t.guid)) });
        pn += rs.length;
        shown.forEach((g) => tops.add(g));
      }
      if (items.length) panels.push({ panel: p, count: pn, items });
      en += pn;
    }
    if (en) sections.push({ entity: e, count: en, topics: tops.size, panels });
    total += en;
  }
  return { total, sections };
}

/** Storey × entity counts. They follow the agency filter and the search; the heat map's
 *  own storey / entity choice is a highlight, not a filter on its counts. */
export function heat(V, f) {
  const sIdx = new Map(V.storeys.map((s, i) => [s.name, i]));
  const eIdx = new Map(V.entities.map((e, i) => [e.name, i]));
  const cells = V.storeys.map(() => V.entities.map(() => 0));
  const types = V.storeys.map(() => V.entities.map(() => new Set()));
  const rowTotals = V.storeys.map(() => 0), colTotals = V.entities.map(() => 0);
  let total = 0;
  for (const r of V.rows) {
    if (!matches(r, f, "st ent")) continue;
    const i = sIdx.get(r.Level), j = eIdx.get(r.IfcEntity);
    cells[i][j] += 1;
    types[i][j].add(V.issueOf.get(r));
    rowTotals[i] += 1; colTotals[j] += 1; total += 1;
  }
  return { storeys: V.storeys.map((s) => s.name), entities: V.entities.map((e) => e.name),
           cells, types: types.map((row) => row.map((s) => s.size)), rowTotals, colTotals, total };
}

/** The heat map's number for what the filter picks: a cell, a row total, a column total or
 *  the grand total. Equals the log's total for the same filter — no row is ever dropped. */
export function selectionCount(H, f) {
  const i = f.st === null ? -1 : H.storeys.indexOf(f.st);
  const j = f.ent === null ? -1 : H.entities.indexOf(f.ent);
  if (f.st !== null && i < 0) return 0;
  if (f.ent !== null && j < 0) return 0;
  if (i >= 0 && j >= 0) return H.cells[i][j];
  if (i >= 0) return H.rowTotals[i];
  if (j >= 0) return H.colTotals[j];
  return H.total;
}

/** Count per key over the rows passing the filter, ignoring the filters named in skip. */
export function countBy(V, f, key, skip) {
  const m = new Map();
  for (const r of V.rows) if (matches(r, f, skip)) m.set(r[key], (m.get(r[key]) || 0) + 1);
  return m;
}

/** Fixed bands for the heat map: 0 · 1–2 · 3–5 · 6–9 · 10–14 · 15+. */
export const BANDS = [[1, 2], [3, 5], [6, 9], [10, 14], [15, Infinity]];
export const band = (n) => (n ? 1 + BANDS.findIndex(([a, b]) => n >= a && n <= b) : 0);
