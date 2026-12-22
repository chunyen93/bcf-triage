"""Dev-only: write the synthetic Model Checker fixtures into test/fixtures/.

    python reference/make_test_bcfzip.py

Every byte is invented — no real project data is in this file or in what it writes.
The output is FULLY DETERMINISTIC (fixed GUIDs, fixed zip timestamps, stored entries,
no randomness), so regenerating it must not move the committed golden CSV.

Two files come out. Neither is called ModelChecker.bcfzip: that is what the real checker
names its export, and a real one dropped into the fixtures folder once landed on top of the
fixture. The synthetic files carry a name a checker will never produce.

  mc_fixture.bcfzip          the golden fixture. `reference/parse_bcfzip.py` reads it and its
                             CSV is committed as test/fixtures/mc_issues.golden.csv, so
                             everything in here has to be something the frozen reference
                             implementation survives.
  mc_fixture_corrupt.bcfzip  topics whose mc.json cannot be read at all. It is a SEPARATE
                             file on purpose: parse_bcfzip.py has no error handling around
                             json.loads, so a corrupt entry in the golden fixture would
                             make the reference run impossible. The browser/Node parser
                             must skip these and carry on, which is what test/test-bcf.js
                             asserts against this file.

Coverage in mc_fixture.bcfzip: seven IfcEntity values (IfcSpace carries Level + Name),
three agencies, topics with several elements (one topic explodes into several CSV rows),
one duplicate IssueKey (same GlobalId + RuleId + digit-stripped Message, different run
sequence — the first occurrence must win), digit-heavy messages, a message with a comma
and one with a double quote (CSV quoting), a non-ASCII message, mc.json with and without
a utf-8 BOM, markup Descriptions using XML entities and CDATA, a topic with no elements,
a topic with no mc.json, a topic whose only content is a snapshot, and two topics for
CSV formula injection (Descriptions "=1+1" and "@SUM(1+1)", an ObjectType starting "-"
that must get the ' prefix, and Level "-1" / Name "-0.5", plain numbers that must not).
"""

import json
import os
import struct
import zipfile
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "test", "fixtures")

BOM = b"\xef\xbb\xbf"
# 1980-01-01 is the earliest a zip can record; a fixed one keeps the archive byte-stable
ZIP_DATE = (1980, 1, 1, 0, 0, 0)

BCF_VERSION = b"""<?xml version="1.0" encoding="utf-8"?>
<Version VersionId="2.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <DetailedVersion>2.1</DetailedVersion>
</Version>
"""


def png(red, green, blue):
    """A real 1x1 RGBA PNG. Different colours give different bytes, so the snapshot
    zip can be checked for having copied each image rather than one of them twice."""
    def chunk(tag, data):
        body = tag + data
        return (struct.pack(">I", len(data)) + body
                + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF))
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)      # 1x1, 8-bit RGBA
    pixel = bytes([0, red & 255, green & 255, blue & 255, 255])  # filter byte + one pixel
    idat = zlib.compress(pixel, 9)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", idat) + chunk(b"IEND", b""))


def gid(tag, n):
    """A 22-character IFC-style GlobalId built from a fixed tag, never a random one."""
    return ("0Q%s%04d" % (tag, n)).ljust(22, "$")


def el(global_id, entity, predefined, object_type, storey, long_name, model):
    return {"globalId": global_id, "productTypeName": entity,
            "predefinedType": predefined, "objectType": object_type,
            "storey": storey, "longName": long_name, "model": model}


def mc_json(topic, bom=False):
    """mc.json as the checker writes it: JSON *inside* a JSON string (double-encoded)."""
    payload = {"id": topic["guid"], "sequenceCode": topic["code"],
               "agency": topic["agency"], "data": {"Description": topic["message"]},
               "elements": topic["elements"]}
    raw = json.dumps(json.dumps(payload)).encode("utf-8")
    return (BOM + raw) if bom else raw


def markup(topic, bom=False):
    parts = ['<?xml version="1.0" encoding="utf-8"?>',
             '<Markup xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
             '  <Topic Guid="%s" TopicType="Issue" TopicStatus="Open">' % topic["guid"],
             "    <Title>%s</Title>" % topic["code"],
             "    <Description>%s</Description>" % topic["description"],
             "  </Topic>"]
    for i in range(topic["snapshots"]):
        name = "snapshot.png" if i == 0 else "snapshot%d.png" % (i + 1)
        parts += ['  <Viewpoints Guid="%s-v%d">' % (topic["guid"], i + 1),
                  "    <Snapshot>%s</Snapshot>" % name,
                  "  </Viewpoints>"]
    parts += ["</Markup>", ""]
    raw = "\n".join(parts).encode("utf-8")
    return (BOM + raw) if bom else raw


