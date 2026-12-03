"""Every street, hundred-block and intersection in SDPD's own records, with a point for each, for the
page's address search (site/js/search.js).

Each offense's address is a hundred-block ("4300 DAWES ST") or an intersection ("GARNET AVE & BAYARD
ST"), and the city's geocoder gives it a point. Six years of them make a gazetteer of about 28,000
blocks and 6,000 corners, which finds most addresses in the city without a geocoding service: the
block an address is on or, where nothing was ever reported, a point between the blocks either side of
it (the page works that out).

Only confident geocodes inside a neighborhood are used (how = 'address' in build.assign_beats),
paperwork records included: a mental-health hold at a house places its block as well as a burglary
does. Where one block's records sit at several points, the most common is kept.

The streets are the ones that have a block on record. An intersection is kept when both of its
streets are among them; one written short ("17TH & BROADWAY") is matched to the street of that name
with a block nearest the corner. That leaves out freeway ramps and the like, which have no blocks.

streets.json:
  x0, y0    the origin every point is counted from, in 1e-5 degrees (as in hood.places)
  names     each street as it is most often written ("Dawes St"), in alphabetical order
  blocks    for each street, its hundred-blocks in order, as flat triples: the first (hundreds,
            x, y) from the origin, each later one from the one before it, so most numbers are small
  corners   flat quads (street, cross street, x, y): the streets by position in names, in the
            order the records usually name them; x and y from the origin
"""
from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from pathlib import Path

import duckdb

from .build import _write, pretty_words

# Street-type words, as SDPD's files abbreviate them. Both spellings of a name are one street.
SUFFIXES = {
    "street": "st", "avenue": "ave", "av": "ave", "boulevard": "blvd", "bl": "blvd", "drive": "dr",
    "place": "pl", "road": "rd", "court": "ct", "lane": "ln", "terrace": "ter", "parkway": "pkwy",
    "circle": "cir", "highway": "hwy", "trail": "trl", "square": "sq", "plaza": "plz", "alley": "aly",
}
# The words a street's name can end in after its own name: what is left off when someone writes a
# street short ("Dawes", "17th"). site/js/search.js has the same list.
TYPES = set(SUFFIXES.values()) | {"way", "row", "pt", "cv", "gln", "glen", "loop", "mall", "walk", "path",
                                  "xing", "pky", "ctr", "crescent", "cove", "point"}
