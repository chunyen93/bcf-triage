#!/usr/bin/env python3
"""
parse_bcfzip.py - CORENET X Model Checker bcfzip -> standardized outputs.

Usage:
    python parse_bcfzip.py <ModelChecker.bcfzip> [-p previous_mc_issues.csv] [-o outdir]

Outputs (in outdir, default ./mc_out; <D> = YYYYMMDD run date, override with --date):
    mc_issues_<D>.csv   - frozen v2 schema, deterministic order (Dynamo contract)
    mc_diff_<D>.csv     - only when -p given: NEW / PERSISTING / FIXED per IssueKey
    mc_issues_<D>.xlsx  - Summary + one sheet per IFC entity, columns in Schema v2 order

CSV SCHEMA v2 (frozen - never reorder, never rename):
    IssueKey,GlobalId,RuleId,Agency,IfcEntity,PredefinedType,ObjectType,Level,Name,
    Message,StampText,Code,TopicGuid,Model,Description
Sort: GlobalId, RuleId, normalized Message. Encoding UTF-8, LF line endings.
IssueKey = sha1(GlobalId|RuleId|digit-stripped Message)[:10]  -> stable across
checker cycles even when sequence numbers (QC003B-000366) and measured values
(e.g. "1.982m2") change.
"""
import argparse, csv, datetime, hashlib, json, re, zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

COLUMNS = ["IssueKey", "GlobalId", "RuleId", "Agency", "IfcEntity",
           "PredefinedType", "ObjectType", "Level", "Name", "Message", "StampText",
           "Code", "TopicGuid", "Model", "Description"]

def norm_msg(msg):
    """Strip volatile numbers so the same issue matches across cycles."""
    return re.sub(r"[\d.,]+", "#", msg or "").strip()

def issue_key(global_id, rule_id, msg):
    raw = f"{global_id}|{rule_id}|{norm_msg(msg)}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]

def markup_descriptions(z):
    """topic folder -> full <Description> text from markup.bcf."""
    out = {}
    for name in z.namelist():
        if not name.endswith("markup.bcf"):
            continue
        try:
            root = ET.fromstring(z.read(name).decode("utf-8-sig"))
            node = root.find("./Topic/Description")
            if node is not None and node.text:
                out[name.rsplit("/", 1)[0]] = node.text.strip()
        except Exception:
            pass
    return out


def parse(bcfzip_path):
    rows = []
    with zipfile.ZipFile(bcfzip_path) as z:
        descs = markup_descriptions(z)
        for name in z.namelist():
            if not name.endswith("mc.json"):
                continue
            raw = z.read(name).decode("utf-8-sig")
            d = json.loads(raw)
            if isinstance(d, str):          # mc.json is double-encoded
                d = json.loads(d)
            desc = descs.get(name.rsplit("/", 1)[0], "")
            code = d.get("sequenceCode") or ""
            rule_id = code.split("-")[0] if "-" in code else code
            msg = (d.get("data") or {}).get("Description") or ""
            agency = d.get("agency") or ""
            topic = d.get("id") or ""
            for e in (d.get("elements") or []):
                gid = e.get("globalId") or ""
                stamp = f"{rule_id} | {agency} | {msg}"[:250]
                rows.append({
                    "IssueKey": issue_key(gid, rule_id, msg),
                    "GlobalId": gid,
                    "RuleId": rule_id,
                    "Agency": agency,
                    "IfcEntity": e.get("productTypeName") or "",
                    "PredefinedType": e.get("predefinedType") or "",
                    "ObjectType": e.get("objectType") or "",
                    "Level": e.get("storey") or "",
                    "Name": e.get("longName") or "",
                    "Message": msg,
                    "StampText": stamp,
                    "Code": code,
                    "TopicGuid": topic,
                    "Model": e.get("model") or "",
                    "Description": desc,
                })
    # dedupe on IssueKey, deterministic sort
    seen, out = set(), []
    rows.sort(key=lambda r: (r["GlobalId"], r["RuleId"], norm_msg(r["Message"])))
    for r in rows:
        if r["IssueKey"] not in seen:
            seen.add(r["IssueKey"])
            out.append(r)
    return out

# A cell starting with one of these is run as a formula by Excel; a plain number is not.
FORMULA_START = ("=", "+", "-", "@", "\t", "\r")
PLAIN_NUMBER = re.compile(r"[-+]?[0-9]*\.?[0-9]+")

def csv_safe(v):
    """Prefix ' to a text cell Excel would run as a formula (CSV/formula injection:
    .bcfzip text is untrusted). Plain numbers such as -100 or -0.5 are left alone.
    bcf-core.js toCsv applies the identical rule."""
    s = "" if v is None else str(v)
    if s.startswith(FORMULA_START) and not PLAIN_NUMBER.fullmatch(s):
        return "'" + s
    return s