def topic_entries(topic):
    """[(zip name, bytes)] for one topic folder, in the order a checker writes them."""
    out = []
    mc = topic.get("mc", "normal")
    if mc == "normal":
        out.append(("%s/mc.json" % topic["guid"], mc_json(topic, topic.get("bom_mc"))))
    elif mc != "missing":
        out.append(("%s/mc.json" % topic["guid"], mc))       # raw, deliberately unreadable
    out.append(("%s/markup.bcf" % topic["guid"], markup(topic, topic.get("bom_markup"))))
    for i in range(topic["snapshots"]):
        name = "snapshot.png" if i == 0 else "snapshot%d.png" % (i + 1)
        out.append(("%s/%s" % (topic["guid"], name), png(topic["shade"] + i * 40, 90, 160)))
    return out


def write_zip(path, topics):
    with zipfile.ZipFile(path, "w") as z:
        entries = [("bcf.version", BCF_VERSION)]
        for topic in topics:
            entries += topic_entries(topic)
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=ZIP_DATE)
            # STORED, not DEFLATED: the archive then has no dependency on which zlib
            # build regenerated it, so the committed fixture stays byte-identical.
            info.compress_type = zipfile.ZIP_STORED
            info.create_system = 3          # else it records the OS that ran this
            z.writestr(info, data)
    return path


# ── the golden fixture ───────────────────────────────────────────────────────
G = "2f9a1c40-%04d-4a11-9b21-6d17c0de%04d"
DOOR_A = gid("DOOR", 1)          # shared by topic 1 and topic 3 — the duplicate IssueKey

TOPICS = [
    {   # several elements, several entities: one topic, three CSV rows
        "guid": G % (1, 1), "code": "QC003B-000101", "agency": "BCA", "shade": 20,
        "message": "Door leaf clear width is 0.812m; the required minimum is 0.850m.",
        "description": "Quality Check; QC003B; Doors &amp; Openings; Report 001; "
                       "ARC_BlockA.ifc",
        "snapshots": 2,
        "elements": [
            el(DOOR_A, "IfcDoor", "DOOR", "M_Single-Flush:0915 x 2134mm",
               "Level 01", "Main Entry Door", "ARC_BlockA.ifc"),
            el(gid("DOOR", 2), "IfcDoor", "DOOR", "M_Double-Flush:1800 x 2134mm",
               "Level 02", "Lobby Door", "ARC_BlockA.ifc"),
            el(gid("WALL", 1), "IfcWall", "SOLIDWALL", "Basic Wall:RC 200mm",
               "Level 01", "Party Wall A", "ARC_BlockA.ifc"),
        ],
    },
    {   # IfcSpace with Level + Name filled — the pair Revit needs to find a room
        "guid": G % (2, 2), "code": "QC005A-000202", "agency": "SCDF", "shade": 60,
        "message": "Room area 1.982m2 is below the minimum 3.000m2 for this usage.",
        "description": "Quality Check; QC005A; Space Requirements; Report 001; "
                       "ARC_BlockA.ifc",
        "snapshots": 1,
        "elements": [
            el(gid("SPCE", 1), "IfcSpace", "SPACE", "", "Level 01", "Store 01-12",
               "ARC_BlockA.ifc"),
            el(gid("SPCE", 2), "IfcSpace", "SPACE", "", "Level 02", "Riser 02-03",
               "ARC_BlockA.ifc"),
        ],
    },
    {   # same GlobalId + RuleId, same message once digits are stripped, later sequence:
        # one IssueKey, and the FIRST row (topic 1) is the one that must survive
        "guid": G % (3, 3), "code": "QC003B-000377", "agency": "BCA", "shade": 100,
        "message": "Door leaf clear width is 0.799m; the required minimum is 0.850m.",
        "description": "Quality Check; QC003B; Doors &amp; Openings; Report 002; "
                       "ARC_BlockA.ifc",
        "snapshots": 1,
        "elements": [
            el(DOOR_A, "IfcDoor", "DOOR", "M_Single-Flush:0915 x 2134mm",
               "Level 01", "Main Entry Door", "ARC_BlockA.ifc"),
        ],
    },
    {   # no mc.json at all: contributes no rows, but its snapshot still belongs to the zip
        "guid": G % (4, 4), "code": "QC000X-000000", "agency": "", "shade": 140,
        "message": "", "description": "Quality Check; snapshot only; Report 001",
        "snapshots": 1, "elements": [], "mc": "missing",
    },
    {   # a comma in the message — the CSV writer has to quote this field
        "guid": G % (5, 5), "code": "QC001A-000305", "agency": "URA", "shade": 180,
        "message": "Storey name 'L1' does not follow the convention, expected 'Storey 1'.",
        "description": "Quality Check; QC001A; Storey Naming; Report 001; ARC_BlockA.ifc",
        "snapshots": 1,
        "elements": [
            el(gid("SLAB", 1), "IfcSlab", "FLOOR", "Floor:RC 150mm", "L1",
               "Floor Slab L1", "ARC_BlockA.ifc"),
            el(gid("WIND", 1), "IfcWindow", "WINDOW", "M_Fixed:1200 x 1500mm", "L1",
               "Window W-01", "ARC_BlockA.ifc"),
        ],
    },
    {   # a double quote in the message, and &lt;/&gt; in the markup Description
        "guid": G % (6, 6), "code": "QC006C-000406", "agency": "BCA", "shade": 220,
        "message": 'ObjectType "Generic Model" is not a recognised IFC-SG classification.',
        "description": "Quality Check; QC006C; Classification &lt;none&gt;; Report 001",
        "snapshots": 1,
        "elements": [
            el(gid("PROX", 1), "IfcBuildingElementProxy", "", "Generic Models:Planter Box",
               "Level 03", "Planter Box 03", "ARC_BlockA.ifc"),
        ],
    },
    {   # utf-8 BOM on both files, non-ASCII message, CDATA around the Description
        "guid": G % (7, 7), "code": "QC004D-000507", "agency": "SCDF", "shade": 40,
        "message": "Remaining uncovered floor area is 12.75 m² across 3 spaces.",
        "description": "<![CDATA[Quality Check; QC004D; Coverage & area; Report 001]]>",
        "snapshots": 1, "bom_mc": True, "bom_markup": True,
        "elements": [
            el(gid("GEOG", 1), "IfcGeographicElement", "USERDEFINED", "SITEBOUNDARY",
               "", "Site Boundary", "ARC_Site.ifc"),
        ],
    },
    {   # a topic the checker raised against nothing: no elements, and no snapshot either
        "guid": G % (8, 8), "code": "QC003B-000608", "agency": "BCA", "shade": 80,
        "message": "No elements are affected by this rule in this model.",
        "description": "Quality Check; QC003B; Doors &amp; Openings; Report 001",
        "snapshots": 0, "elements": [],
    },
    {   # CSV formula injection: the Description would run in Excel as =1+1, the ObjectType
        # starts with "-" but is text (prefixed); Level and Name are plain negative numbers
        # (left alone, so a numeric storey name reaches Dynamo unchanged)
        "guid": G % (9, 9), "code": "QC003B-000709", "agency": "BCA", "shade": 0,
        "message": "Wall fire rating is not provided.",
        "description": "=1+1",
        "snapshots": 0,
        "elements": [
            el(gid("WALL", 7), "IfcWall", "SOLIDWALL", "-Basic Wall:RC 100mm",
               "-1", "-0.5", "ARC_BlockA.ifc"),
        ],
    },
    {   # a Description starting with "@", Excel's other formula trigger
        "guid": G % (10, 10), "code": "QC003B-000810", "agency": "BCA", "shade": 0,
        "message": "Wall acoustic rating is not provided.",
        "description": "@SUM(1+1)",
        "snapshots": 0,
        "elements": [
            el(gid("WALL", 8), "IfcWall", "SOLIDWALL", "Basic Wall:RC 100mm",
               "Level 02", "Party Wall B", "ARC_BlockA.ifc"),
        ],
    },
]

