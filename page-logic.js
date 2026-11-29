/* The page's pure helpers: no DOM, so test/test-page.js checks the same code the page runs.
 * The grouping, filters and heat map live in bcf-view.js; this file only adds what the
 * page itself decides — how a long name is shortened, when the log starts collapsed, the
 * words about a filter, and what the printed report holds.
 */

import { filtered, isFiltering } from "./bcf-view.js";

const nf = (n) => Number(n).toLocaleString("en-GB");

/** A long name shortened in the MIDDLE: the start, "…", and the larger share for the end,
 *  where model names differ ("BLK01_…MAIN_R23.ifc"). The full name belongs in a title. */
export function midTrunc(name, max = 28) {
  const c = [...String(name ?? "")];
  if (c.length <= max) return c.join("");
  const tail = Math.ceil((max - 1) * 2 / 3), head = max - 1 - tail;
  return c.slice(0, head).join("") + "…" + c.slice(c.length - tail).join("");
}

/** Entity groups start collapsed when the archive has more element-issues than this. */
export const COLLAPSE_OVER = 300;
export const startCollapsed = (total) => total > COLLAPSE_OVER;

/** The line under the download row while a filter is on; "" when none is. */
export function filterNote(V, f, shown) {
  if (!isFiltering(f)) return "";
  return "PDF shows the " + nf(shown) + " filtered; the other files hold all "
    + nf(V.total) + " element-issues.";
}

/** The filters as words, in the order the page's chips show them. */
export function filterLabels(f) {
  return [...f.ag].map((a) => a || "—")
    .concat([...(f.md || [])])
    .concat(f.st !== null ? [f.st || "No storey"] : [])
    .concat(f.ent !== null ? [f.ent || "—"] : [])
    .concat(f.q ? ["“" + f.q + "”"] : []);
}

/** The printed report's cover line about the filter; "" when none is on. */
export function filterSummary(V, f, shown) {
  if (!isFiltering(f)) return "";
  return "Filtered: " + filterLabels(f).join(" · ") + " — " + nf(shown) + " of "
    + nf(V.total) + " element-issues";
}

/** What the printed report holds: the log exactly as filtered on screen, every group
 *  (whatever is collapsed on screen), every row, and per issue the first snapshot of the
 *  first shown topic that has one (null when none has). */
export function printView(V, f) {
  const L = filtered(V, f);
  for (const s of L.sections) for (const p of s.panels) for (const it of p.items) {
    const t = it.topics.find((x) => x.snaps.length);
    it.snap = t ? t.snaps[0] : null;
  }
  return L;
}
