#!/usr/bin/env python3
"""Collect older TSI written papers (before the official pages start) from wikiprepa.fr.

The official pages only go back to 2014 (CCINP) and 2018 (Centrale-Supélec). wikiprepa.fr keeps
older TSI papers under a stable name:
    https://wikiprepa.fr/concours/data/<bank>_<paper>_tsi_<year>.pdf
    e.g. centrale_maths-1_tsi_2015.pdf, ccinp_physique_tsi_2012.pdf
The paper slug becomes the epreuve key (maths, maths-1, physique, physique-chimie-2, chimie...).

Same storage as collect_official.py (<bank>/<year>/<key>/sujet.pdf under FILES_ROOT), same
politeness and idempotence. A paper that already has a PDF (official or earlier run) is left alone.
The source is kept in exams.source_url and exams.notes.

With --queue (default), every collected paper without exercises is put in the extraction queue
for the next night.

Usage:
    python3 scripts/collect/collect_wikiprepa.py --dry-run
    python3 scripts/collect/collect_wikiprepa.py --years 2000-2017
"""
import argparse
import json
import os
import re
import sys

from collect_official import ROOT, duration_minutes, polite_get, rest, store_pdf

LIST_URL = "https://wikiprepa.fr/concours?concours={bank}&filiere=tsi&annee={year}"
PDF_RE = re.compile(r"(?:https://wikiprepa\.fr)?/concours/data/(ccinp|centrale)_([a-z0-9-]+)_tsi_(\d{4})\.pdf")
LABELS = {"maths": "Mathématiques", "physique": "Physique", "chimie": "Chimie", "physique-chimie": "Physique-chimie"}


def paper(slug):
    """Paper slug -> (subject_code, epreuve_key, label), or None for papers we do not collect."""
    m = re.fullmatch(r"(maths|physique-chimie|physique|chimie)(?:-([12]))?", slug)
    if not m:
        return None
    base, num = m.group(1), m.group(2)
    subject = "maths" if base == "maths" else "physique-chimie"
    return subject, slug, LABELS[base] + (f" {num}" if num else "")


def listed_papers(bank, year):
    html = polite_get(LIST_URL.format(bank=bank, year=year))
    found = {}
    for b, slug, y in PDF_RE.findall(html):
        if b != bank or int(y) != year:
            continue  # pages also link to other years ("see also")
        p = paper(slug)
        if p:
            found[slug] = dict(bank=bank, year=year, subject=p[0], key=p[1], label=p[2],
                               url=f"https://wikiprepa.fr/concours/data/{b}_{slug}_tsi_{y}.pdf")
    return list(found.values())


def queue_extractions(exam_ids):
    """Night extraction jobs for collected papers that have no exercise yet."""
    queued = 0
    for exam_id in exam_ids:
        if rest("GET", f"/rest/v1/exercises?exam_id=eq.{exam_id}&select=id&limit=1"):
            continue
        try:
            rest("POST", "/rest/v1/jobs", {"type": "extract", "payload": {"exam_id": exam_id}})
            queued += 1
        except RuntimeError as e:
            if "HTTP 409" not in str(e):  # 409: already in the queue
                raise
    return queued


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--years", default="2000-2017")
    ap.add_argument("--banks", default="ccinp,centrale")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-queue", action="store_true", help="do not queue extraction jobs")
    args = ap.parse_args()
    y0, y1 = (int(x) for x in args.years.split("-")) if "-" in args.years else (int(args.years),) * 2

    items = []
    for bank in args.banks.split(","):
        for year in range(y1, y0 - 1, -1):
            try:
                found = listed_papers(bank, year)
            except Exception as e:  # noqa: BLE001 - one page failing does not stop the run
                print(f"  ! {bank} {year}: page not read: {e}", file=sys.stderr)
                continue
            print(f"  {bank:8} {year}: {', '.join(i['key'] for i in found) or '-'}")
            items += found
    print(f"{len(items)} papers listed on wikiprepa for {y0}-{y1}")
    if args.dry_run:
        return 0

    used_by = {b["code"]: b["default_used_by"] for b in rest("GET", "/rest/v1/banks?select=code,default_used_by")}
    stats = {"downloaded": 0, "skipped": 0, "errors": 0, "queued": 0}
    collected = []
    for it in items:
        rel = f"{it['bank']}/{it['year']}/{it['key']}/sujet.pdf"
        tag = f"{it['bank']} {it['year']} {it['key']}"
        try:
            exam = rest("POST", "/rest/v1/exams?on_conflict=bank_code,year,epreuve_key,kind",
                        {"bank_code": it["bank"], "year": it["year"], "subject_code": it["subject"],
                         "epreuve_key": it["key"], "epreuve_label": it["label"], "kind": "written",
                         "used_by": used_by.get(it["bank"], [])},
                        prefer="resolution=merge-duplicates,return=representation")[0]
            if exam.get("local_pdf_path") and os.path.exists(os.path.join(ROOT, exam["local_pdf_path"])):
                stats["skipped"] += 1
                collected.append(exam["id"])
                continue
            digest = store_pdf(it["url"], rel)
            stats["downloaded"] += 1
            rest("PATCH", f"/rest/v1/exams?id=eq.{exam['id']}",
                 {"local_pdf_path": rel, "source_url": it["url"], "pdf_sha256": digest,
                  "duration_minutes": duration_minutes(os.path.join(ROOT, rel)),
                  "notes": "Sujet récupéré sur wikiprepa.fr (pas de page officielle pour cette année)."})
            collected.append(exam["id"])
            print(f"  + {tag}")
        except Exception as e:  # noqa: BLE001 - log and continue with the next paper
            stats["errors"] += 1
            print(f"  ! {tag}: {e}", file=sys.stderr)

    if not args.no_queue:
        stats["queued"] = queue_extractions(collected)
    print(json.dumps(stats))
    return 1 if stats["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
