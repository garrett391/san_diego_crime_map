"""The time-of-day download (pipeline/times.py), against a stand-in for the city's map service."""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

import pytest

from pipeline import times

DAY_MS = 86_400_000
T0 = datetime(2026, 10, 1, 15, 0, tzinfo=timezone.utc)
ms = lambda d: int(d.timestamp() * 1000)  # noqa: E731


class Service:
    """Answers the three kinds of query times.py makes, the way ArcGIS does, and records them."""

    def __init__(self, records: list[dict]):
        self.records = records          # {"OBJECTID", "NIBRS_UNIQ", "OCCURED_ON", "APPROVED_ON"}
        self.wheres: list[str] = []
        self.fail = False

    def matches(self, rec: dict, where: str) -> bool:
        if m := re.search(r"OBJECTID >= (\d+) AND OBJECTID <= (\d+)", where):
            if not int(m.group(1)) <= rec["OBJECTID"] <= int(m.group(2)):
                return False
        if m := re.search(r"APPROVED_ON >= timestamp '([^']+)'", where):
            since = datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
            return rec["APPROVED_ON"] >= ms(since)
        return True

    def __call__(self, params: dict) -> dict:
        if self.fail:
            raise times.ServiceError("400: Unable to complete operation.")
        where = params["where"]
        self.wheres.append(where)
        found = [r for r in self.records if self.matches(r, where)]
        if params.get("returnIdsOnly"):
            return {"objectIds": [r["OBJECTID"] for r in found]}
        return {"features": [{"attributes": {k: v for k, v in r.items() if k != "OBJECTID"}} for r in found[:times.PAGE]],
                "exceededTransferLimit": len(found) > times.PAGE or None}


def record(oid: int, uid: str, occurred: datetime, approved: datetime) -> dict:
    return {"OBJECTID": oid, "NIBRS_UNIQ": uid, "OCCURED_ON": ms(occurred), "APPROVED_ON": ms(approved)}


@pytest.fixture
def service(monkeypatch):
    s = Service([
        record(1, "b_1", T0 - timedelta(days=40), T0 - timedelta(days=30)),
        record(2, "a_1", T0 - timedelta(days=3), T0 - timedelta(days=2)),
        record(3, "c_1", T0 - timedelta(days=1, hours=5), T0 - timedelta(days=1)),
    ])
    monkeypatch.setattr(times, "_get", s)
    monkeypatch.setattr(times.time, "sleep", lambda seconds: None)
    return s


def test_the_first_run_takes_everything_in_pages(tmp_path, service, monkeypatch):
    monkeypatch.setattr(times, "PAGE", 2)            # three records: two pages
    state: dict = {}
    assert times.update(tmp_path, state, now=T0) == "downloaded 3"
    lines = (tmp_path / times.TIMES_FILE).read_text(encoding="utf-8").splitlines()
    assert lines[0] == "nibrs_uniq,occurred_ms,approved_ms"
    assert [line.split(",")[0] for line in lines[1:]] == ["a_1", "b_1", "c_1"]     # sorted by id
    assert state["full_at"] == state["checked_at"] == T0.isoformat(timespec="seconds")
    assert state["records"] == 3
    assert [w for w in service.wheres if "OBJECTID" in w] == ["OBJECTID >= 1 AND OBJECTID <= 2 AND (1=1)",
                                                              "OBJECTID >= 3 AND OBJECTID <= 3 AND (1=1)"]


def test_later_runs_ask_only_for_what_was_approved_lately(tmp_path, service):
    state: dict = {}
    times.update(tmp_path, state, now=T0)
    # a day later: one new report, and a correction to one approved the day before
    service.records.append(record(4, "d_1", T0, T0 + timedelta(hours=20)))
    service.records[2] = record(3, "c_1", T0 - timedelta(days=1, hours=2), T0 + timedelta(hours=1))
    service.wheres.clear()
    assert times.update(tmp_path, state, now=T0 + timedelta(days=1)) == "1 new"
    # from three days before the newest approval it had (c_1, the day before T0)
    assert service.wheres[0] == f"APPROVED_ON >= timestamp '{T0 - timedelta(days=4):%Y-%m-%d %H:%M:%S}'"
    rows = times.read(tmp_path / times.TIMES_FILE)
    assert set(rows) == {"a_1", "b_1", "c_1", "d_1"}
    assert rows["c_1"][0] == ms(T0 - timedelta(days=1, hours=2))
    assert state["full_at"] == T0.isoformat(timespec="seconds")      # still the first run's


def test_a_full_copy_every_week_drops_what_the_city_deleted(tmp_path, service):
    state: dict = {}
    times.update(tmp_path, state, now=T0)
    del service.records[0]
    assert times.update(tmp_path, state, now=T0 + timedelta(days=times.FULL_EVERY_DAYS)) == "downloaded 2"
    assert set(times.read(tmp_path / times.TIMES_FILE)) == {"a_1", "c_1"}
    # and --force takes one whenever asked
    assert times.update(tmp_path, state, force=True, now=T0 + timedelta(days=8)).startswith("downloaded")


def test_a_failed_run_keeps_the_last_good_copy(tmp_path, service):
    state: dict = {}
    times.update(tmp_path, state, now=T0)
    before = (tmp_path / times.TIMES_FILE).read_bytes()
    service.fail = True
    with pytest.raises(times.ServiceError):
        times.update(tmp_path, state, force=True, now=T0 + timedelta(days=1))
    assert (tmp_path / times.TIMES_FILE).read_bytes() == before
    assert state["checked_at"] == T0.isoformat(timespec="seconds")
    assert not list(tmp_path.glob("*.part"))


def test_ids_that_move_during_the_download_are_an_error(tmp_path, service, monkeypatch):
    # the service is reloaded between the request for ids and a page: a range now holds too many
    original = service.__call__

    def reloaded(params):
        body = original(params)
        if "features" in body:
            body["exceededTransferLimit"] = True
        return body

    monkeypatch.setattr(times, "_get", reloaded)
    with pytest.raises(times.ServiceError, match="changed"):
        times.update(tmp_path, {}, now=T0)
    assert not (tmp_path / times.TIMES_FILE).exists()


def test_an_empty_answer_is_not_a_copy(tmp_path, service):
    service.records.clear()
    with pytest.raises(times.ServiceError):
        times.update(tmp_path, {}, now=T0)


def test_a_damaged_copy_is_replaced_by_a_full_one(tmp_path, service):
    state: dict = {}
    times.update(tmp_path, state, now=T0)
    (tmp_path / times.TIMES_FILE).write_text("not,the,columns\n1,2,3\n", encoding="utf-8")
    assert times.update(tmp_path, state, now=T0 + timedelta(days=1)) == "downloaded 3"
    assert state["full_at"] == (T0 + timedelta(days=1)).isoformat(timespec="seconds")
