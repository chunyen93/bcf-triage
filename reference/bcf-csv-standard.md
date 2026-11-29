# mc_issues.csv — Schema v2 (FROZEN)

This is the contract between this converter and any downstream Dynamo graph
(stamping, isolation, diffing). **Never rename, reorder, or remove columns.**
New columns may only be appended after the last column, and only with a
version bump noted here.

**v2** — appended `Description` (column 15). Append-only, so a
v1 file still diffs correctly against a v2 run.

## Columns, in order

| # | Column | Meaning | Stable across cycles? |
|---|--------|---------|----------------------|
| 1 | IssueKey | `sha1(GlobalId\|RuleId\|digit-stripped Message)[:10]` — primary key for stamping & diff | YES — this is the whole point |
| 2 | GlobalId | IFC GlobalId (22-char). Dynamo maps it to a Revit element via `ExportUtils.GetExportId` | YES (unless element recreated) |
| 3 | RuleId | Code prefix before the dash, e.g. `QC003B` | YES |
| 4 | Agency | BCA / SCDF / URA / ... | YES |
| 5 | IfcEntity | e.g. IfcDoor, IfcSpace | YES |
| 6 | PredefinedType | e.g. DOOR, FLOOR | YES |
| 7 | ObjectType | IFC ObjectType (Revit family:type). Third axis of IFC-SG classification — for IfcBuildingElementProxy / IfcCivilElement / IfcGeographicElement this is what identifies the element | YES |
| 8 | Level | Storey name from checker | YES |
| 9 | Name | Element longName. For IfcSpace this is the Room/Space name — use with Level to find it in Revit | YES |
| 10 | Message | Checker description verbatim | mostly (measured values may change) |
| 11 | StampText | `RuleId \| Agency \| Message`, max 250 chars — write this verbatim to the `MC_Issue` parameter | derived |
| 12 | Code | Full sequence code e.g. `QC003B-000366` | NO — new number every run |
| 13 | TopicGuid | BCF topic folder GUID | NO |
| 14 | Model | Source IFC model name | YES |
| 15 | Description | Full `<Description>` message from the topic's `markup.bcf` — `Quality Check; QC003; Quality Checker; <report>; <guid>; <model>`. Superset of `Message`; kept because it carries the rule name and check family verbatim | mostly |

## Determinism rules

- Sort: `GlobalId`, then `RuleId`, then digit-stripped `Message`.
- Dedupe on `IssueKey` (first occurrence kept).
- Encoding UTF-8, no BOM; line endings LF.
- Same model state + same checker rules ⇒ byte-identical file.

## mc_diff.csv

Same 15 columns plus `DiffStatus` appended:
- `NEW` — IssueKey in this cycle, not the previous
- `PERSISTING` — in both
- `FIXED` — in previous, gone now
Sorted NEW → PERSISTING → FIXED, then GlobalId, RuleId.

## Why IssueKey ignores digits in Message

`Code` (QC003B-000366) is a run sequence number and messages embed measured
values ("remaining area: 1.982m²") that shift as the model changes. Both would
break cycle-over-cycle matching, so the key uses only GlobalId + RuleId +
message text with digit runs collapsed to `#`.

## Excel navigation

`mc_issues_<date>.xlsx` carries the same 15 columns:

- **Summary** sheet — counts by IfcEntity / Agency / RuleId. The IfcEntity
  cell in each row is a hyperlink to that entity's sheet.
- **Entity sheets** — row 1 is a "← Back to Summary" hyperlink, row 2 is the
  header, data from row 3. Frozen at A3.
- Column ORDER on the entity sheets (browser workbook): **Level, Name,
  Model** first, then the other 12 in Schema v2
  order. The workbook is the copy a person reads and filters; Model was the
  14th column. The CSV is unaffected and stays in exact Schema v2 order, and
  `parse_bcfzip.py`'s own xlsx still writes Schema v2 order. Read the
  workbook by HEADER NAME, never by column position.
- Formatting (the browser's own — `parse_bcfzip.py` writes plain cells; no
  value changes because of it):
  - **Filters** — every entity sheet has an AutoFilter on its header row
    spanning all 15 columns (A2:O<last row>), so Model, Level, RuleId etc.
    each get a dropdown. Summary filters A1:D<last data row>; the blank row
    and TOTAL sit outside the range.
  - **Header rows** (Summary row 1, entity row 2): bold white text on a solid
    fill of the app's light-theme accent (#0E8C7C), vertically centred.
  - **Back-link** A1 is bold, blue and underlined; rows 1-2 stay frozen.
  - **Long text wraps** — Name, ObjectType, Message, StampText and
    Description wrap inside narrower columns; every data cell is top-aligned
    so a wrapped row reads from its first line. GlobalId and TopicGuid stay
    wide enough to show unwrapped.
  - **Rows** carry a thin light-grey bottom border (no zebra banding — it
    goes wrong once a filter hides rows).
  - **Summary** Issues column is right-aligned as `#,##0`; TOTAL is bold with
    a top border and its value stays the plain issue count.
