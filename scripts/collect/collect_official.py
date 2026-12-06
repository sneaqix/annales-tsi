#!/usr/bin/env python3
"""Collect official TSI written papers and jury reports (CCINP, Centrale-Supélec).

Reads the two official pages, stores the PDFs under FILES_ROOT (default /srv/annales):
    <bank>/<year>/<epreuve_key>/sujet.pdf | rapport.pdf | document-reponse.pdf
    centrale/<year>/rapport-jury.pdf            (one report per year for all papers)
and fills public.exams (plus public.documents for answer sheets).

Polite and idempotent: one request every few seconds, nothing is downloaded twice
(a file already stored for the same source URL is skipped), so a run that stops can
simply be started again.

Usage:
    python3 scripts/collect/collect_official.py --dry-run
    python3 scripts/collect/collect_official.py --years 2018-2026 --subjects maths,physique-chimie
"""
import argparse
import hashlib
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from html.parser import HTMLParser

ENV_FILE = os.path.expanduser("~/.config/annales-tsi/.env")
USER_AGENT = "Mozilla/5.0 (compatible; annales-tsi personal archive; one request every few seconds)"
CCINP_PAGE = "https://www.concours-commun-inp.fr/fr/epreuves/annales/annales-tsi.html"
CENTRALE_PAGE = "https://www.concours-centrale-supelec.fr/sujets-rapports"
DELAY = (4.0, 7.0)  # seconds between two requests to the same site


def load_env():
    env = {}
    with open(ENV_FILE, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


ENV = load_env()
ROOT = os.environ.get("FILES_ROOT", "/srv/annales")
API = f"https://{ENV['SUPABASE_PROJECT_REF']}.supabase.co"
_last_request = {}


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

def polite_get(url, binary=False):
    """GET with a per-host delay and 3 tries."""
    host = urllib.parse.urlsplit(url).netloc
    wait = _last_request.get(host, 0) + random.uniform(*DELAY) - time.time()
    if wait > 0:
        time.sleep(wait)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=120) as r:
                data = r.read()
            _last_request[host] = time.time()
            return data if binary else data.decode("utf-8", errors="replace")
        except Exception as e:  # noqa: BLE001 - network errors of all kinds are retried
            _last_request[host] = time.time()
            if attempt == 2:
                raise
            print(f"  retry {attempt + 1} after error: {e}")
            time.sleep(15 * (attempt + 1))


def rest(method, path, body=None, prefer="return=representation"):
    key = ENV["SUPABASE_SECRET_KEY"]
    req = urllib.request.Request(
        API + path, method=method, data=None if body is None else json.dumps(body).encode(),
        headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json", "Prefer": prefer})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {path}: HTTP {e.code} {e.read().decode()[:300]}") from None


# ---------------------------------------------------------------------------
# Parsing the official pages
# ---------------------------------------------------------------------------

class CcinpParser(HTMLParser):
    """Rows of (session, section, paper label, [(link text, href)])."""

    def __init__(self):
        super().__init__()
        self.rows, self.session, self.section = [], None, None
        self.tag, self.buf, self.links, self.href, self.atext = None, "", [], None, ""

    def handle_starttag(self, t, attrs):
        a = dict(attrs)
        if t in ("h3", "h4", "p", "li"):
            self.tag, self.buf, self.links = t, "", []
        if t == "a" and self.tag and a.get("href"):
            self.href, self.atext = a["href"], ""

    def handle_data(self, d):
        if self.href is not None:
            self.atext += d
        elif self.tag:
            self.buf += d

    def handle_endtag(self, t):
        if t == "a" and self.href is not None:
            self.links.append((" ".join(self.atext.split()), self.href))
            self.href = None
        if t == self.tag:
            text = " ".join(self.buf.replace("\xa0", " ").split())
            if t == "h3":
                self.session = text
            elif t == "h4":
                self.section = text
            elif self.links:
                self.rows.append((self.session, self.section, text, self.links))
            self.tag = None


