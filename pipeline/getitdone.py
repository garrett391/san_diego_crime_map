"""Get It Done: what residents reported to the city about each neighborhood over the last few weeks.

Get It Done is the city's app and website for reporting problems (311). Every request is published
with the spot it was reported at and, for most, the reporter's own words. The city rewrites the files
daily: one of every request still open, and one per year of those that have been closed. `fetch`
downloads them and `build` turns each neighborhood's recent reports into getitdone/<beat>.json.

Nearly all of it is potholes, streetlights, parking and trash, so a report is kept only when it is
about a possible crime:
  - its type is one of TYPES below (graffiti), or
  - the reporter's words read like one (chatter.score, the same filter as news and Reddit posts):
    an encampment report that says cars are being broken into, an abandoned car that was stolen.

Like police calls, these are residents' reports, not confirmed crimes, so they are shown with the
news and Reddit posts and never added to the counts.
"""
from __future__ import annotations

import csv
import json
import re
from datetime import date, datetime, timedelta
from pathlib import Path

from . import config
from .build import EPOCH, pretty_address
from .chatter import EXCERPT, MIN_SCORE, score

FILES = ("get_it_done_requests_open_datasd.csv", "get_it_done_requests_closed_*_datasd.csv")
COLUMNS = {"service_request_id", "date_requested", "service_name", "lat", "lng"}

# Report types kept whatever they say: (start of the type's name, lower case) -> (wording, tag).
# The tags are the ones chatter.py gives news and Reddit posts. Encampments, illegal dumping, abandoned
# cars and streetlights are left out unless the words in the report are about a crime.
TYPES: dict[str, tuple[str, str]] = {
    "graffiti": ("Graffiti", "vandalism"),
}

# Tags that make a report of any other type worth keeping. "police", "traffic" and "court" are left
# out: "police were called" or "cars speed here" do not describe a crime.
CRIME_TAGS = {"violence", "vehicle", "burglary", "theft", "harassment", "vandalism"}

# The reporter's words are shown, less anything that reaches a person: phone numbers and e-mail addresses.
_PHONE = re.compile(r"(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b")
_EMAIL = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")
_HOUSE = re.compile(r"^\s*(\d+)\s+(.+)$")

# A report is drawn on the nearest block the neighborhood's offense records know, when one is this close:
# the map then has one mark per block, as it does for offenses and police calls, and never a front door.
SNAP_METRES = 80
DEGREE_METRES = 111_000         # north-south; east-west is this times cos(latitude)
EAST_WEST = 0.84                # cos(32.8°)

# San Diego's extent; a point outside it is a mistyped coordinate (one in the sample data is in Brooklyn).
LNG = (-117.32, -116.90)
LAT = (32.52, 33.12)


def describe(service: str, detail: str, text: str) -> tuple[str, str] | None:
    """Wording and tag for a report, or None when it is not about a possible crime."""
    name = " ".join(service.split())
    for start, kept in TYPES.items():
        if name.lower().startswith(start):
            return kept
    total, tags = score("", text)
    tags = [t for t in tags if t in CRIME_TAGS]
    if total >= MIN_SCORE and tags:
        wording = name if not detail or detail.lower() in ("other", name.lower()) else f"{name}: {detail}"
        return wording, tags[0]
    return None


def clean(text: str) -> str:
    """The reporter's words, on one line, without phone numbers or e-mail addresses, and short."""
    text = " ".join(_EMAIL.sub("[e-mail]", _PHONE.sub("[phone]", text or "")).split())
    return (text[:EXCERPT].rsplit(" ", 1)[0] + "…") if len(text) > EXCERPT else text


def block_of(address: str) -> str | None:
    """'3045 University Ave, San Diego, CA 92104' -> '3000 block University Ave'."""
    street = (address or "").split(",")[0].strip()
    if not street:
        return None
    if m := _HOUSE.match(street):
        return pretty_address(f"{int(m.group(1)) // 100 * 100} {m.group(2)}")
    return pretty_address(street)


# ---- which neighborhood a point is in ---------------------------------------------------------------

def _inside(x: float, y: float, ring: list) -> bool:
    """Ray casting: does a horizontal ray from (x, y) cross the ring's edges an odd number of times?"""
    hit = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


class Beats:
    """The neighborhoods' outlines (the dashboard's own beats.geojson), to look points up in."""

    def __init__(self, geojson: dict):
        self.shapes = []                    # (beat, bbox, [polygon, ...]); a polygon is [outer, *holes]
        for feature in geojson["features"]:
            geometry = feature["geometry"]
            polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
            xs = [p[0] for poly in polygons for p in poly[0]]
            ys = [p[1] for poly in polygons for p in poly[0]]
            self.shapes.append((feature["properties"]["beat"], (min(xs), min(ys), max(xs), max(ys)), polygons))

    def of(self, x: float, y: float) -> int | None:
        for beat, (x0, y0, x1, y1), polygons in self.shapes:
            if x0 <= x <= x1 and y0 <= y <= y1:
                for outer, *holes in polygons:
                    if _inside(x, y, outer) and not any(_inside(x, y, hole) for hole in holes):
                        return beat
        return None


class Blocks:
    """The blocks a neighborhood's offense records know (hood/<beat>.json "places"), to snap reports to."""

    def __init__(self, places: list[list]):
        self.places = [(label, x, y) for label, x, y in places if x is not None]

    def nearest(self, x: int, y: int) -> tuple[str, int, int] | None:
        """The closest block within SNAP_METRES of a point (both in the files' units, degrees x 100,000)."""
        best, best_d = None, (SNAP_METRES * 1e5 / DEGREE_METRES) ** 2
        for place in self.places:
            d = ((place[1] - x) * EAST_WEST) ** 2 + (place[2] - y) ** 2
            if d <= best_d:
                best, best_d = place, d
        return best


