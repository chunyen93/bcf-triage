/* A CORENET X Model Checker .bcfzip in, an issue overview and the mc_issues outputs out.
 *
 * UI only. The conversion lives in bcf-core.js (the frozen Schema v2 contract, imported
 * by convert.js and test/test-bcf.js too), the overview's grouping, storey order, heat map
 * and measured values in bcf-view.js, and the page's own small decisions (name shortening,
 * collapse threshold, filter wording, what the PDF holds) in page-logic.js — all pure and
 * tested. The xlsx / csv / zip downloads are ALWAYS the whole archive; the PDF report is
 * the browser's own print of the list as filtered on screen.
 *
 * The archive is read in this tab, nothing is uploaded, and closing the tab discards it.
 */

import { parseBcfzip, csvBytes, buildWorkbook, snapshotEntries, zipSnapshots,
         dateStamp, MAX_FILE_BYTES } from "./bcf-core.js";
import { buildView, filtered, heat, countBy, matches, noFilter, isFiltering, issueMessage,
         band, BANDS, entityName } from "./bcf-view.js";
import { midTrunc, startCollapsed, filterNote, filterSummary,
         printView } from "./page-logic.js";
import { VERSION } from "./version.js";

// small DOM and formatting helpers
const $ = (id) => document.getElementById(id);
const nf = (v) => Number(v).toLocaleString("en-GB");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const plural = (n, w, pl) => nf(n) + " " + (n === 1 ? w : (pl || w + "s"));
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches
  || document.documentElement.dataset.motion === "off";
const toast = (t) => window.Foldy && window.Foldy.toast(t);

const NO_REPORT = '<p class="p-none">Load a .bcfzip, then use Download PDF report.</p>';
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SAMPLE = "test/fixtures/mc_fixture.bcfzip";

let D = null;                   // the archive on show: {name, size, modified, files, rows, snaps, V}
let running = false;            // a conversion is under way: a second archive is ignored
let F = noFilter();             // the filters
let U = blankUi();              // what is open, shut, picked
function blankUi() {
  return { open: new Set(), shut: new Set(), panShut: new Set(), topic: {}, all: new Set(), page: new Map() };
}

$("bt-version").textContent = "v" + VERSION;

/** The amber note: what happened, then what to do. */
function banner(title, body) {
  $("bt-banner-t").textContent = title || "";
  $("bt-banner-b").textContent = body || "";
  $("bt-banner").hidden = !title;
}

// ── showing the work ─────────────────────────────────────────────────────────
// The conversion holds the main thread — fflate's unzipSync above all — and nothing
// assigned to the DOM paints until the thread is given back. So each phase has to be set
// BEFORE the work it names, with a frame yielded after it.

/** Hand the thread back long enough for one paint. A HIDDEN tab never fires
 *  requestAnimationFrame, so a plain timer has to be able to win the race. */
const nextFrame = () => new Promise((done) => {
  requestAnimationFrame(() => setTimeout(done, 0));
  setTimeout(done, 50);
});

/** Phase k is under way: the ones before it are done. */
function phase(k) {
  [...$("bt-phases").children].forEach((li, i) => {
    li.className = i < k ? "done" : i === k ? "now" : "";
  });
}

function busy(on) {
  running = on;
  $("bt-drop").setAttribute("aria-disabled", String(on));
  $("bt-file").disabled = on;
  $("bt-sample").disabled = on;
  $("bt-busy").hidden = !on;
}

// ── reading the archive ──────────────────────────────────────────────────────

async function accept(list) {
  if (running) return;
  const all = [...list];
  const file = all.find((f) => /\.bcfzip$/i.test(f.name));
  if (!file) {
    return all.length
      ? banner(all[0].name + " is not a .bcfzip", "Export the BCF from the Model Checker result page and drop that file.")
      : banner("That is not a .bcfzip", "The Model Checker returns one per run.");
  }
  banner("");
  if (file.size > MAX_FILE_BYTES) {           // checked before the whole file is read in
    return banner(file.name + " is " + nf(Math.round(file.size / 1024 ** 2)) + " MB, more than the "
      + nf(MAX_FILE_BYTES / 1024 ** 2) + " MB this page reads",
      "A Model Checker export is normally a few hundred MB — check that this is the right file.");
  }
  $("bt-busy-name").textContent = file.name;
  phase(0);
  busy(true);

  const t0 = performance.now();
  await nextFrame();                          // paint the busy state before anything blocks

  // ONE `finally` owns the way back to rest, so every ending goes through it.
  try {
    let got;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      phase(1);
      await nextFrame();                      // unzipSync is next, and it does not yield
      const { files, rows } = await parseBcfzip(bytes);
      phase(2);
      await nextFrame();
      got = { name: file.name, size: file.size, modified: file.lastModified, files, rows,
              snaps: snapshotEntries(files), V: buildView(rows, files) };
    } catch (err) {
      // scoped to the READ: a failure after this point is not an unreadable archive
      return banner(file.name + " could not be read — " + ((err && err.message) || err),
                    "Download it again from the Model Checker and drop the new copy.");
    }
    if (!got.rows.length) {
      return banner("No readable issue reached an element in " + file.name,
                    "There is nothing to list or download. Check that this is the Model Checker's export.");
    }
    D = got;
    showOverview();
    toast(plural(D.rows.length, "element-issue") + " ready · "
      + ((performance.now() - t0) / 1000).toFixed(1) + " s");
  } finally {
    busy(false);
  }
}

/** "Try a sample file": the synthetic fixture, through the same path as a dropped file. */
async function trySample() {
  if (running) return;
  let file;
  try {
    const res = await fetch(SAMPLE);
    if (!res.ok) throw new Error("HTTP " + res.status);
    file = new File([await res.blob()], SAMPLE.split("/").pop(), { type: "application/zip" });
  } catch (err) {
    return banner("The sample file could not be loaded — " + ((err && err.message) || err),
                  "Open this page through a web server (see the README) and try again.");
  }
  return accept([file]);
}

// ── the overview ─────────────────────────────────────────────────────────────

const storeyName = (name) => (name ? name : "No storey");
const DATE = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric",
                                                hour: "2-digit", minute: "2-digit", hour12: false });