class CentraleParser(HTMLParser):
    """Rows of (track tab, section, paper label, link text, href)."""

    def __init__(self):
        super().__init__()
        self.tabs, self.rows = {}, []
        self.tab_btn = None
        self.text = ""
        self.in_acc = self.in_h2 = False
        self.pane = self.pane_depth = None
        self.depth = 0
        self.section = self.paper = None
        self.href = None

    def handle_starttag(self, t, attrs):
        a = dict(attrs)
        cls = a.get("class") or ""
        if t == "div":
            self.depth += 1
            if "tab-pane" in cls:
                self.pane, self.pane_depth = a.get("id"), self.depth
        if t == "button" and a.get("role") == "tab":
            self.tab_btn, self.text = a.get("data-bs-target", "").lstrip("#"), ""
        if t == "button" and "accordion-button" in cls:
            self.in_acc, self.text = True, ""
        if t == "h2" and "accordion-header" not in cls:
            self.in_h2, self.text = True, ""
        if t == "a" and a.get("href", "").lower().endswith(".pdf"):
            self.href, self.text = a["href"], ""

    def handle_data(self, d):
        if self.href or self.tab_btn or self.in_acc or self.in_h2:
            self.text += d

    def handle_endtag(self, t):
        if t == "div":
            if self.pane_depth == self.depth:
                self.pane = self.pane_depth = None
            self.depth -= 1
        clean = " ".join(self.text.split())
        if t == "button" and self.tab_btn:
            self.tabs[self.tab_btn], self.tab_btn = clean, None
        elif t == "button" and self.in_acc:
            self.paper, self.in_acc = clean, False
        elif t == "h2" and self.in_h2:
            self.section, self.in_h2 = clean, False
        elif t == "a" and self.href:
            self.rows.append((self.tabs.get(self.pane, self.pane), self.section, self.paper, clean, self.href))
            self.href = None


def classify(label):
    """Paper label -> (subject_code, epreuve_key) or None for papers we do not collect yet."""
    low = label.lower()
    num = re.search(r"\b([12])\s*$", label)
    suffix = f"-{num.group(1)}" if num else ""
    if low.startswith("math"):
        return "maths", "maths" + suffix
    if low.startswith("physique"):
        return "physique-chimie", ("physique-chimie" if "chimie" in low else "physique") + suffix
    return None


def ccinp_items():
    html = polite_get(CCINP_PAGE)
    p = CcinpParser()
    p.feed(html)
    items = []
    for session, section, label, links in p.rows:
        m = re.search(r"(\d{4})", session or "")
        if not m or not section or "crit" not in section.lower():
            continue  # orals come later (step 8)
        label = label.rstrip(" :").strip()
        cls = classify(label)
        if not cls:
            continue
        for text, href in links:
            url = urllib.parse.urljoin(CCINP_PAGE, href)
            kind = ("subject" if text.lower().startswith("sujet") else
                    "report" if text.lower().startswith("rapport") else
                    "answer_sheet" if "réponse" in text.lower() else None)
            if kind:
                items.append(dict(bank="ccinp", year=int(m.group(1)), subject=cls[0], key=cls[1],
                                  label=label, kind=kind, url=url))
    return items


def centrale_items():
    html = polite_get(CENTRALE_PAGE)
    p = CentraleParser()
    p.feed(html)
    items, reports = [], {}
    for track, section, paper, text, href in p.rows:
        if track != "TSI" or not re.fullmatch(r"\d{4}", text or ""):
            continue
        url = urllib.parse.urljoin(CENTRALE_PAGE, href)
        if section == "Rapports":
            reports[int(text)] = url
            continue
        cls = classify(paper or "")
        if section == "Sujets" and cls:
            items.append(dict(bank="centrale", year=int(text), subject=cls[0], key=cls[1],
                              label=paper, kind="subject", url=url))
    # One jury report per year, attached to every paper of that year.
    for it in list(items):
        if it["year"] in reports:
            items.append({**it, "kind": "report", "url": reports[it["year"]]})
    return items


