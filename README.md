# bcf-triage

Turns a CORENET X Model Checker `.bcfzip` into a filterable issue list, a CSV, an
Excel workbook and a printable PDF report — entirely in the browser. Nothing is uploaded: the archive is read in
your tab and discarded when you close it.

**Use it:** https://chunyen93.github.io/bcf-triage/

![BCF Triage with the sample archive loaded: issue counts by agency, a storey × entity heat map, and the issue list](docs/screenshot.png)

Not affiliated with or endorsed by BCA or CORENET X.

## Run it

In the browser:

```sh
python3 -m http.server
```

then open http://localhost:8000. A server is needed only because browsers refuse
JavaScript modules over `file://`. The libraries it uses are committed in `vendor/`,
so there is no build step.
"Try a sample file" on the first page loads the synthetic fixture.

"Download PDF report" opens the browser's print dialog: choose "Save as PDF". The report
holds the list exactly as filtered on screen; the workbook, CSV and snapshots zip always
hold the whole archive.

Best in Chrome or Edge (the PDF page numbers use a print feature Firefox and Safari lack).

The look is the Fold-y design system in `design-system/`; its type is IBM Plex, under the
SIL Open Font License (`design-system/fonts/OFL.txt`). The page's own CSS (`page.css`)
is layout only.

From the command line (Node 20 or later, after `npm ci`):

```sh
node convert.js <file.bcfzip> <outdir> [--date YYYYMMDD] [--snapshots]
```

writes `mc_issues_<date>.csv` and `mc_issues_<date>.xlsx` into `<outdir>`, and with
`--snapshots` a zip of the topic snapshot images.

## Test it

```sh
npm ci && npm test
```

The tests run the synthetic fixtures in `test/fixtures/` through the same code the page
runs. The CSV must match the Python reference's output byte for byte.

## The CSV contract

The CSV layout is frozen: see [`reference/bcf-csv-standard.md`](reference/bcf-csv-standard.md).
`reference/parse_bcfzip.py` is the reference implementation the browser code is checked
against (`pip install -r reference/requirements.txt` to run it).

## Licence

MIT — see `LICENSE`. Third-party licences: `THIRD_PARTY_LICENSES.md`.