const sizeText = (n) => (n < 104858 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB");
const receivedHTML = () => (D.V.received
  ? esc(DATE.format(new Date(Date.parse(D.V.received))))
  : esc(DATE.format(new Date(D.modified))) + '<small class="fy-faint fdate">file date</small>');

function showOverview() {
  const V = D.V;
  F = noFilter();
  U = blankUi();
  if (startCollapsed(V.total)) for (const e of V.entities) U.shut.add(e.id);
  const snaps = Object.keys(D.snaps).length;
  $("bt-result").innerHTML = `
    <div class="r-head">
      <div class="r-title">
        <h1 class="fy-title" id="result-title">Issue overview</h1>
        <div class="r-fline">
          <span class="fy-mono fy-muted r-file">${esc(D.name)}</span>
          <button type="button" class="fy-btn fy-btn--link r-new" data-dl="new">Open another .bcfzip</button>
        </div>
      </div>
      <div class="r-acts" id="bt-acts">
        <button type="button" class="fy-btn fy-btn--primary" data-dl="xlsx">Download workbook (.xlsx)</button>
        <button type="button" class="fy-btn" data-dl="pdf">Download PDF report</button>
        <button type="button" class="fy-btn" data-dl="csv">Download issues (.csv)</button>
        ${snaps ? '<button type="button" class="fy-btn" data-dl="zip">Download snapshots (.zip)</button>' : ""}
      </div>
      <p class="r-whole fy-faint" id="bt-whole" hidden></p>
    </div>

    <dl class="facts fy-card">
      <div><dt class="fy-kicker">Received</dt><dd class="fy-mono">${receivedHTML()}</dd></div>
      <div class="facts-models"><dt class="fy-kicker" id="models-label">Models</dt><dd id="bt-models"></dd></div>
      <div><dt class="fy-kicker">Topics · snapshots</dt><dd class="fy-mono">${nf(V.topicCount)} · ${nf(snaps)}</dd></div>
      <div><dt class="fy-kicker">Archive</dt><dd class="fy-mono">${sizeText(D.size)}${V.version ? " · BCF " + esc(V.version) : ""}</dd></div>
    </dl>

    <div class="body">
      <aside class="rail" aria-label="Summary and filters">
        <div class="rail-in fy-card" id="bt-rail"></div>
      </aside>
      <div class="mainc">
        <section class="fy-card hm-card" aria-labelledby="hm-title" id="bt-hm"></section>
        <div class="tools">
          <label class="find">
            <span class="fy-icon fy-icon--magnifier" aria-hidden="true"></span>
            <input type="search" class="fy-field" id="bt-q" placeholder="Find GlobalId, name, rule…" aria-label="Find issues" autocomplete="off" spellcheck="false" />
          </label>
          <div class="fx" id="bt-fx"></div>
          <span class="shown fy-mono" id="bt-shown" aria-live="polite"></span>
        </div>
        <div id="bt-log"></div>
      </div>
    </div>`;
  $("bt-intake").hidden = true;
  $("bt-result").hidden = false;
  $("bt-q").addEventListener("input", (e) => { F.q = e.target.value.trim(); update(); });
  window.scrollTo(0, 0);
  update(true);
}

/** Re-render everything that follows the filters, keeping the focus on the same control. */
function update(enter) {
  const k = focusKey();
  const L = filtered(D.V, F);
  renderModels();
  renderRail(L, enter);
  renderHeat();
  renderLog(L);
  renderChips(L);
  if (k) document.querySelector("#bt-result " + k)?.focus({ preventScroll: true });
}

const KEEP = ["data-ag", "data-model", "data-cell", "data-hst", "data-hent", "data-disc", "data-tp",
              "data-is", "data-pg", "data-tg", "data-sec", "data-pan", "data-go", "data-all"];
function focusKey() {
  const f = document.activeElement;
  if (!f || !f.closest || !f.closest("#bt-result")) return null;
  const a = KEEP.map((n) => [n, f.getAttribute(n)]).filter(([, v]) => v !== null);
  return a.length ? a.map(([n, v]) => `[${n}="${CSS.escape(v)}"]`).join("") : null;
}

/** The facts strip's Models cell. Two or more models: each is a filter chip with its count
 *  across its own filter, like the agency tiles. One model: the plain name, nothing to pick. */
function renderModels() {
  const V = D.V, dd = $("bt-models");
  if (V.models.length < 2) {
    dd.innerHTML = V.models.map((m) => `<span class="fy-mono" title="${esc(m)}">${esc(midTrunc(m))}</span>`).join("") || "—";
    return;
  }
  const n = countBy(V, F, "Model", "md");
  dd.innerHTML = `<span class="mdl" role="group" aria-labelledby="models-label">${V.models.map((m, i) =>
    `<button type="button" class="fy-chip" data-model="${i}" aria-pressed="${F.md.has(m)}" title="${esc(m)}"><span class="t">${esc(midTrunc(m))}</span><b>${nf(n.get(m) || 0)}</b></button>`).join("")}</span>`;
}

// ── rail ─────────────────────────────────────────────────────────────────────

function renderRail(L, enter) {
  const V = D.V;
  const anim = enter && !reduced();
  const byAg = countBy(V, F, "Agency", "ag");
  const tops = new Set();
  for (const s of L.sections) for (const p of s.panels) for (const it of p.items) for (const t of it.topics) tops.add(t.guid);

  const ff = V.fixFirst.map((is) => {
    const n = is.rows.filter((r) => matches(r, F)).length;
    return `<li><button type="button" data-go="${is.id}" data-ff="${is.id}" class="${n ? "" : "off"}">
      <span class="rk">${is.rank}</span>
      <span class="ff-m">${msgHTML(is.message)}</span>
      <span class="ff-s"><span class="rid">${esc(is.rule)}</span><span>${esc(entityName(is.entity))}</span><span><b>${nf(is.rows.length)}</b> el. · <b>${nf(is.types)}</b> ${is.types === 1 ? "type" : "types"} · <b>${nf(is.storeys)}</b> ${is.storeys === 1 ? "storey" : "storeys"}</span></span>
    </button></li>`;
  }).join("");

  $("bt-rail").innerHTML = `
    <div class="rb">
      <span class="fy-kicker">Open issues</span>
      <div class="tot"><b id="bt-tot">${anim ? 0 : nf(L.total)}</b><span>element-issues</span></div>
      <div class="tot-sub fy-muted">${plural(tops.size, "topic")} · ${plural(L.sections.length, "entity", "entities")}</div>
      <div class="tiles" role="group" aria-label="Filter by agency">
        ${V.agencies.map((a, i) => `<button type="button" class="fy-chip" data-ag="${i}" aria-pressed="${F.ag.has(a)}"><span class="num">${nf(byAg.get(a) || 0)}</span><span class="lbl">${esc(a || "—")}</span></button>`).join("")}
      </div>
    </div>
    ${ff ? `<div class="rb">
      <div class="rb-h"><h2 class="fy-kicker">Fix first</h2><span class="fy-faint rb-note">most elements per Revit type</span></div>
      <ol class="ff">${ff}</ol>
    </div>` : ""}`;

  if (anim) countUp($("bt-tot"), L.total, 600);
}

function countUp(node, to, ms) {
  const t0 = performance.now();
  const f = (now) => {
    const p = Math.min(1, (now - t0) / ms);
    node.textContent = nf(Math.round(to * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
}

// ── heat map ─────────────────────────────────────────────────────────────────

const LEGEND = ["0", ...BANDS.map(([a, b]) => (b === Infinity ? a + "+" : a === b ? String(a) : a + "–" + b))];
const legendHTML = () => `<ol class="hm-leg" aria-label="Element-issues per cell">${LEGEND.map((t, i) => `<li><i style="--c:var(--hm${i})"></i>${t}</li>`).join("")}</ol>`;

/** The GROUND line between the last storey above ground and the first below, and the gap
 *  before No storey: the same breaks on screen and on paper. */
function storeyBreaks(each) {
  let seenAbove = false, prev = null;
  D.V.storeys.forEach((s, i) => {
    const ground = s.zone === "below" && prev !== "below" && seenAbove;
    const gap = s.zone === "none" || (s.zone === "site" && prev !== "site");
    if (s.zone === "above") seenAbove = true;
    prev = s.zone;
    each(s, i, ground, gap);
  });
}

let H = null;
function renderHeat() {
  const V = D.V;
  H = heat(V, F);
  const sel = F.st !== null || F.ent !== null;
  const on = (s, e) => sel && (F.st === null || F.st === s) && (F.ent === null || F.ent === e);
  const span = V.entities.length + 1;
  let body = "";
  storeyBreaks((s, i, ground, gap) => {
    if (ground) body += `<tr class="hm-gl" aria-hidden="true"><th><span>GROUND</span></th><td colspan="${span}"><div></div></td></tr>`;
    if (gap) body += `<tr class="hm-gap" aria-hidden="true"><th></th><td colspan="${span}"></td></tr>`;
    body += `<tr><th scope="row"><button type="button" class="hm-rl ${s.zone === "none" ? "ns" : ""} ${F.st === s.name && F.ent !== null ? "part" : ""}" data-hst="${i}" aria-pressed="${F.st === s.name && F.ent === null}" title="${esc(storeyName(s.name))}"><b>${esc(s.code)}</b><span>${esc(storeyName(s.name))}</span></button></th>`;
    V.entities.forEach((e, j) => {
      const n = H.cells[i][j];
      body += n
        ? `<td><button type="button" class="hm-c b${band(n)} ${on(s.name, e.name) ? "on" : ""}" data-cell="${i},${j}" aria-pressed="${F.st === s.name && F.ent === e.name}" aria-label="${esc(storeyName(s.name))}, ${esc(entityName(e.name))}: ${plural(n, "element-issue")}">${nf(n)}</button></td>`
        : '<td><span class="hm-z" aria-label="none">·</span></td>';
    });
    body += `<td class="hm-rt">${H.rowTotals[i] ? nf(H.rowTotals[i]) : "·"}</td></tr>`;
  });
  const old = $("bt-hm").querySelector(".hm-scroll");
  const keep = old ? old.scrollLeft : 0;
  $("bt-hm").innerHTML = `
    <div class="hm-h"><h2 class="fy-kicker" id="hm-title">Storey × entity</h2>${legendHTML()}</div>
    <div class="fy-table-wrap hm-scroll" role="region" tabindex="0" aria-labelledby="hm-title">
      <table class="hm">
        <thead><tr><th class="corner" scope="col"><span class="visually-hidden">Storey</span></th>${V.entities.map((e, j) =>
          `<th scope="col"><button type="button" class="hm-ch ${F.ent === e.name && F.st !== null ? "part" : ""}" data-hent="${j}" aria-pressed="${F.ent === e.name && F.st === null}" title="${esc(entityName(e.name))}"><b>${e.ch}</b><span>${esc(e.short)}</span></button></th>`).join("")}<th scope="col" class="hm-ct fy-kicker">Total</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><th scope="row" class="fy-kicker hm-tl">Total</th>${H.colTotals.map((n) =>
          `<td class="hm-ct">${n ? nf(n) : "·"}</td>`).join("")}<td class="hm-ct all">${nf(H.total)}</td></tr></tfoot>
      </table>
    </div>
    <p class="hm-read" id="bt-hm-read" aria-live="polite"></p>`;
  $("bt-hm").querySelector(".hm-scroll").scrollLeft = keep;
}

function hmRead(cell) {
  const out = $("bt-hm-read");
  if (!out) return;
  if (!cell) { out.innerHTML = ""; return; }
  const [i, j] = cell.split(",").map(Number);
  out.innerHTML = `${esc(storeyName(D.V.storeys[i].name))} · ${esc(entityName(D.V.entities[j].name))} — <b>${plural(H.cells[i][j], "element-issue")}</b> in ${plural(H.types[i][j], "issue type")}`;
}

/** Fix first <-> heat map: hovering an item traces the cells its type edit reaches. */
function hmTrace(id) {
  const grid = $("bt-hm");
  if (!grid) return;
  grid.querySelectorAll(".tr").forEach((c) => c.classList.remove("tr"));
  document.querySelectorAll("#bt-rail .ff button.lit").forEach((b) => b.classList.remove("lit"));
  const is = id && D.V.issues.find((x) => x.id === id);
  if (!is) { hmRead(); return; }
  const sts = new Set(is.rows.filter((r) => matches(r, F, "st ent")).map((r) => r.Level));
  const j = D.V.entities.findIndex((e) => e.name === is.entity);
  D.V.storeys.forEach((s, i) => {
    if (sts.has(s.name)) grid.querySelector(`[data-cell="${i},${j}"]`)?.classList.add("tr");
  });
  document.querySelector(`#bt-rail [data-ff="${id}"]`)?.classList.add("lit");
  $("bt-hm-read").innerHTML = `Fix first ${is.rank} · ${esc(entityName(is.entity))} — ${is.types === 1 ? "one Revit type edit" : "a " + is.types + "-type edit"} reaches <b>${plural([...sts].filter(Boolean).length, "storey")}</b>`;
}

// ── the log ──────────────────────────────────────────────────────────────────

/** issueMessage parts -> HTML: the measured value amber, the limit in mono, quotes as code. */
function msgHTML(m) {
  return m.parts.map((p) => (p.t === "v" ? `<span class="v">${esc(p.s)}</span>`
    : p.t === "lim" ? `<span class="n2">${esc(p.s)}</span>`
    : p.t === "code" ? `<code>${esc(p.s)}</code>` : esc(p.s))).join("");
}

function stripHTML(rows) {
  const st = D.V.storeys.filter((s) => s.zone !== "none").reverse();     // bottom -> top
  const per = new Map();
  for (const r of rows) per.set(r.Level, (per.get(r.Level) || 0) + 1);
  const mx = Math.max(1, ...per.values());
  const cell = (name, title) => {
    const n = per.get(name) || 0;
    const lv = n ? (n / mx > 0.66 ? 3 : n / mx > 0.33 ? 2 : 1) : 0;
    return `<i class="${lv ? "h" + lv : ""} ${F.st === name ? "sel" : ""}" title="${esc(title)} · ${n}"></i>`;
  };
  const cells = st.map((s) => cell(s.name, s.name));
  if (D.V.storeys.some((s) => s.zone === "none")) cells.push(cell("", "No storey"));
  const keys = [...per.keys()];
  const lab = keys.length === 1 ? esc(storeyName(keys[0])) : plural(keys.length, "storey");
  return `<div class="strip" aria-hidden="true">${cells.join("")}</div><div class="stl">${lab}</div>`;
}

function thumbHTML(is, topics) {
  const withSnaps = topics.filter((t) => t.snaps.length);
  const t = withSnaps[0];
  if (!t) return '<span class="snap none">no<br>snapshot</span>';
  const more = withSnaps.length > 1 ? `<span class="k">${withSnaps.length}</span>` : "";
  return `<button type="button" class="snap" data-lb="${is.id}" data-t="${esc(t.guid)}" data-i="0" aria-label="Open snapshot ${esc(t.code)}"><img alt="" decoding="async" data-thumb="${esc(t.snaps[0])}">${more}</button>`;
}

function rowHTML(it) {
  const { issue: is, rows, topics } = it;
  const open = U.open.has(is.id);
  const m = issueMessage(topics.map((t) => t.message));
  const ty = is.types === 0 ? '<span class="na" title="No Revit type on these elements">per element</span>'
    : `<span class="fy-badge">${plural(is.types, "type")}</span>`;
  return `<div class="row ${open ? "open" : ""}" id="bt-${is.id}" data-row="${is.id}">
    <div class="c-snap">${thumbHTML(is, topics)}</div>
    <div class="c-iss"><button type="button" class="disc" aria-expanded="${open}" aria-controls="bt-x-${is.id}" data-disc="${is.id}">
      ${is.rank ? `<span class="fft"><b>${is.rank}</b>Fix first</span>` : ""}
      <span class="msg">${msgHTML(m)}</span>
      <span class="meta"><span class="rid">${esc(is.rule)}</span>${is.agencies.map((a) => `<span class="fy-badge">${esc(a || "—")}</span>`).join("")}<span>${plural(topics.length, "topic")}</span><span class="chv" aria-hidden="true"></span></span>
    </button></div>
    <div class="c-st">${stripHTML(rows)}</div>
    <div class="c-ty">${ty}</div>
    <div class="c-n">${nf(rows.length)}${isFiltering(F) && rows.length !== is.rows.length ? `<small>of ${nf(is.rows.length)}</small>` : ""}</div>
    ${open ? `<div class="c-x" id="bt-x-${is.id}">${detailHTML(is, rows, topics)}</div>` : ""}
  </div>`;
}

const modelCell = (m, max = 24) => (m ? `<td class="md" title="${esc(m)}">${esc(midTrunc(m.replace(/\.ifc$/i, ""), max))}</td>` : '<td class="md"></td>');
const levelCell = (l) => `<td class="lv">${l ? esc(l) : '<span class="fy-faint">—</span>'}</td>`;

/** The topic picked in an expanded issue; undefined when none is, or the filters hide it. */
const pickedTopic = (id, rows) => (rows.some((r) => r.TopicGuid === U.topic[id]) ? U.topic[id] : undefined);

function detailHTML(is, rows, topics) {
  const tg = pickedTopic(is.id, rows);
  const t = topics.find((x) => x.guid === tg) || topics.find((x) => x.snaps.length) || topics[0];
  const sel = tg ? rows.filter((r) => r.TopicGuid === tg) : rows;
  const list = U.all.has(is.id) ? sel : sel.slice(0, 8);
  const k = Math.min(U.page.get(t.guid) || 0, Math.max(0, t.snaps.length - 1));
  const inTopic = rows.filter((r) => r.TopicGuid === t.guid).length;
  const otc = new Map();
  for (const r of rows) if (r.ObjectType) otc.set(r.ObjectType, (otc.get(r.ObjectType) || 0) + 1);
  const view = t.snaps.length
    ? `<div class="view" data-lb="${is.id}" data-t="${esc(t.guid)}" data-i="${k}" role="button" tabindex="0" aria-label="Enlarge snapshot ${esc(t.code)}"><img alt="" decoding="async" data-big="${esc(t.snaps[k])}">${t.snaps.length > 1
        ? `<span class="pg">${t.snaps.map((_, j) => `<button type="button" class="fy-chip" data-pg="${j}" data-tg="${esc(t.guid)}" data-is="${is.id}" aria-pressed="${j === k}" aria-label="Snapshot ${j + 1} of ${t.snaps.length}">${j + 1}/${t.snaps.length}</button>`).join("")}</span>` : ""}</div>`
    : `<div class="view none">The checker sent no snapshot for <span class="fy-mono">${esc(t.code)}</span></div>`;
  const tLevel = t.storey === null ? plural(t.levels.length, "storey") : storeyName(t.storey);
  return `<div class="xbox">
    <div>
      ${view}
      <div class="vcap"><b>${esc(t.code)}</b><span>${esc(tLevel)} · ${plural(inTopic, "element")}</span></div>
      ${topics.length > 1 ? `<div class="topics" role="group" aria-label="Topics">
        <button type="button" class="fy-chip" data-tp="" data-is="${is.id}" aria-pressed="${!tg}">All <em>${topics.length}</em></button>
        ${topics.map((x) => `<button type="button" class="fy-chip" data-tp="${esc(x.guid)}" data-is="${is.id}" aria-pressed="${tg === x.guid}" title="${esc(x.code)}">${esc(x.seq)}${x.storey !== null ? `<em>${esc(storeyName(x.storey))}</em>` : ""}</button>`).join("")}
      </div>` : ""}
    </div>
    <div>
      ${otc.size ? `<h3 class="fy-kicker xh">Revit type</h3><div class="otl">${[...otc].sort((a, b) => b[1] - a[1]).map(([o, n]) => `<span class="fy-badge">${esc(o)} <em>${nf(n)}</em></span>`).join("")}</div>` : ""}
      <h3 class="fy-kicker xh">${tg ? esc(t.code) : "Elements"} · ${nf(sel.length)}</h3>
      <div class="fy-table-wrap" role="region" tabindex="0" aria-label="Elements of this issue">
        <table class="fy-table ets">
          <thead><tr><th class="lv" scope="col">Level</th><th scope="col">Name</th><th class="g" scope="col">GlobalId</th><th class="md" scope="col">Model</th></tr></thead>
          <tbody>${list.map((r) => `<tr>${levelCell(r.Level)}<td class="nm" title="${esc(r.Name)}">${esc(r.Name)}</td><td class="g fy-mono">${esc(r.GlobalId)}</td>${modelCell(r.Model)}</tr>`).join("")}</tbody>
        </table>
      </div>
      <div class="x-tools">
        ${sel.length > 8 ? `<button type="button" class="fy-btn fy-btn--link" data-all="${is.id}">${U.all.has(is.id) ? "Show the first 8" : "Show all " + nf(sel.length)}</button>` : ""}
        <button type="button" class="fy-btn fy-btn--link" data-copy="${is.id}">Copy ${plural(sel.length, "GlobalId")}</button>
      </div>
    </div>
  </div>`;
}

function renderLog(L) {
  let html = "";
  for (const s of L.sections) {
    const e = s.entity, shut = U.shut.has(e.id);
    html += `<section class="sec fy-card" id="bt-${e.id}" aria-labelledby="bt-${e.id}-t">
      <button type="button" class="sec-h" aria-expanded="${!shut}" data-sec="${e.id}">
        <span class="sec-n">${e.ch}</span><span class="sec-t" id="bt-${e.id}-t">${esc(entityName(e.name))}</span>
        <span class="sec-side"><span>${plural(s.topics, "topic")}</span><b>${nf(s.count)}</b></span><span class="chev" aria-hidden="true"></span>
      </button>
      ${shut ? "" : `<div>
        ${s.panels.map(({ panel: p, count, items }) => {
          const ps = U.panShut.has(p.id);
          return `<div class="pan" id="bt-${p.id}">
            <button type="button" class="pan-h" aria-expanded="${!ps}" data-pan="${p.id}"><span class="chev" aria-hidden="true"></span>
              <span class="pan-name">${esc(entityName(e.name))}<i>·</i><span class="st">${esc(p.sub)}</span></span><span class="pan-cnt">${nf(count)}</span></button>
            ${ps ? "" : `<div>
              <div class="thead" aria-hidden="true"><span>Snapshot</span><span>Issue</span><span>Storeys</span><span>Revit types</span><span class="n">Elements</span></div>
              ${items.map(rowHTML).join("")}
            </div>`}
          </div>`;
        }).join("")}
      </div>`}
    </section>`;
  }
  if (!L.total) {
    const other = F.ag.size || F.md.size || F.st !== null || F.ent !== null;
    html = F.q
      ? `<section class="fy-card fy-empty b-empty"><h2 class="fy-empty__title">Nothing matches “${esc(F.q)}”${other ? " with these filters" : ""}</h2><p class="fy-empty__text">Search looks in GlobalId, name, rule, message and Revit type.</p><div class="r-acts"><button type="button" class="fy-btn" data-unq>Clear the search</button>${other ? '<button type="button" class="fy-btn" data-clear>Clear search and filters</button>' : ""}</div></section>`
      : '<section class="fy-card fy-empty b-empty"><h2 class="fy-empty__title">No issues match these filters</h2><button type="button" class="fy-btn" data-clear>Clear the filters</button></section>';
  } else {
    html += `<p class="endrep fy-faint"><span class="fy-kicker">End of list</span><span class="fy-mono">${nf(L.total)} of ${nf(D.V.total)} element-issues · ${esc(D.name)}</span></p>`;
  }
  if (io) io.disconnect();          // the old images are about to be thrown away
  $("bt-log").innerHTML = html;
  watchThumbs($("bt-log"));
  syncBig($("bt-log"));
}

function renderChips(L) {
  const V = D.V, X = '<span class="x" aria-hidden="true">×</span>';
  const fx = [];
  for (const a of F.ag) fx.push(`<button type="button" class="fy-chip" aria-pressed="true" data-unag="${V.agencies.indexOf(a)}" aria-label="Remove filter ${esc(a || "—")}">${esc(a || "—")}${X}</button>`);
  for (const m of F.md) fx.push(`<button type="button" class="fy-chip" aria-pressed="true" data-unmodel="${V.models.indexOf(m)}" aria-label="Remove filter ${esc(m)}" title="${esc(m)}"><span class="fy-mono">${esc(midTrunc(m))}</span>${X}</button>`);
  const where = [F.st !== null ? storeyName(F.st) : null, F.ent !== null ? entityName(F.ent) : null].filter((x) => x !== null);
  if (where.length) fx.push(`<button type="button" class="fy-chip" aria-pressed="true" data-unwhere aria-label="Remove filter ${esc(where.join(" · "))}">${esc(where.join(" · "))}${X}</button>`);
  if (fx.length > 1 || (fx.length && F.q)) fx.push('<button type="button" class="fy-btn fy-btn--link" data-clear>Clear all</button>');
  $("bt-fx").innerHTML = fx.join("");
  const shown = $("bt-shown"), prev = shown.dataset.n;
  shown.innerHTML = isFiltering(F) ? `<b>${nf(L.total)}</b> of ${nf(V.total)} element-issues` : `<b>${nf(V.total)}</b> element-issues`;
  shown.dataset.n = L.total;
  if (prev !== undefined && +prev !== L.total && !reduced()) shown.querySelector("b").classList.add("bump");
  const note = filterNote(V, F, L.total), whole = $("bt-whole");
  whole.textContent = note;
  whole.hidden = !note;
}

// ── snapshots ────────────────────────────────────────────────────────────────
// Thumbnails are decoded only when their row comes near the screen (or the PDF report asks
// for them), scaled to 320 px by createImageBitmap, re-encoded as a small JPEG and kept as
// a blob URL; the full-size bitmap is closed at once. A full-size object URL exists only
// for the expanded row's big snapshot and the lightbox, and is revoked as soon as neither
// shows it. Open another .bcfzip revokes the lot.

const thumbs = new Map();          // entry name -> blob URL, "bad", or a pending Promise
const bigUrls = new Map();         // entry name -> full-size object URL (expanded rows)
let io = null, gen = 0, active = 0;
const waiting = [];
const mime = (name) => (/\.png$/i.test(name) ? "image/png" : "image/jpeg");

async function slot() {
  if (active < 4) { active += 1; return; }
  await new Promise((go) => waiting.push(go));
}
function release() {
  const next = waiting.shift();
  if (next) next(); else active -= 1;
}

async function makeThumb(name) {
  const g = gen;
  await slot();
  try {
    if (g !== gen) return "bad";
    const bmp = await createImageBitmap(new Blob([D.files[name]], { type: mime(name) }),
                                        { resizeWidth: 320, resizeQuality: "medium" });
    let blob;
    try {
      if (typeof OffscreenCanvas !== "undefined") {
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        c.getContext("2d").drawImage(bmp, 0, 0);
        blob = await c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
      } else {
        const c = document.createElement("canvas");
        c.width = bmp.width; c.height = bmp.height;
        c.getContext("2d").drawImage(bmp, 0, 0);
        blob = await new Promise((done) => c.toBlob(done, "image/jpeg", 0.8));
      }
    } finally {
      bmp.close();
    }
    const url = URL.createObjectURL(blob);
    if (g !== gen) { URL.revokeObjectURL(url); return "bad"; }
    return url;
  } catch {
    return "bad";                    // an image the browser cannot decode: shown as none
  } finally {
    release();
  }
}

function thumb(name) {
  let t = thumbs.get(name);
  if (!t) {
    t = makeThumb(name).then((url) => { if (thumbs.get(name) === t) thumbs.set(name, url); return url; });
    thumbs.set(name, t);
  }
  return Promise.resolve(t);
}

function setThumb(img, url) {
  if (url === "bad") {
    const box = img.closest(".snap, .p-snap");
    if (box) { box.classList.add("none"); img.replaceWith(Object.assign(document.createElement("span"), { textContent: "no preview" })); }
  } else img.src = url;
}

function watchThumbs(root) {
  if (!io) {
    io = new IntersectionObserver((seen) => {
      for (const e of seen) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        const img = e.target;
        thumb(img.dataset.thumb).then((url) => { if (img.isConnected) setThumb(img, url); });
      }
    }, { rootMargin: "400px" });
  }
  root.querySelectorAll("img[data-thumb]").forEach((img) => {
    const t = thumbs.get(img.dataset.thumb);
    if (typeof t === "string") setThumb(img, t); else io.observe(img);
  });
}

const fullUrl = (name) => URL.createObjectURL(new Blob([D.files[name]], { type: mime(name) }));

/** Big snapshots in expanded rows: a full-size URL per image on show, revoked when gone. */
function syncBig(root) {
  const want = new Set();
  root.querySelectorAll("img[data-big]").forEach((img) => {
    const name = img.dataset.big;
    want.add(name);
    if (!bigUrls.has(name)) bigUrls.set(name, fullUrl(name));
    img.src = bigUrls.get(name);
  });
  for (const [name, url] of bigUrls) if (!want.has(name)) { URL.revokeObjectURL(url); bigUrls.delete(name); }
}

function revokeAll() {
  gen += 1;
  if (io) io.disconnect();
  for (const t of thumbs.values()) if (typeof t === "string" && t !== "bad") URL.revokeObjectURL(t);
  thumbs.clear();
  for (const url of bigUrls.values()) URL.revokeObjectURL(url);
  bigUrls.clear();
  if ($("bt-lb").open) $("bt-lb").close();
  $("bt-print").innerHTML = NO_REPORT;
}

// ── lightbox: every snapshot of the issue, topic by topic (a native <dialog>) ─

let LB = null;
function openLb(isId, guid, idx) {
  const is = D.V.issues.find((i) => i.id === isId);
  if (!is) return;
  const shown = new Set(is.rows.filter((r) => matches(r, F)).map((r) => r.TopicGuid));
  const seq = [];
  for (const t of is.topics) if (shown.has(t.guid)) t.snaps.forEach((name, k) => seq.push({ t, k, name }));
  if (!seq.length) return;
  let at = seq.findIndex((s) => s.t.guid === guid && s.k === idx);
  if (at < 0) at = 0;
  LB = { is, seq, at, back: document.activeElement, url: null };
  drawLb();
  $("bt-lb").showModal();
  $("bt-lb-x").focus();
}
function drawLb() {
  const { is, seq, at } = LB, s = seq[at];
  if (LB.url) URL.revokeObjectURL(LB.url);
  LB.url = fullUrl(s.name);
  const img = document.createElement("img");
  img.alt = "Snapshot " + s.t.code;
  img.src = LB.url;
  $("bt-lb-img").replaceChildren(img);
  const n = is.rows.filter((r) => r.TopicGuid === s.t.guid && matches(r, F)).length;
  const where = s.t.storey === null ? plural(s.t.levels.length, "storey") : storeyName(s.t.storey);
  $("bt-lb-t").innerHTML = `<b>${esc(s.t.code)}${s.t.snaps.length > 1 ? " · " + (s.k + 1) + "/" + s.t.snaps.length : ""}</b>${esc(entityName(is.entity))} · ${esc(where)} · ${plural(n, "element")} · <span class="fy-mono">${at + 1} of ${seq.length}</span>`;
  $("bt-lb-prev").disabled = $("bt-lb-next").disabled = seq.length < 2;
}
function stepLb(d) {
  if (!LB) return;
  LB.at = (LB.at + d + LB.seq.length) % LB.seq.length;
  drawLb();
}
$("bt-lb-prev").addEventListener("click", () => stepLb(-1));
$("bt-lb-next").addEventListener("click", () => stepLb(1));
$("bt-lb-x").addEventListener("click", () => $("bt-lb").close());
$("bt-lb").addEventListener("click", (e) => { if (e.target.id === "bt-lb") $("bt-lb").close(); });
$("bt-lb").addEventListener("keydown", (e) => {
  if (e.key === "ArrowRight") stepLb(1);
  else if (e.key === "ArrowLeft") stepLb(-1);
});
$("bt-lb").addEventListener("close", () => {
  if (!LB) return;
  if (LB.url) URL.revokeObjectURL(LB.url);
  $("bt-lb-img").replaceChildren();
  const back = LB.back;
  LB = null;
  if (back && back.isConnected && back.focus) back.focus();
});

// ── copy ─────────────────────────────────────────────────────────────────────

function copyIds(id) {
  const is = D.V.issues.find((i) => i.id === id);
  const rows = is.rows.filter((r) => matches(r, F)), tg = pickedTopic(id, rows);
  const ids = rows.filter((r) => !tg || r.TopicGuid === tg).map((r) => r.GlobalId);
  const txt = ids.join("\n");
  const done = () => toast("Copied " + plural(ids.length, "GlobalId"));
  const fallback = () => {
    const ta = document.createElement("textarea");
    ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.append(ta); ta.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { /* nothing more to try */ }
    ta.remove();
    if (copied) done(); else toast("The browser blocked copying. Select the GlobalIds in the table instead.");
  };
  // navigator.clipboard needs a secure context (localhost / https); file:// is not one
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(txt).then(done, fallback);
  else fallback();
}

// ── the downloads — the data files are always the whole archive ──────────────
// The datestamp is read inside each handler: the file is named after the day it was
// actually asked for.

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  // revoking synchronously can cancel the download the click just started
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** ExcelJS is ~0.8 MB, so it loads only when a workbook is actually asked for. */
async function ensureExcel() {
  if (!window.ExcelJS) await import("./vendor/exceljs.bare.min.js");
  return window.ExcelJS;
}

function btnBusy(btn, text) {
  const old = btn.textContent;
  btn.dataset.busy = "1";
  btn.setAttribute("aria-disabled", "true");
  btn.textContent = text;
  return (after, ms) => {
    btn.textContent = after || old;
    setTimeout(() => {
      btn.textContent = old;
      delete btn.dataset.busy;
      btn.removeAttribute("aria-disabled");
    }, after ? ms : 0);
  };
}

async function download(btn, kind) {
  if (btn.dataset.busy) return;
  if (kind === "pdf") return printReport(btn);
  // captured before the first await: Open another .bcfzip mid-download clears D
  const { rows, snaps } = D, sheets = D.V.entities.length;
  const done = btnBusy(btn, kind === "zip" ? "Zipping…" : kind === "xlsx" ? "Building…" : "Writing…");
  await nextFrame();              // zipSync and the workbook block, so the label paints first
  const stamp = dateStamp();
  let name, note;
  try {
    if (kind === "csv") {
      name = "mc_issues_" + stamp + ".csv";
      save(new Blob([csvBytes(rows)], { type: "text/csv" }), name);
      note = plural(rows.length, "row") + " · Schema v2";
    } else if (kind === "zip") {
      name = "mc_snapshots_" + stamp + ".zip";
      save(new Blob([zipSnapshots(snaps)], { type: "application/zip" }), name);
      note = plural(Object.keys(snaps).length, "image");
    } else {
      name = "mc_issues_" + stamp + ".xlsx";
      const ExcelJS = await ensureExcel();
      const buf = await buildWorkbook(rows, ExcelJS.Workbook).xlsx.writeBuffer();
      save(new Blob([buf], { type: XLSX_MIME }), name);
      note = plural(sheets, "entity sheet") + " + Summary";
    }
  } catch (err) {
    done();
    toast("The " + kind + " could not be built: " + ((err && err.message) || err));
    return;
  }
  done("Saved ✓", 1600);
  toast("Saved " + name + " · " + note);
}

// ── the PDF report: the browser's own print, of the list as filtered ─────────
// #bt-print is built here and shown only in print. Every group is expanded, every row is
// listed, each issue carries ONE snapshot (the 320 px thumbnail, not the full image), and
// the images are decoded before print() is called so none prints blank.

let printing = false;            // the button has built the report: beforeprint leaves it be
let savedTitle = null;

/** The file name in the page footer: @page margin boxes take a string, not an element. */
function pageCss() {
  const s = (D ? D.name : "").replace(/[\\"]/g, "\\$&").replace(/[\n\r]/g, " ");
  $("bt-page-css").textContent = `@media print { @page { @bottom-left { content: "${s}"; } } }`;
}

function printCellsHTML() {
  const V = D.V;
  const span = V.entities.length + 1;
  let body = "";
  storeyBreaks((s, i, ground, gap) => {
    if (ground) body += `<tr class="hm-gl"><th><span>GROUND</span></th><td colspan="${span}"><div></div></td></tr>`;
    if (gap) body += `<tr class="hm-gap"><th></th><td colspan="${span}"></td></tr>`;
    body += `<tr><th scope="row" class="p-rl ${s.zone === "none" ? "ns" : ""}"><b>${esc(s.code)}</b><span>${esc(storeyName(s.name))}</span></th>`;
    V.entities.forEach((e, j) => {
      const n = H.cells[i][j];
      body += n ? `<td><span class="hm-c b${band(n)}">${nf(n)}</span></td>` : '<td><span class="hm-z">·</span></td>';
    });
    body += `<td class="hm-rt">${H.rowTotals[i] ? nf(H.rowTotals[i]) : "·"}</td></tr>`;
  });
  return `<table class="hm p-hm">
    <thead><tr><th></th>${V.entities.map((e) => `<th scope="col" class="p-ch"><b>${e.ch}</b><span>${esc(e.short)}</span></th>`).join("")}<th scope="col" class="p-tot">Total</th></tr></thead>
    <tbody>${body}</tbody>
    <tfoot><tr><th scope="row" class="hm-tl p-tot">Total</th>${H.colTotals.map((n) => `<td class="hm-ct">${n ? nf(n) : "·"}</td>`).join("")}<td class="hm-ct all">${nf(H.total)}</td></tr></tfoot>
  </table>`;
}

function renderPrint() {
  const V = D.V, P = printView(V, F);
  H = heat(V, F);
  const byAg = countBy(V, F, "Agency", "ag");
  const tops = new Set();
  for (const s of P.sections) for (const p of s.panels) for (const it of p.items) for (const r of it.rows) tops.add(r.TopicGuid);
  const summary = filterSummary(V, F, P.total);
  const total = isFiltering(F) ? `${nf(P.total)} <span class="p-of">of ${nf(V.total)}</span>` : nf(V.total);
  // topics and snapshots: the archive's, or with a filter on, those of the topics shown
  const filtering = isFiltering(F);
  const nTopics = filtering ? tops.size : V.topicCount;
  const nSnaps = filtering ? [...tops].reduce((n, g) => n + (V.topics.get(g)?.snaps.length || 0), 0)
                           : Object.keys(D.snaps).length;

  let list = "";
  for (const s of P.sections) {
    const e = s.entity;
    list += `<section class="p-sec"><h2 class="p-sec-h"><span class="p-chn">${e.ch}</span>${esc(entityName(e.name))}<span class="p-n">${plural(s.count, "element-issue")} · ${plural(s.topics, "topic")}</span></h2>`;
    for (const { panel: p, count, items } of s.panels) {
      list += `<h3 class="p-pan-h">${esc(entityName(e.name))}<i>·</i><span class="st">${esc(p.sub)}</span><span class="p-n">${nf(count)}</span></h3>`;
      for (const it of items) {
        const is = it.issue, m = issueMessage(it.topics.map((t) => t.message));
        const ty = is.types === 0 ? "per element" : plural(is.types, "Revit type");
        const st = new Set(it.rows.map((r) => r.Level));
        list += `<article class="p-iss">
          <div class="p-head">
            <div class="p-snap ${it.snap ? "" : "none"}">${it.snap ? `<img alt="" data-thumb="${esc(it.snap)}">` : "no snapshot"}</div>
            <div class="p-txt">
              <p class="p-msg">${is.rank ? `<span class="p-ff">Fix first ${is.rank}</span> ` : ""}${msgHTML(m)}</p>
              <p class="p-meta"><span class="rid">${esc(is.rule)}</span> · ${is.agencies.map((a) => esc(a || "—")).join(" · ")} · ${plural(it.topics.length, "topic")} · ${plural(it.rows.length, "element")} · ${ty} · ${st.size === 1 ? esc(storeyName([...st][0])) : plural(st.size, "storey")}</p>
            </div>
          </div>
          <table class="p-tab">
            <thead><tr><th class="lv">Level</th><th>Name</th><th class="g">GlobalId</th><th class="md">Model</th></tr></thead>
            <tbody>${it.rows.map((r) => `<tr>${levelCell(r.Level)}<td class="nm">${esc(r.Name)}</td><td class="g">${esc(r.GlobalId)}</td>${modelCell(r.Model, 20)}</tr>`).join("")}</tbody>
          </table>
        </article>`;
      }
    }
    list += "</section>";
  }

  $("bt-print").innerHTML = `
    <div class="p-cover">
      <p class="fy-kicker">BCF Triage · Model Checker issues</p>
      <h1 class="fy-title p-title">${esc(D.name)}</h1>
      ${summary ? `<p class="p-filter">${esc(summary)}</p>` : ""}
      <dl class="p-facts">
        <div><dt>Received</dt><dd>${receivedHTML()}</dd></div>
        <div><dt>Open element-issues</dt><dd class="p-big">${total}</dd></div>
        <div><dt>Topics · snapshots${filtering ? " (filtered)" : ""}</dt><dd>${nf(nTopics)} · ${nf(nSnaps)}</dd></div>
        <div><dt>Agencies</dt><dd>${V.agencies.map((a) => `${esc(a || "—")} <b>${nf(byAg.get(a) || 0)}</b>`).join(" · ")}</dd></div>
        <div class="p-models"><dt>Models</dt><dd>${V.models.map((m) => `<span>${esc(m)}</span>`).join("") || "—"}</dd></div>
      </dl>
      <h2 class="fy-kicker p-hm-h">Storey × entity</h2>
      ${legendHTML()}
      ${printCellsHTML()}
    </div>
    <div class="p-list">${list || '<p class="p-empty">No issues match these filters.</p>'}</div>`;
  pageCss();
}

/** Every thumbnail the report shows, made and decoded. */
async function printImages() {
  await Promise.all([...$("bt-print").querySelectorAll("img[data-thumb]")].map(async (img) => {
    const url = await thumb(img.dataset.thumb);
    if (!img.isConnected) return;
    setThumb(img, url);
    if (url !== "bad") { try { await img.decode(); } catch { /* prints as it is */ } }
  }));
}

function printTitle(on) {
  if (on && savedTitle === null) { savedTitle = document.title; document.title = "mc_issues_" + dateStamp(); }
  if (!on && savedTitle !== null) { document.title = savedTitle; savedTitle = null; }
}

async function printReport(btn) {
  const done = btnBusy(btn, "Preparing…");
  const mine = D;                 // Open another .bcfzip while this waits: print nothing
  await nextFrame();
  try {
    if (D !== mine) return;
    renderPrint();
    await printImages();
  } catch (err) {
    done();
    toast("The PDF report could not be prepared: " + ((err && err.message) || err));
    return;
  }
  done();
  if (D !== mine) { printTitle(false); return; }
  printing = true;
  printTitle(true);               // the save dialog prefills the name from the title
  window.print();
}

// Ctrl+P / the browser's menu: build the report too (images already made print; the rest
// would be blank, so the button is the way that waits for them).
addEventListener("beforeprint", () => {
  if (!D) { $("bt-print").innerHTML = NO_REPORT; pageCss(); return; }
  if (printing) return;
  renderPrint();
  $("bt-print").querySelectorAll("img[data-thumb]").forEach((img) => {
    const t = thumbs.get(img.dataset.thumb);
    if (typeof t === "string") return setThumb(img, t);
    // not decoded yet, and print cannot wait for it: say how to get it
    img.parentElement.classList.add("none");
    img.replaceWith("Use Download PDF report to include snapshots");
  });
  printTitle(true);
});
addEventListener("afterprint", () => { printing = false; printTitle(false); });

function backToDrop() {
  revokeAll();
  D = null;
  F = noFilter();
  U = blankUi();
  H = null;
  $("bt-result").innerHTML = "";
  $("bt-result").hidden = true;
  $("bt-intake").hidden = false;
  banner("");
  window.scrollTo(0, 0);
}

// ── interaction ──────────────────────────────────────────────────────────────

const toggle = (set, x) => (set.has(x) ? set.delete(x) : set.add(x));

function goTo(id) {
  const is = D.V.issues.find((i) => i.id === id);
  if (!is) return;
  if (!is.rows.some((r) => matches(r, F))) { F = noFilter(); $("bt-q").value = ""; }
  const e = D.V.entities.find((x) => x.name === is.entity);
  U.shut.delete(e.id);
  for (const p of e.panels) if (p.issues.includes(is)) U.panShut.delete(p.id);
  U.open.add(id);
  update();
  const row = $("bt-" + id);
  if (row) {
    row.scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "center" });
    row.querySelector(".disc").focus({ preventScroll: true });
  }
}

$("bt-result").addEventListener("click", (e) => {
  if (!D) return;
  const t = e.target, V = D.V;
  const hit = (sel) => t.closest(sel);
  let b;
  if ((b = hit("[data-dl]"))) {
    if (b.dataset.dl === "new") return backToDrop();
    return download(b, b.dataset.dl);
  }
  if ((b = hit("[data-pg]"))) { U.page.set(b.dataset.tg, +b.dataset.pg); return update(); }
  if ((b = hit("[data-lb]"))) return openLb(b.dataset.lb, b.dataset.t, +(b.dataset.i || 0));
  if ((b = hit("[data-tp]"))) { U.topic[b.dataset.is] = b.dataset.tp || undefined; U.all.delete(b.dataset.is); return update(); }
  if ((b = hit("[data-all]"))) { toggle(U.all, b.dataset.all); return update(); }
  if ((b = hit("[data-copy]"))) return copyIds(b.dataset.copy);
  if ((b = hit("[data-ag]"))) { toggle(F.ag, V.agencies[+b.dataset.ag]); return update(); }
  if ((b = hit("[data-unag]"))) { F.ag.delete(V.agencies[+b.dataset.unag]); return update(); }
  if ((b = hit("[data-model]"))) { toggle(F.md, V.models[+b.dataset.model]); return update(); }
  if ((b = hit("[data-unmodel]"))) { F.md.delete(V.models[+b.dataset.unmodel]); return update(); }
  if ((b = hit("[data-go]"))) return goTo(b.dataset.go);
  if ((b = hit("[data-cell]"))) {
    const [i, j] = b.dataset.cell.split(",").map(Number);
    const s = V.storeys[i].name, en = V.entities[j].name;
    const same = F.st === s && F.ent === en;
    F.st = same ? null : s; F.ent = same ? null : en;
    return update();
  }
  if ((b = hit("[data-hst]"))) {
    const s = V.storeys[+b.dataset.hst].name;
    const same = F.st === s && F.ent === null;
    F.st = same ? null : s; F.ent = null;
    return update();
  }
  if ((b = hit("[data-hent]"))) {
    const en = V.entities[+b.dataset.hent].name;
    const same = F.ent === en && F.st === null;
    F.ent = same ? null : en; F.st = null;
    return update();
  }
  if (hit("[data-unwhere]")) { F.st = null; F.ent = null; return update(); }
  if (hit("[data-unq]")) { F.q = ""; $("bt-q").value = ""; $("bt-q").focus(); return update(); }
  if (hit("[data-clear]")) { F = noFilter(); $("bt-q").value = ""; return update(); }
  if ((b = hit("[data-sec]"))) { toggle(U.shut, b.dataset.sec); return update(); }
  if ((b = hit("[data-pan]"))) { toggle(U.panShut, b.dataset.pan); return update(); }
  if (hit(".c-x")) return;
  if ((b = hit("[data-row]"))) { toggle(U.open, b.dataset.row); return update(); }
});

// the big snapshot in an expanded row is a role=button div: Enter / Space open it
document.addEventListener("keydown", (e) => {
  if (!D || (e.key !== "Enter" && e.key !== " ")) return;
  const t = e.target;
  if (t.matches && t.matches(".view[data-lb]")) { e.preventDefault(); openLb(t.dataset.lb, t.dataset.t, +(t.dataset.i || 0)); }
});

// hover / focus read-outs: a heat-map cell's numbers, a Fix first item's cells
const result = $("bt-result");
result.addEventListener("pointerover", (e) => {
  if (!D) return;
  const c = e.target.closest("#bt-hm [data-cell]");
  if (c) return hmRead(c.dataset.cell);
  const ff = e.target.closest("[data-ff]");
  if (ff) hmTrace(ff.dataset.ff);
});
result.addEventListener("pointerout", (e) => {
  if (!D) return;
  const c = e.target.closest("#bt-hm [data-cell]");
  if (c && !c.contains(e.relatedTarget)) hmRead();
  const ff = e.target.closest("[data-ff]");
  if (ff && !ff.contains(e.relatedTarget)) hmTrace();
});
result.addEventListener("focusin", (e) => {
  if (!D) return;
  const ff = e.target.closest("[data-ff]");
  if (ff) hmTrace(ff.dataset.ff);
  else if (e.target.closest("#bt-hm [data-cell]")) hmRead(e.target.dataset.cell);
});
result.addEventListener("focusout", (e) => { if (D && e.target.closest("[data-ff]")) hmTrace(); });

// ── intake wiring ────────────────────────────────────────────────────────────

$("bt-file").addEventListener("change", (e) => { accept(e.target.files); e.target.value = ""; });
$("bt-sample").addEventListener("click", trySample);
const drop = $("bt-drop");
["dragover", "dragenter"].forEach((ev) => drop.addEventListener(ev, (e) => {
  e.preventDefault();
  if (!running) drop.classList.add("over");
}));
["dragleave", "dragend", "drop"].forEach((ev) =>
  drop.addEventListener(ev, () => drop.classList.remove("over")));
drop.addEventListener("drop", (e) => { e.preventDefault(); accept(e.dataTransfer.files); });