# ---------------------------------------------------------------------------
# Storage
# ---------------------------------------------------------------------------

def rel_path(it):
    if it["bank"] == "centrale" and it["kind"] == "report":
        return f"centrale/{it['year']}/rapport-jury.pdf"
    name = {"subject": "sujet.pdf", "report": "rapport.pdf", "answer_sheet": "document-reponse.pdf"}[it["kind"]]
    return f"{it['bank']}/{it['year']}/{it['key']}/{name}"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def store_pdf(url, rel):
    """Downloads url to ROOT/rel atomically. Returns the sha256."""
    data = polite_get(url, binary=True)
    if not data.startswith(b"%PDF"):
        raise RuntimeError(f"not a PDF ({len(data)} bytes)")
    full = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(full), suffix=".part")
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    os.chmod(tmp, 0o640)
    os.replace(tmp, full)
    return hashlib.sha256(data).hexdigest()


def parse_duration(text):
    """Duration in minutes from a paper's first page, or None.

    Handles "Durée : 4 heures", "4 heures 30", "3 h 30" and, on older CCINP papers,
    a time slot such as "Mardi 30 avril : 8 h - 12 h".
    """
    t = " ".join(text.split())
    m = re.search(r"dur[ée]e\s*:?\s*(\d)\s*(?:heures?|h)\s*(\d{2})?", t, re.I)
    if not m:
        slot = re.search(r"\b(\d{1,2})\s*h\s*(\d{2})?\s*[-–à]\s*(\d{1,2})\s*h\s*(\d{2})?\b", t)
        if slot:
            start = int(slot.group(1)) * 60 + int(slot.group(2) or 0)
            end = int(slot.group(3)) * 60 + int(slot.group(4) or 0)
            if 60 <= end - start <= 360:
                return end - start
        m = re.search(r"\b(\d)\s*(?:par\s*)?heures?\b\s*(\d{2})?", t, re.I)
    if not m:
        return None
    minutes = int(m.group(1)) * 60 + int(m.group(2) or 0)
    return minutes if 60 <= minutes <= 360 else None


def duration_minutes(path):
    """Reads the duration on the first page of a paper (optional metadata)."""
    try:
        text = subprocess.run(["pdftotext", "-l", "1", path, "-"], capture_output=True, text=True, timeout=60).stdout
    except Exception:  # noqa: BLE001 - optional metadata
        return None
    return parse_duration(text)