# ---- reading the files ------------------------------------------------------------------------------

def _read(path: Path):
    """Each complete row of one file, with the file's header; nothing when it lacks a column this needs."""
    with open(path, newline="", encoding="utf-8-sig") as f:
        reader = csv.reader(f)
        head = [h.strip().lower() for h in next(reader, [])]
        if missing := COLUMNS - set(head):
            print(f"  getitdone: {path.name} skipped, it has no {', '.join(sorted(missing))} column")
            return
        for row in reader:
            if len(row) == len(head):
                yield head, row


def load_reports(data_dir: Path, days: int) -> tuple[dict[str, dict], date | None]:
    """Every request made in the last `days` days, by id, and the day the files run through. A request
    can be in both the open file and a closed one while the city moves it; the closed one wins.

    The files are read twice: once for the newest day, once for the rows in the window, so that only
    a few weeks of a year's requests are ever held at once."""
    paths = [p for pattern in FILES for p in sorted(data_dir.glob(pattern))]   # the open file first
    tomorrow = (date.today() + timedelta(days=1)).isoformat()      # a mistyped year must not set the window
    newest = ""
    for path in paths:
        for head, row in _read(path):
            day = row[head.index("date_requested")][:10]
            if newest < day <= tomorrow:
                newest = day
    if not newest:
        return {}, None
    first = (date.fromisoformat(newest) - timedelta(days=days - 1)).isoformat()
    rows: dict[str, dict] = {}
    for path in paths:
        for head, row in _read(path):
            if first <= row[head.index("date_requested")][:10] <= newest:
                record = dict(zip(head, row))
                rows[record["service_request_id"].strip()] = record
    return rows, date.fromisoformat(newest)


def export(data_dir: Path, out_dir: Path, beats: list[int], days: int = config.GETITDONE_DAYS) -> dict[int, dict] | None:
    """Write getitdone/<beat>.json for each of `beats`: its reports about a possible crime from the
    last `days` days, newest first. Returns what was written, by beat, or None (writing nothing) when
    no Get It Done file has been fetched or the dashboard has no outlines yet."""
    outlines = out_dir / "beats.geojson"
    if not outlines.exists():
        return None
    rows, through = load_reports(data_dir, days)
    if through is None:
        return None
    first = through - timedelta(days=days - 1)
    where = Beats(json.loads(outlines.read_text(encoding="utf-8")))

    logged = dict.fromkeys(beats, 0)            # every report in the window, for scale
    kept: dict[int, list] = {beat: [] for beat in beats}
    types: dict[str, int] = {}                  # every report in the window, by type, for the log
    for request, row in rows.items():
        # A request merged into another one (the same graffiti reported twice) is left to that one.
        parent = (row.get("service_request_parent_id") or "").strip().removesuffix(".0")
        if parent and parent != request:
            continue
        try:
            when = datetime.fromisoformat(row["date_requested"].strip()[:19])
            x, y = float(row["lng"]), float(row["lat"])
        except ValueError:
            continue
        if not (LNG[0] <= x <= LNG[1] and LAT[0] <= y <= LAT[1]):
            continue
        beat = where.of(x, y)
        if beat not in kept:
            continue
        logged[beat] += 1
        types[row["service_name"].strip()] = types.get(row["service_name"].strip(), 0) + 1
        text = row.get("public_description", "")
        known = describe(row["service_name"], (row.get("service_name_detail") or "").strip(), text)
        if known:
            kept[beat].append({
                "id": request,
                "date": when.date().isoformat(),
                "day": (when.date() - EPOCH).days,
                "time": when.strftime("%H:%M"),
                "what": known[0],
                "tag": known[1],
                "text": clean(text),
                "place": block_of(row.get("street_address", "")),
                "x": round(x * 1e5),
                "y": round(y * 1e5),
            })

    common = sorted(types.items(), key=lambda kv: -kv[1])[:12]
    print("  getitdone: most reported types: " + ", ".join(f"{name} {n:,}" for name, n in common))

    written = {}
    for beat, reports in kept.items():
        hood_file = out_dir / "hood" / f"{beat}.json"
        if reports and hood_file.exists():
            blocks = Blocks(json.loads(hood_file.read_text(encoding="utf-8"))["places"])
            for r in reports:
                if found := blocks.nearest(r["x"], r["y"]):
                    r["place"], r["x"], r["y"] = found[0] or r["place"], found[1], found[2]
        reports.sort(key=lambda r: (r["date"], r["time"], r["id"]), reverse=True)
        written[beat] = {
            "beat": beat,
            "days": days,
            "first": first.isoformat(),
            "through": through.isoformat(),
            "logged": logged[beat],
            "reports": reports,
        }
        path = out_dir / "getitdone" / f"{beat}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(written[beat], separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return written


def summary(written: dict[int, dict], home_beat: int, home_name: str) -> str:
    """One line for the build's log: how many reports were kept, and of what."""
    reports = [r for w in written.values() for r in w["reports"]]
    by_type = {wording for wording, _ in TYPES.values()}
    kinds: dict[str, int] = {}
    for r in reports:
        kind = r["what"] if r["what"] in by_type else "other types, by their words"
        kinds[kind] = kinds.get(kind, 0) + 1
    window = written[home_beat]
    return (f"  getitdone: {len(reports):,} of {sum(w['logged'] for w in written.values()):,} reports in the "
            f"{window['days']} days to {window['through']} were about a possible crime "
            f"({', '.join(f'{n:,} {k}' for k, n in sorted(kinds.items(), key=lambda kv: -kv[1]))}); "
            f"{len(window['reports']):,} in {home_name}")