# ── the unreadable-mc.json fixture ───────────────────────────────────────────
C = "8b40e7d2-%04d-4c55-a3f0-91be44ad%04d"

CORRUPT = [
    {   # one good topic, so a run that skips everything is distinguishable from a
        # run that skipped only what it should have
        "guid": C % (1, 1), "code": "QC003B-000901", "agency": "BCA", "shade": 30,
        "message": "Door leaf clear width is 0.700m; the required minimum is 0.850m.",
        "description": "Quality Check; QC003B; Doors &amp; Openings; Report 001",
        "snapshots": 1,
        "elements": [
            el(gid("DOOR", 9), "IfcDoor", "DOOR", "M_Single-Flush:0915 x 2134mm",
               "Level 01", "Service Door", "ARC_BlockA.ifc"),
        ],
    },
    {   # truncated: the outer JSON never closes
        "guid": C % (2, 2), "code": "", "agency": "", "shade": 70, "message": "",
        "description": "Quality Check; truncated mc.json", "snapshots": 0, "elements": [],
        "mc": b'"{\\"id\\": \\"8b40e7d2\\", \\"elements\\": [',
    },
    {   # a valid JSON string whose contents are not valid JSON — the second decode fails
        "guid": C % (3, 3), "code": "", "agency": "", "shade": 110, "message": "",
        "description": "Quality Check; broken inner JSON", "snapshots": 0, "elements": [],
        "mc": json.dumps('{"id": broken, "elements": []}').encode("utf-8"),
    },
    {   # valid JSON, but not an object: nothing to read fields off
        "guid": C % (4, 4), "code": "", "agency": "", "shade": 150, "message": "",
        "description": "Quality Check; mc.json is null", "snapshots": 0, "elements": [],
        "mc": b"null",
    },
    {   # no mc.json at all
        "guid": C % (5, 5), "code": "", "agency": "", "shade": 190, "message": "",
        "description": "Quality Check; no mc.json", "snapshots": 1, "elements": [],
        "mc": "missing",
    },
]


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, topics in (("mc_fixture.bcfzip", TOPICS),
                         ("mc_fixture_corrupt.bcfzip", CORRUPT)):
        path = write_zip(os.path.join(OUT_DIR, name), topics)
        print("%-30s %d topics, %d bytes" % (name, len(topics), os.path.getsize(path)))


if __name__ == "__main__":
    main()
