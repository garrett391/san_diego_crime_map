"""When in the day each offense happened, from the map service behind SDPD's own crime map.

The yearly CSV files give only the date of an offense. The city's ArcGIS feature service holds the same
records, by the same id (nibrs_uniq), with the time as well. This reads just three fields of it, the id,
when the offense happened and when its report was approved, into data/offense_times.csv, and the build
joins the time onto each offense (build.load_times).

The service hands out at most 1,000 records a request, and has about 565,000. So a run first asks for
the ids of the records it wants, then fetches them 1,000 at a time, a few requests at once. A full copy
takes a minute or two. Most runs only ask for the reports approved since the last one, a few requests,
and every FULL_EVERY_DAYS days the whole copy is taken again, which also picks up corrections and
deletions. As with the other downloads, a run that fails leaves the last good copy in place.

Times in the service are UTC milliseconds and are stored that way; the build turns them into Pacific time.
"""
from __future__ import annotations

import csv
import json
import os
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import config

TIMES_FILE = "offense_times.csv"
COLUMNS = ["nibrs_uniq", "occurred_ms", "approved_ms"]
PAGE = 1000                 # the service's maxRecordCount
WORKERS = 4                 # requests at once; polite to a city server, and a full copy still takes ~2 minutes
FULL_EVERY_DAYS = 7
# Two clock times stand for "not known" in SDPD's records rather than for a time: 12:00 noon and 12:01 am.
# Across 2020-2026, reports at exactly noon outnumber those at 11:00 or 1:00 in every kind of crime that
# victims report, from 1.8 to 1 for assaults to 6.8 to 1 for fraud, but not in the arrests officers make
# on the spot (drugs, DUI: 1.1 to 1). And 12:01 am turns up 20 times as often as 1:01 am.
# Reports at exactly these times are counted as having no time of day; that is about 3 in 100.
UNKNOWN_TIMES = ("00:01", "12:00")
# An update asks again for everything approved in the days before the newest approval it already has,
# in case a report was approved late in the day and only appeared in the service the next morning.
OVERLAP_DAYS = 3


class ServiceError(IOError):
    """The service answered, but with an error or with more than it was asked for."""


def _get(params: dict) -> dict:
    url = config.TIMES_SERVICE_URL + "?" + urllib.parse.urlencode({**params, "f": "json"})
    req = urllib.request.Request(url, headers={"User-Agent": config.USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as r:
        body = json.loads(r.read().decode("utf-8"))
    if "error" in body:                     # ArcGIS reports errors with a 200 and a JSON body
        raise ServiceError(f"{body['error'].get('code')}: {body['error'].get('message')}")
    return body


def _retrying(params: dict, attempts: int = 3) -> dict:
    for attempt in range(1, attempts + 1):
        try:
            return _get(params)
        except (OSError, ValueError):       # URLError, timeouts and ServiceError are OSErrors; ValueError: bad JSON
            if attempt == attempts:
                raise
            time.sleep(2 * attempt)
    raise AssertionError("unreachable")


def query(where: str) -> dict[str, tuple[int, int]]:
    """{nibrs_uniq: (occurred_ms, approved_ms)} for every record matching `where`."""
    ids = sorted(_retrying({"where": where, "returnIdsOnly": "true"}).get("objectIds") or [])
    chunks = [ids[i:i + PAGE] for i in range(0, len(ids), PAGE)]

    def page(chunk: list[int]) -> list[dict]:
        # A range of object ids holds at most PAGE of the matching records, because these are them.
        body = _retrying({
            "where": f"OBJECTID >= {chunk[0]} AND OBJECTID <= {chunk[-1]} AND ({where})",
            "outFields": "NIBRS_UNIQ,OCCURED_ON,APPROVED_ON",
            "returnGeometry": "false",
        })
        if body.get("exceededTransferLimit"):
            # the service was reloaded between the two requests and its ids moved; try again later
            raise ServiceError("the service's records changed during the download")
        return body.get("features") or []

    out: dict[str, tuple[int, int]] = {}
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for features in pool.map(page, chunks):
            for f in features:
                a = f.get("attributes") or {}
                uid = (a.get("NIBRS_UNIQ") or "").strip()
                if uid and isinstance(a.get("OCCURED_ON"), (int, float)):
                    out[uid] = (int(a["OCCURED_ON"]), int(a.get("APPROVED_ON") or 0))
    return out


def read(path: Path) -> dict[str, tuple[int, int]]:
    out: dict[str, tuple[int, int]] = {}
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            out[row["nibrs_uniq"]] = (int(row["occurred_ms"]), int(row["approved_ms"]))
    return out


def write(path: Path, rows: dict[str, tuple[int, int]]) -> None:
    """Sorted by id, so a file that has not changed is the same file; swapped in only once written."""
    part = path.with_name(path.name + ".part")
    try:
        with open(part, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(COLUMNS)
            for uid in sorted(rows):
                w.writerow([uid, *rows[uid]])
        os.replace(part, path)
    finally:
        part.unlink(missing_ok=True)


def update(data_dir: Path, state: dict, force: bool = False, now: datetime | None = None) -> str:
    """Bring data/offense_times.csv up to date. Returns what was done, for the fetch log.

    `state` is this file's entry in fetch's .fetch_state.json: when the last full copy was taken
    (full_at) and when the file was last brought up to date (checked_at)."""
    now = now or datetime.now(timezone.utc)
    path = data_dir / TIMES_FILE
    last_full = datetime.fromisoformat(state["full_at"]) if state.get("full_at") else None
    full = force or not path.exists() or last_full is None or now - last_full >= timedelta(days=FULL_EVERY_DAYS)
    rows: dict[str, tuple[int, int]] = {}
    if not full:
        try:
            rows = read(path)
        except (OSError, ValueError, KeyError):     # a damaged copy: start again
            rows = {}
        full = not rows

    if full:
        rows = query("1=1")
        if not rows:
            raise ServiceError("the service returned no records")
        state["full_at"] = now.isoformat(timespec="seconds")
        done = f"downloaded {len(rows):,}"
    else:
        newest = max(approved for _, approved in rows.values())
        since = datetime.fromtimestamp(newest / 1000, timezone.utc) - timedelta(days=OVERLAP_DAYS)
        fresh = query(f"APPROVED_ON >= timestamp '{since:%Y-%m-%d %H:%M:%S}'")
        added = sum(uid not in rows for uid in fresh)
        rows.update(fresh)
        done = f"{added:,} new"
    write(path, rows)
    state["checked_at"] = now.isoformat(timespec="seconds")
    state["records"] = len(rows)
    return done
