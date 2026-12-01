"""The Get It Done layer on hand-made files: each row is there to exercise one rule."""
from __future__ import annotations

import csv
import json

import pytest

from pipeline import getitdone as g

COLUMNS = ["service_request_id", "service_request_parent_id", "date_requested", "case_age_days", "case_record_type",
           "service_name", "service_name_detail", "date_closed", "status", "lat", "lng", "street_address", "zipcode",
           "council_district", "comm_plan_code", "comm_plan_name", "case_origin", "public_description"]

# Two square neighborhoods side by side; the second has a hole (a park that is not in it).
NORTH_PARK = [[-117.14, 32.74], [-117.12, 32.74], [-117.12, 32.76], [-117.14, 32.76], [-117.14, 32.74]]
SOUTH_PARK = [[-117.12, 32.74], [-117.10, 32.74], [-117.10, 32.76], [-117.12, 32.76], [-117.12, 32.74]]
HOLE = [[-117.112, 32.748], [-117.108, 32.748], [-117.108, 32.752], [-117.112, 32.752], [-117.112, 32.748]]


def report(rid, when, service, text="", detail="", lng="-117.13", lat="32.75", parent="", address="3045 University Ave"):
    return {"service_request_id": rid, "service_request_parent_id": parent, "date_requested": when,
            "service_name": service, "service_name_detail": detail, "status": "Closed", "lat": lat, "lng": lng,
            "street_address": address, "case_origin": "Mobile", "public_description": text}


def write(path, rows, columns=COLUMNS):
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, columns, extrasaction="ignore", restval="")
        writer.writeheader()
        writer.writerows(rows)


@pytest.fixture(scope="module")
def by_beat(tmp_path_factory):
    data = tmp_path_factory.mktemp("data")
    out = tmp_path_factory.mktemp("site") / "data"
    out.mkdir(parents=True)
    (out / "beats.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"beat": 813}, "geometry": {"type": "Polygon", "coordinates": [NORTH_PARK]}},
        {"type": "Feature", "properties": {"beat": 627},
         "geometry": {"type": "MultiPolygon", "coordinates": [[SOUTH_PARK, HOLE]]}},
    ]}), encoding="utf-8")
    write(data / "get_it_done_requests_closed_2026_datasd.csv", [
        # the newest request anywhere sets the day the files run through
        report("newest", "2026-10-01 18:00:00", "Pothole", lng="-117.11", lat="32.745"),
        report("graffiti", "2026-09-30 08:34:41", "Graffiti - Public", "Tagging on the mailbox, call 619-555-1234"),
        report("dupe", "2026-09-30 09:00:00", "Graffiti - Public", parent="graffiti"),
        report("encampment", "2026-09-29 22:10:00", "Encampment", "They broke into my car again last night"),
        report("encampment-quiet", "2026-09-29 22:15:00", "Encampment", "Tents on the sidewalk"),
        report("streetlight", "2026-09-28 20:00:00", "Street Light Maintenance", "Light out, police were here"),
        report("dumped", "2026-09-27 07:00:00", "Illegal Dumping", "Mattress, email me at a.b@example.com"),
        report("first-day", "2026-09-02 08:00:00.000", "Graffiti - Code Enforcement", detail="Commercial Property"),
        report("too-old", "2026-09-01 23:00:00", "Graffiti - Public"),
        report("bad-date", "someday", "Graffiti - Public"),
        report("no-point", "2026-09-30 10:00:00", "Graffiti - Public", lng="", lat=""),
        report("brooklyn", "2026-09-30 10:00:00", "Graffiti - Public", lng="-73.995116", lat="40.684326"),
        report("in-the-park", "2026-09-30 11:00:00", "Graffiti - Public", lng="-117.11", lat="32.75"),
        report("south-park", "2026-09-30 12:00:00", "Abandoned Vehicle", "Looks like a stolen car, no plates",
               lng="-117.105", lat="32.745", address=""),
    ])
    # the same request, still in the open file under its old status; the closed copy wins
    write(data / "get_it_done_requests_open_datasd.csv", [
        report("encampment", "2026-09-29 22:10:00", "Encampment", "Old wording that says nothing"),
        report("open-one", "2026-09-30 13:00:00", "Graffiti - Private", "Fresh tag on the fence"),
    ])
    # the blocks North Park's offense records know: the graffiti is 20 m from the first, 300 m from the other
    (out / "hood").mkdir()
    (out / "hood" / "813.json").write_text(json.dumps({"places": [
        ["3000 block 30th St", -11713020, 3275010], ["3300 block 30th St", -11713000, 3275300], ["", None, None],
    ]}), encoding="utf-8")
    result = g.export(data, out, [813, 627, 122], days=30)
    for beat, written in result.items():
        assert json.loads((out / "getitdone" / f"{beat}.json").read_text(encoding="utf-8")) == written
    return result