def refresh_durations():
    """Recomputes durations from the stored files (no network request)."""
    for e in rest("GET", "/rest/v1/exams?select=id,bank_code,year,epreuve_key,local_pdf_path,duration_minutes&local_pdf_path=not.is.null"):
        d = duration_minutes(os.path.join(ROOT, e["local_pdf_path"]))
        if d != e["duration_minutes"]:
            rest("PATCH", f"/rest/v1/exams?id=eq.{e['id']}", {"duration_minutes": d})
        print(f"  {e['bank_code']:8} {e['year']} {e['epreuve_key']:18} {d if d else '?'}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--years", default="2018-2026")
    ap.add_argument("--subjects", default="maths,physique-chimie")
    ap.add_argument("--banks", default="ccinp,centrale")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--refresh-durations", action="store_true", help="recompute durations from stored files and exit")
    args = ap.parse_args()
    if args.refresh_durations:
        refresh_durations()
        return 0
    y0, y1 = (int(x) for x in args.years.split("-")) if "-" in args.years else (int(args.years),) * 2
    subjects, banks = set(args.subjects.split(",")), set(args.banks.split(","))

    items = []
    if "ccinp" in banks:
        items += ccinp_items()
    if "centrale" in banks:
        items += centrale_items()
    items = [i for i in items if y0 <= i["year"] <= y1 and i["subject"] in subjects]
    order = {"subject": 0, "report": 1, "answer_sheet": 2}
    items.sort(key=lambda i: (i["bank"], -i["year"], i["key"], order[i["kind"]]))
    print(f"{len(items)} files listed on the official pages for {y0}-{y1}")

    if args.dry_run:
        for i in items:
            print(f"  {i['bank']:8} {i['year']} {i['key']:18} {i['kind']:12} {rel_path(i)}")
        return 0

    used_by = {b["code"]: b["default_used_by"] for b in rest("GET", "/rest/v1/banks?select=code,default_used_by")}
    stats = {"downloaded": 0, "skipped": 0, "errors": 0}
    fetched_this_run = {}  # url -> sha (Centrale reports are shared by several papers)

    for it in items:
        rel = rel_path(it)
        tag = f"{it['bank']} {it['year']} {it['key']} {it['kind']}"
        try:
            exam = rest("POST", "/rest/v1/exams?on_conflict=bank_code,year,epreuve_key,kind",
                        {"bank_code": it["bank"], "year": it["year"], "subject_code": it["subject"],
                         "epreuve_key": it["key"], "epreuve_label": it["label"], "kind": "written",
                         "used_by": used_by.get(it["bank"], [])},
                        prefer="resolution=merge-duplicates,return=representation")[0]
            full = os.path.join(ROOT, rel)

            if it["kind"] == "answer_sheet":
                docs = rest("GET", f"/rest/v1/documents?exam_id=eq.{exam['id']}&local_path=eq.{urllib.parse.quote(rel)}&select=id,source_url")
                if docs and docs[0]["source_url"] == it["url"] and os.path.exists(full):
                    stats["skipped"] += 1
                    continue
                digest = store_pdf(it["url"], rel)
                stats["downloaded"] += 1
                row = {"exam_id": exam["id"], "kind": "subject", "title": "Document réponse", "local_path": rel,
                       "source": "official", "source_url": it["url"], "visibility": "shared",
                       "sha256": digest, "size_bytes": os.path.getsize(full)}
                if docs:
                    rest("PATCH", f"/rest/v1/documents?id=eq.{docs[0]['id']}", row)
                else:
                    rest("POST", "/rest/v1/documents", row)
                print(f"  + {tag}")
                continue

            path_col, url_col, sha_col = (("local_pdf_path", "source_url", "pdf_sha256") if it["kind"] == "subject"
                                          else ("local_report_path", "report_source_url", "report_sha256"))
            if exam.get(path_col) == rel and exam.get(url_col) == it["url"] and os.path.exists(full):
                stats["skipped"] += 1
                continue
            if it["url"] in fetched_this_run and os.path.exists(full):
                digest = fetched_this_run[it["url"]]
            else:
                digest = store_pdf(it["url"], rel)
                fetched_this_run[it["url"]] = digest
                stats["downloaded"] += 1
            patch = {path_col: rel, url_col: it["url"], sha_col: digest}
            if it["kind"] == "subject":
                patch["duration_minutes"] = duration_minutes(full)
            rest("PATCH", f"/rest/v1/exams?id=eq.{exam['id']}", patch)
            print(f"  + {tag}")
        except Exception as e:  # noqa: BLE001 - log and continue with the next file
            stats["errors"] += 1
            print(f"  ! {tag}: {e}", file=sys.stderr)

    # Same PDF published under two different papers would point to a parsing problem.
    exams = rest("GET", "/rest/v1/exams?select=bank_code,year,epreuve_key,pdf_sha256&pdf_sha256=not.is.null")
    seen = {}
    for e in exams:
        k = e["pdf_sha256"]
        if k in seen:
            print(f"  ? same subject PDF for {seen[k]} and {e['bank_code']} {e['year']} {e['epreuve_key']}")
        seen[k] = f"{e['bank_code']} {e['year']} {e['epreuve_key']}"

    print(json.dumps(stats))
    return 1 if stats["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