DIRECTIONS = {"north": "n", "south": "s", "east": "e", "west": "w"}
ORDINALS = {w: f"{i}{'st' if i == 1 else 'nd' if i == 2 else 'rd' if i == 3 else 'th'}" for i, w in enumerate(
    ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"], 1)}
_DIRS = set(DIRECTIONS.values())
_NOTE = re.compile(r"\([^)]*\)")            # "PALM (SB) AVE", "VALETA ST ( PLOT )": remarks, not names
_LEADING_ZEROS = re.compile(r"^0+(?=\d)")  # "05TH" -> "5th", as the dispatch log writes it
_BLOCK = re.compile(r"^(\d+) (.+)$")
_JUNK = re.compile(r"[^a-z0-9' -]+")
M_PER_X, M_PER_Y = 0.934, 1.109            # metres per 1e-5 degree of longitude / latitude at San Diego
CORNER_REACH = 300                          # metres from a corner to a block of the street it names
SAME_BLOCK = 40                             # metres between two spellings' points for one block (most sit within 20)
NEXT_BLOCK = 300                            # metres to the next block of a street (most are 100 to 250 apart)


def key(name: str) -> str:
    """What makes two spellings one street: 'West Point Loma Boulevard' and 'W POINT LOMA BLVD' are
    both 'w point loma blvd'. site/js/search.js applies the same rules to what a reader types."""
    words = [ORDINALS.get(w) or _LEADING_ZEROS.sub("", w) for w in _JUNK.sub(" ", _NOTE.sub(" ", name.lower())).split()]
    words = [SUFFIXES.get(w, w) for w in words]
    if len(words) > 1:                      # a direction before or after the name, never the name itself
        words[0] = DIRECTIONS.get(words[0], words[0])
        words[-1] = DIRECTIONS.get(words[-1], words[-1])
        if len(words) > 2 and words[0] == words[-1] and words[0] in _DIRS:
            words.pop()                     # "S 28TH ST S": the direction written at both ends
    return " ".join(words)


def base(k: str) -> str:
    """A key without its directions and street type: 'w point loma blvd' -> 'point loma',
    'hotel cir s' -> 'hotel'. A street named by a letter keeps it: 'e st' -> 'e'."""
    words = k.split()
    if len(words) > 1 and words[-1] in _DIRS:
        words = words[:-1]
    if len(words) > 1 and words[-1] in TYPES:
        words = words[:-1]
    if len(words) > 1 and words[0] in _DIRS:
        words = words[1:]
    return " ".join(words)


def display(name: str) -> str:
    """'PALM (SB) AVE' -> 'Palm Ave'."""
    return pretty_words(" ".join(_NOTE.sub(" ", name).split()).strip("/-.,;:'\" "))


def _metres(a: tuple[int, int], b: tuple[int, int]) -> float:
    return math.hypot((a[0] - b[0]) * M_PER_X, (a[1] - b[1]) * M_PER_Y)


def _typed(k: str) -> bool:
    """Whether a key ends in a street type, before any direction: 'dawes st', 'hotel cir s'; not
    'broadway' or 'university'."""
    words = k.split()
    if len(words) > 1 and words[-1] in _DIRS:
        words = words[:-1]
    return len(words) > 1 and words[-1] in TYPES


def _within(short: list[str], full: list[str]) -> bool:
    """Every word of `short` in `full`, in order: 'university' in 'university ave', '11th' in 's 11th st'."""
    rest = iter(full)
    return all(word in rest for word in short)


def gazetteer(rows) -> dict:
    """rows: (address, x, y) for each record. Returns the contents of streets.json."""
    block_rows = []
    corner_rows = []
    for address, x, y in rows:
        if "&" in address:
            corner_rows.append((address, x, y))
        elif m := _BLOCK.match(address):
            name = display(m.group(2))
            k = key(name)
            if k and not k.isdigit():
                block_rows.append((k, name, int(m.group(1)) // 100, (x, y)))

    # One street is sometimes written two ways: short ("1100 11TH", "4000 UNIVERSITY"), or with a
    # stray word ("UNIVERSITY AVE S"). A record goes with the more common way of writing a name like
    # it (the same words, give or take a direction or street type) when its block is that street's:
    # at the same point as that street's block of the same number or, for a name written short, next
    # to its blocks where it has none of that number. Otherwise it stays a street of its own, as
    # BROADWAY does beside W BROADWAY.
    first = defaultdict(Counter)
    records = Counter()
    for k, _, hundreds, point in block_rows:
        first[(k, hundreds)][point] += 1
        records[k] += 1
    first_best = {where: points.most_common(1)[0][0] for where, points in first.items()}
    keys_by_base: dict[str, list[str]] = defaultdict(list)
    for k in records:
        keys_by_base[base(k)].append(k)

    def common_key(k: str, hundreds: int, point: tuple[int, int]) -> str:
        found = []
        for c in keys_by_base[base(k)]:
            if records[c] <= records[k]:
                continue
            if same := first_best.get((c, hundreds)):
                if (d := _metres(same, point)) <= SAME_BLOCK:
                    found.append((-records[c], d, c))
            elif _within(k.split(), c.split()):
                found += [(-records[c], d, c) for n in (hundreds - 1, hundreds + 1)
                          if (p := first_best.get((c, n))) and (d := _metres(p, point)) <= NEXT_BLOCK]
        return min(found)[2] if found else k        # the most common of them, so a chain ends at one name

    spellings: dict[str, Counter] = defaultdict(Counter)        # key -> how its own records write it
    block_points: dict[tuple, Counter] = defaultdict(Counter)   # (key, hundreds) -> points
    for k, name, hundreds, point in block_rows:
        spellings[k][name] += 1
        block_points[(common_key(k, hundreds, point), hundreds)][point] += 1
    best = {where: points.most_common(1)[0][0] for where, points in block_points.items()}

    # What a name written without its street type leaves behind ("6000 UNIVERSITY", where the
    # geocoder put the one record 55 m from University Ave's 6000 block): each block joins the
    # nearest street of that name with a type and more blocks, when that street has the same block,
    # or the next one, within NEXT_BLOCK. A street of its own with no type, as Broadway is, has more
    # blocks than any such name, so it stays as it is.
    held: dict[str, dict[int, tuple]] = defaultdict(dict)
    for (k, hundreds), point in best.items():
        held[k][hundreds] = point
    for k, own in list(held.items()):
        if _typed(k):
            continue
        fuller = [c for c in held if c != k and _typed(c) and base(c) == base(k)
                  and len(held[c]) > len(own) and _within(k.split(), c.split())]
        for hundreds, point in own.items():
            near = [(d, c) for c in fuller for n in (hundreds, hundreds - 1, hundreds + 1)
                    if (p := held[c].get(n)) and (d := _metres(p, point)) <= NEXT_BLOCK]
            if near:
                c = min(near)[1]
                block_points[(c, hundreds)] += block_points.pop((k, hundreds))
    best = {where: points.most_common(1)[0][0] for where, points in block_points.items()}

    # the streets with a block on record, and their points, to match the names in intersections to
    points_of: dict[str, list] = defaultdict(list)
    for (k, _), point in best.items():
        points_of[k].append(point)
    by_base: dict[str, list[str]] = defaultdict(list)
    for k in points_of:
        by_base[base(k)].append(k)

    size = Counter()
    for (k, _), points in block_points.items():
        size[k] += sum(points.values())
    resolved: dict[tuple, str | None] = {}

    def street(part: str, at: tuple[int, int]) -> str | None:
        """The street a name in an intersection stands for: of the streets it could be (itself, or a
        fuller name for it, as '17th st' is for '17TH'), the most common with a block near the corner;
        failing that, itself, if it has blocks anywhere."""
        k = key(display(part))
        if (k, at) not in resolved:
            words = k.split()
            near = [(-size[c], c) for c in by_base.get(base(k), ())
                    if (c == k or _within(words, c.split())) and any(_metres(at, p) <= CORNER_REACH for p in points_of[c])]
            resolved[(k, at)] = min(near)[1] if near else k if k in points_of else None
        return resolved[(k, at)]

    corner_points: dict[tuple, Counter] = defaultdict(Counter)  # (key, key), sorted -> points
    corner_order: dict[tuple, Counter] = defaultdict(Counter)   # which street is usually named first
    for address, x, y in corner_rows:
        parts = address.split("&")
        if len(parts) != 2:
            continue
        keys = [street(p, (x, y)) for p in parts]
        if None in keys or keys[0] == keys[1]:
            continue
        pair = tuple(sorted(keys))
        corner_points[pair][(x, y)] += 1
        corner_order[pair][tuple(keys)] += 1

    names = sorted(points_of, key=lambda k: (spellings[k].most_common(1)[0][0].lower(), k))
    index = {k: i for i, k in enumerate(names)}
    corner_best = {pair: points.most_common(1)[0][0] for pair, points in corner_points.items()}
    every = [*best.values(), *corner_best.values()]
    x0 = min(x for x, _ in every) if every else 0
    y0 = min(y for _, y in every) if every else 0

    numbers: dict[str, list[int]] = defaultdict(list)
    for k, hundreds in best:
        numbers[k].append(hundreds)
    blocks: list[list[int]] = [[] for _ in names]
    for k, found in numbers.items():
        flat = blocks[index[k]]
        prev = (0, x0, y0)                      # the first block from the origin, each later one from the one before
        for hundreds in sorted(found):
            x, y = best[(k, hundreds)]
            flat += [hundreds - prev[0], x - prev[1], y - prev[2]]
            prev = (hundreds, x, y)

    corners: list[int] = []
    for pair in sorted(corner_points, key=lambda p: sorted((index[p[0]], index[p[1]]))):
        first, second = corner_order[pair].most_common(1)[0][0]
        x, y = corner_best[pair]
        corners += [index[first], index[second], x - x0, y - y0]

    return {
        "x0": x0, "y0": y0,
        "names": [spellings[k].most_common(1)[0][0] for k in names],
        "blocks": blocks,
        "corners": corners,
    }


def export(con: duckdb.DuckDBPyConnection, out_dir: Path) -> dict:
    """Write streets.json from the build's `located` table. Returns counts for the build's summary."""
    rows = con.execute("""
        SELECT address, CAST(round(lon * 1e5) AS INTEGER), CAST(round(lat * 1e5) AS INTEGER)
        FROM located WHERE how = 'address' AND address IS NOT NULL
        ORDER BY 1, 2, 3            -- so a tie between two points goes the same way on every build
    """).fetchall()
    index = gazetteer(rows)
    size = _write(out_dir / "streets.json", index)
    return {"streets": len(index["names"]), "blocks": sum(len(b) // 3 for b in index["blocks"]),
            "corners": len(index["corners"]) // 4, "bytes": size}