def ids(written):
    return [r["id"] for r in written["reports"]]


def test_window_and_scale(by_beat):
    north = by_beat[813]
    assert (north["first"], north["through"], north["days"]) == ("2026-09-02", "2026-10-01", 30)
    # every placed request in the window counts toward the scale, kept or not; a duplicate, or a point in the park outside it, does not
    assert north["logged"] == 7
    assert by_beat[122] == {**by_beat[122], "logged": 0, "reports": []}


def test_only_possible_crimes_are_kept_newest_first(by_beat):
    assert ids(by_beat[813]) == ["open-one", "graffiti", "encampment", "first-day"]
    assert ids(by_beat[627]) == ["south-park"]


def test_wording_tags_and_place(by_beat):
    reports = {r["id"]: r for r in by_beat[813]["reports"]}
    assert reports["graffiti"] | {} == {**reports["graffiti"], "what": "Graffiti", "tag": "vandalism",
                                        "date": "2026-09-30", "time": "08:34", "place": "3000 block 30th St",
                                        "x": -11713020, "y": 3275010}
    assert reports["graffiti"]["text"] == "Tagging on the mailbox, call [phone]"
    assert (reports["encampment"]["what"], reports["encampment"]["tag"]) == ("Encampment", "vehicle")
    assert reports["encampment"]["text"] == "They broke into my car again last night"
    south = by_beat[627]["reports"][0]
    assert (south["what"], south["tag"], south["place"]) == ("Abandoned Vehicle", "vehicle", None)


def test_reports_far_from_any_known_block_keep_their_own_point():
    blocks = g.Blocks([["near", 0, 0], ["far", 0, 100]])
    assert blocks.nearest(0, 60)[0] == "far"
    assert blocks.nearest(0, 45)[0] == "near"
    assert blocks.nearest(0, 300) is None                    # 200 m from "far"
    assert g.Blocks([]).nearest(0, 0) is None


def test_describe():
    assert g.describe("Graffiti - Code Enforcement", "Commercial Property", "") == ("Graffiti", "vandalism")
    assert g.describe("Encampment", "", "Tents again") is None
    assert g.describe("Street Light Maintenance", "", "Dark corner, police were called") is None
    assert g.describe("Encampment", "Encampment on City Property or ROW", "Someone stole my bike from the porch") \
        == ("Encampment: Encampment on City Property or ROW", "theft")
    assert g.describe("Parking Violation", "Other", "My car was broken into here twice") == ("Parking Violation", "vehicle")


def test_clean():
    assert g.clean("Call  me at (619) 555-1234\nor x@y.org") == "Call me at [phone] or [e-mail]"
    long = g.clean("word " * 100)
    assert len(long) <= g.EXCERPT + 1 and long.endswith("…")


def test_block_of():
    assert g.block_of("3045 University Ave, San Diego, CA 92104") == "3000 block University Ave"
    assert g.block_of("30th St & University Ave") == "30th St & University Ave"
    assert g.block_of("") is None


def test_no_files_means_no_output(tmp_path):
    (tmp_path / "beats.geojson").write_text('{"type": "FeatureCollection", "features": []}', encoding="utf-8")
    assert g.export(tmp_path, tmp_path, [813]) is None


def test_a_file_with_unexpected_columns_is_skipped(tmp_path, capsys):
    (tmp_path / "beats.geojson").write_text('{"type": "FeatureCollection", "features": []}', encoding="utf-8")
    write(tmp_path / "get_it_done_requests_open_datasd.csv", [{"id": 1}], columns=["id"])
    assert g.export(tmp_path, tmp_path, [813]) is None
    assert "skipped, it has no" in capsys.readouterr().out


def test_summary(by_beat):
    line = g.summary(by_beat, 813, "North Park")
    assert "5 of 9 reports" in line and "3 Graffiti" in line and "2 other types, by their words" in line
