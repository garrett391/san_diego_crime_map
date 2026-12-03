"""The address search's street index (pipeline/streets.py), from hand-made records."""
from __future__ import annotations

from pipeline import streets

# Points are in 1e-5 degrees, as in the build: 100 units is about 93 m east-west, 111 m north-south.
A = (-11714000, 3274000)


def at(dx: int, dy: int = 0) -> tuple[int, int]:
    return (A[0] + dx, A[1] + dy)


def rows(*spec) -> list[tuple]:
    """(address, point, times) -> one row per record."""
    return [(address, *point) for address, point, times in spec for _ in range(times)]


def decode(index: dict) -> dict:
    """{name: {hundreds: (x, y)}}, and the corners as {(name, name): (x, y)}."""
    out = {}
    for name, flat in zip(index["names"], index["blocks"]):
        h, x, y = 0, index["x0"], index["y0"]
        out[name] = {}
        for i in range(0, len(flat), 3):
            h, x, y = h + flat[i], x + flat[i + 1], y + flat[i + 2]
            out[name][h] = (x, y)
    c = index["corners"]
    corners = {(index["names"][c[i]], index["names"][c[i + 1]]): (index["x0"] + c[i + 2], index["y0"] + c[i + 3])
               for i in range(0, len(c), 4)}
    return out, corners


def test_a_block_is_its_most_common_point_and_a_street_its_most_common_spelling():
    index = streets.gazetteer(rows(
        ("4300 DAWES ST", at(0), 3),
        ("4300 DAWES ST", at(5, 5), 1),        # the geocoder put one record a few metres off
        ("4400 DAWES STREET", at(0, 150), 1),
    ))
    blocks, _ = decode(index)
    assert blocks == {"Dawes St": {43: at(0), 44: at(0, 150)}}


def test_points_count_from_an_origin_and_each_block_from_the_one_before():
    index = streets.gazetteer(rows(("4300 DAWES ST", at(0), 1), ("4500 DAWES ST", at(-40, 300), 1)))
    assert (index["x0"], index["y0"]) == (A[0] - 40, A[1])
    assert index["blocks"] == [[43, 40, 0, 2, -40, 300]]


def test_names_are_tidied():
    assert streets.key("West Point Loma Boulevard") == streets.key("W POINT LOMA BLVD") == "w point loma blvd"
    assert streets.key("PALM (SB) AVE") == "palm ave"
    assert streets.key("05TH AVE") == "5th ave"
    assert streets.key("S 28TH ST S") == "s 28th st"
    assert streets.key("HOTEL CIRCLE SOUTH") == "hotel cir s"
    assert streets.key("E ST") == "e st"                     # the street named E, not "east"
    assert streets.key("FIFTH AVENUE") == "5th ave"
    assert streets.base("w point loma blvd") == "point loma"
    assert streets.base("hotel cir s") == "hotel"
    assert streets.base("e st") == "e"
    assert streets.display("PALM (SB) AVE") == "Palm Ave"
    assert streets.display("/AVENIDA DE LAS VISTAS") == "Avenida De Las Vistas"


def test_a_street_written_short_joins_the_street_its_blocks_are_on():
    index = streets.gazetteer(rows(
        ("1100 11TH AVE", at(0), 5),
        ("1200 11TH AVE", at(0, 150), 5),
        ("1100 11TH ST", at(3000), 5),          # another street, three kilometres away
        ("1100 11TH", at(0), 1),                # 11th Ave's block, written short
        ("1300 11TH", at(0, 300), 1),           # next to 11th Ave's blocks, where it has none
        ("1100 11TH", at(3000), 1),             # 11th St's block, written short
        ("1100 11TH AVE S", at(2, 2), 1),       # a stray word
    ))
    blocks, _ = decode(index)
    assert blocks == {"11th Ave": {11: at(0), 12: at(0, 150), 13: at(0, 300)}, "11th St": {11: at(3000)}}


def test_what_a_name_written_without_its_type_leaves_behind_joins_the_nearest_street_of_that_name():
    index = streets.gazetteer(rows(
        ("5900 UNIVERSITY AVE", at(0), 5),
        ("6000 UNIVERSITY AVE", at(150), 5),
        ("6000 UNIVERSITY", at(150, 50), 1),        # 55 m off: further than two spellings of one block go
        ("300 MARKET ST", at(0, 3000), 10),
        ("400 MARKET ST", at(150, 3000), 10),
        ("300 MARKET", at(0, 3000), 3),             # Market St's, written short
        ("300 W MARKET ST", at(-250, 3000), 1),
        ("400 W MARKET ST", at(-400, 3000), 2),
        ("400 MARKET", at(-400, 40 + 3000), 1),     # W Market St's: the nearest 400 block, not the most common street's
    ))
    blocks, _ = decode(index)
    assert blocks == {
        "Market St": {3: at(0, 3000), 4: at(150, 3000)},
        "University Ave": {59: at(0), 60: at(150)},
        "W Market St": {3: at(-250, 3000), 4: at(-400, 3000)},
    }


def test_a_street_of_its_own_stays_one():
    # Broadway's 100 block is the next block east of W Broadway's: the same number, another place
    index = streets.gazetteer(rows(
        ("100 W BROADWAY", at(0), 5),
        ("100 BROADWAY", at(150), 10),
        ("200 BROADWAY", at(300), 10),
    ))
    blocks, _ = decode(index)
    assert blocks == {"Broadway": {1: at(150), 2: at(300)}, "W Broadway": {1: at(0)}}


def test_intersections_are_kept_between_streets_that_have_blocks():
    index = streets.gazetteer(rows(
        ("4300 DAWES ST", at(0), 1),
        ("800 GARNET AVE", at(30, 120), 1),
        ("1700 17TH ST", at(2000), 1),
        ("900 BROADWAY", at(2100), 1),
        ("GARNET AVE & DAWES ST", at(0, 120), 2),
        ("DAWES ST & GARNET AVE", at(0, 120), 1),           # the same corner, named the other way round
        ("INTERSTATE 5 SB & DAWES ST", at(0, -500), 3),      # a ramp: no blocks, so no corner
        ("17TH & BROADWAY", at(2050), 1),                   # written short: 17th St has a block nearby
        ("DAWES ST & DAWES ST", at(0), 1),
    ))
    _, corners = decode(index)
    assert corners == {("Garnet Ave", "Dawes St"): at(0, 120), ("17th St", "Broadway"): at(2050)}


def test_nothing_in_nothing_out():
    assert streets.gazetteer([]) == {"x0": 0, "y0": 0, "names": [], "blocks": [], "corners": []}