def write_csv(rows, path, columns=None):
    """Every field goes through csv_safe first, so a value from the archive can never
    reach Excel as a formula; the writer's own quoting is applied after the prefix."""
    columns = columns or COLUMNS
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=columns, lineterminator="\n")
        w.writeheader()
        w.writerows({k: csv_safe(v) for k, v in r.items()} for r in rows)

def diff(prev_csv, new_rows):
    with open(prev_csv, newline="", encoding="utf-8-sig") as f:
        prev = {r["IssueKey"]: r for r in csv.DictReader(f)}
    new = {r["IssueKey"]: r for r in new_rows}
    out = []
    for k, r in new.items():
        out.append({**r, "DiffStatus": "PERSISTING" if k in prev else "NEW"})
    for k, r in prev.items():
        if k not in new:
            out.append({**{c: r.get(c, "") for c in COLUMNS}, "DiffStatus": "FIXED"})
    order = {"NEW": 0, "PERSISTING": 1, "FIXED": 2}
    out.sort(key=lambda r: (order[r["DiffStatus"]], r["GlobalId"], r["RuleId"]))
    return out

def write_xlsx(rows, path):
    import openpyxl
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter
    wb = openpyxl.Workbook()
    link = Font(color="0563C1", underline="single")
    def sheet_name(ent):                # openpyxl cannot name a sheet ""
        return (ent or "(no entity)")[:31]

    entities = sorted({r["IfcEntity"] for r in rows})

    # --- Summary: counts, with the entity cell linking to its sheet ---
    ws = wb.active
    ws.title = "Summary"
    counts = {}
    for r in rows:
        k = (r["IfcEntity"], r["Agency"], r["RuleId"])
        counts[k] = counts.get(k, 0) + 1
    ws.append(["IfcEntity", "Agency", "RuleId", "Issues"])
    for k in sorted(counts):
        ws.append([*k, counts[k]])
        c = ws.cell(row=ws.max_row, column=1)
        c.hyperlink = "#'%s'!A1" % sheet_name(k[0])
        c.value = k[0] or "(no entity)"
        c.font = link
    ws.append([])
    ws.append(["TOTAL", "", "", len(rows)])

    # --- One sheet per entity, columns in exact Schema v2 order ---
    sheet_cols = COLUMNS
    for ent in entities:
        ws = wb.create_sheet(sheet_name(ent))
        back = ws.cell(row=1, column=1, value="\u2190 Back to Summary")
        back.hyperlink = "#Summary!A1"
        back.font = link
        ws.append(sheet_cols)
        for r in sorted((r for r in rows if r["IfcEntity"] == ent),
                        key=lambda r: (r["Level"], r["Name"], r["RuleId"])):
            ws.append([r[c] for c in sheet_cols])

    # --- formatting: bold header row, freeze pane, sane widths ---
    widths = {"IssueKey": 12, "GlobalId": 24, "RuleId": 10, "Agency": 9,
              "IfcEntity": 24, "PredefinedType": 16, "ObjectType": 40,
              "Level": 16, "Name": 55, "Message": 70, "StampText": 70,
              "Code": 15, "TopicGuid": 38, "Model": 30, "Description": 90,
              "Issues": 8}
    for ws in wb.worksheets:
        hdr = 1 if ws.title == "Summary" else 2
        for cell in ws[hdr]:
            cell.font = Font(bold=True)
        ws.freeze_panes = "A%d" % (hdr + 1)
        for i, cell in enumerate(ws[hdr], 1):
            ws.column_dimensions[get_column_letter(i)].width = widths.get(cell.value, 14)
        for cells in ws.iter_rows():            # archive text starting "=" is never a formula
            for cell in cells:
                if cell.data_type == "f":
                    cell.data_type = "s"
    wb.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bcfzip")
    ap.add_argument("-p", "--previous", help="previous cycle mc_issues.csv for diff")
    ap.add_argument("-o", "--outdir", default="mc_out")
    ap.add_argument("--date", help="override datestamp YYYYMMDD (default: today)")
    a = ap.parse_args()
    outdir = Path(a.outdir); outdir.mkdir(parents=True, exist_ok=True)

    stamp = a.date or datetime.date.today().strftime("%Y%m%d")
    rows = parse(a.bcfzip)
    write_csv(rows, outdir / f"mc_issues_{stamp}.csv")
    write_xlsx(rows, outdir / f"mc_issues_{stamp}.xlsx")
    print(f"mc_issues_{stamp}.csv   {len(rows)} element-issues")
    print(f"mc_issues_{stamp}.xlsx  {len({r['IfcEntity'] for r in rows})} entity sheets + Summary")

    if a.previous:
        drows = diff(a.previous, rows)
        write_csv(drows, outdir / f"mc_diff_{stamp}.csv", COLUMNS + ["DiffStatus"])
        c = {}
        for r in drows:
            c[r["DiffStatus"]] = c.get(r["DiffStatus"], 0) + 1
        print(f"mc_diff_{stamp}.csv     NEW={c.get('NEW',0)} PERSISTING={c.get('PERSISTING',0)} FIXED={c.get('FIXED',0)}")

if __name__ == "__main__":
    main()
