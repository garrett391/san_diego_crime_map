// The address search: an address, or two streets that meet, as a reader types them, matched against
// every block and intersection in SDPD's own records (data/streets.json, from pipeline/streets.py).
// There is no geocoding service: a block that has a record is found where the records put it, and one
// that has none is placed between the blocks either side of it. Pure functions with no DOM access,
// so the tests (tests/js) import this file as it is.

import { distance } from './stats.js';

// The same rules as pipeline/streets.py key(): two spellings of a street are one street.
const SUFFIXES = new Map(Object.entries({
  street: 'st', avenue: 'ave', av: 'ave', boulevard: 'blvd', bl: 'blvd', drive: 'dr', place: 'pl', road: 'rd',
  court: 'ct', lane: 'ln', terrace: 'ter', parkway: 'pkwy', circle: 'cir', highway: 'hwy', trail: 'trl',
  square: 'sq', plaza: 'plz', alley: 'aly',
}));
const TYPES = new Set([...SUFFIXES.values(), 'way', 'row', 'pt', 'cv', 'gln', 'glen', 'loop', 'mall', 'walk', 'path',
  'xing', 'pky', 'ctr', 'crescent', 'cove', 'point']);
const DIRECTIONS = new Map([['north', 'n'], ['south', 's'], ['east', 'e'], ['west', 'w']]);
const ORDINALS = new Map(['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth'].map((word, i) => [word, `${i + 1}${['st', 'nd', 'rd'][i] || 'th'}`]));
const DIRS = new Set(DIRECTIONS.values());

// A block with no record is placed between the nearest blocks on record either side of it, when they
// are at most MAX_GAP hundreds apart and no further apart than PER_HUNDRED metres for each hundred
// (most blocks are 100 to 250 m long; further apart than that, they are two stretches of the street,
// on either side of a canyon or a freeway).
const MAX_GAP = 10;
const PER_HUNDRED = 400;
// Two streets with no intersection on record meet where their blocks come within this many metres.
const CORNER_GAP = 160;

/** 'West Point Loma Boulevard' -> 'w point loma blvd'. */
export function key(name) {
  const words = name.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9' -]+/g, ' ')
    .split(/\s+/).filter(Boolean)
    .map((w) => ORDINALS.get(w) || w.replace(/^0+(?=\d)/, ''))
    .map((w) => SUFFIXES.get(w) || w);
  const last = words.length - 1;
  if (last > 0) {
    words[0] = DIRECTIONS.get(words[0]) || words[0];
    words[last] = DIRECTIONS.get(words[last]) || words[last];
    if (last > 1 && words[0] === words[last] && DIRS.has(words[0])) words.pop();
  }
  return words.join(' ');
}

/** A key taken apart: 'w point loma blvd' -> { lead: 'w', base: 'point loma', type: 'blvd', trail: null }. */
export function parts(k) {
  const words = k.split(' ').filter(Boolean);
  const out = { lead: null, base: '', type: null, trail: null };
  if (words.length > 1 && DIRS.has(words[words.length - 1])) out.trail = words.pop();
  if (words.length > 1 && TYPES.has(words[words.length - 1])) out.type = words.pop();
  if (words.length > 1 && DIRS.has(words[0])) out.lead = words.shift();
  out.base = words.join(' ');
  return out;
}

const pairKey = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);

/** streets.json, unpacked: { streets: [{ i, name, key, base, ..., blocks: [{ h, x, y }], corners }], pairs }. */
export function loadIndex(raw) {
  const streets = raw.names.map((name, i) => {
    const k = key(name);
    const blocks = [];
    const flat = raw.blocks[i] || [];
    let h = 0;
    let x = raw.x0;
    let y = raw.y0;
    for (let j = 0; j + 2 < flat.length; j += 3) {
      h += flat[j];
      x += flat[j + 1];
      y += flat[j + 2];
      blocks.push({ h, x, y });
    }
    const box = blocks.length
      ? [Math.min(...blocks.map((b) => b.x)), Math.min(...blocks.map((b) => b.y)),
        Math.max(...blocks.map((b) => b.x)), Math.max(...blocks.map((b) => b.y))]
      : null;
    return { i, name, key: k, ...parts(k), blocks, box, corners: [] };
  });
  const pairs = new Map();
  const c = raw.corners;
  for (let j = 0; j + 3 < c.length; j += 4) {
    const corner = { a: c[j], b: c[j + 1], x: raw.x0 + c[j + 2], y: raw.y0 + c[j + 3] };
    streets[corner.a].corners.push(corner);
    streets[corner.b].corners.push(corner);
    pairs.set(pairKey(corner.a, corner.b), corner);
  }
  return { streets, pairs };
}

/**
 * What a reader typed, taken apart: { number, street } for an address, { street, cross } for two
 * streets that meet ('' while the second is still to come), or { street } for a name alone. A
 * pasted address's city, state, zip code and unit number are left off.
 */
export function parse(text) {
  let t = ` ${text.toLowerCase().split(',')[0]} `;                     // "4321 Dawes St, San Diego, CA 92109"
  t = t.replace(/\s1\/2\s/g, ' ')                                       // "4321 1/2 Dawes St"
    .replace(/\s(?:#|apt\.?|apartment|unit|ste\.?|suite|spc|space)\s*[\w-]*\s*$/, ' ')
    .replace(/\s#\s*[\w-]+/g, ' ')
    .replace(/\s\d{5}(?:-\d{4})?\s*$/, ' ')
    .replace(/(\S)\s+(?:ca|calif|california)\.?\s*$/, '$1 ')
    .replace(/(\S)\s+(?:san diego|sd)\s*$/, '$1 ')
    .replace(/\s+/g, ' ').trim();
  const sides = t.split(/\s*(?:&|@|\/|\+|\band\b|\bat\b)\s*/);
  if (sides.length === 2 && sides[0]) return { street: sides[0], cross: sides[1] };
  let m = /^(\d+)[a-z]?\s+(?:block\s+(?:of\s+)?)?(.+)$/.exec(t);      // "4321 dawes st", "4300 block of dawes"
  if (m && /[a-z]/.test(m[2])) return { number: Number(m[1]), street: m[2] };
  m = /^(.*[a-z].*?)\s+(\d+)$/.exec(t);                                 // "dawes st 4321"
  if (m) return { number: Number(m[2]), street: m[1] };
  if (/^\d+$/.test(t)) return { number: Number(t), street: '' };
  return { street: t };
}

/**
 * How well a street answers a name, lower is better, or null: 0 the very name; 1 the same name, typed
 * without its direction or street type ('dawes', 'san ysidro blvd', or a bare name that is a street's
 * whole name, as 'broadway' is); 2 the same name with another
 * type or direction ('dawes ave'); 3 the start of its name, as it is being typed; 4 the start of a
 * later word of it ('ysidro').
 */
function rank(street, q, qp) {
  // a name typed bare ('university', 'broadway') could as well be one written with a type or direction
  if (street.key === q) return qp.type || qp.lead || qp.trail ? 0 : 1;
  if (street.base === qp.base) {
    const agree = (!qp.type || qp.type === street.type) && (!qp.lead || qp.lead === street.lead)
      && (!qp.trail || qp.trail === street.trail);
    return agree ? 1 : 2;
  }
  if (street.key.startsWith(q) || (street.lead && street.key.slice(street.lead.length + 1).startsWith(q))) return 3;
  if (street.key.includes(` ${q}`)) return 4;
  return null;
}

/** The streets a name could be, best first: [{ street, rank }]. Among equals, the longer street first. */
export function matchStreets(index, text) {
  const q = key(text);
  if (!q) return [];
  const qp = parts(q);
  const out = [];
  for (const street of index.streets) {
    const r = rank(street, q, qp);
    if (r !== null) out.push({ street, rank: r });
  }
  return out.sort((a, b) => a.rank - b.rank || b.street.blocks.length - a.street.blocks.length
    || a.street.name.localeCompare(b.street.name));
}

/**
 * Where a hundred-block of a street is: { x, y, how } with how 'exact' (on record), 'between' (placed
 * between the blocks on record either side, `near` holding their numbers in hundreds) or 'next' (one
 * past the last block on record, placed a block on from it); null when the records do not say.
 */
export function blockOn(street, hundreds) {
  const { blocks } = street;
  let lo = null;
  let hi = null;
  for (const b of blocks) {
    if (b.h === hundreds) return { x: b.x, y: b.y, how: 'exact', near: [b.h] };
    if (b.h < hundreds) lo = b;
    else if (!hi) hi = b;
  }
  if (lo && hi && hi.h - lo.h <= MAX_GAP && distance(lo.x, lo.y, hi.x, hi.y) <= (hi.h - lo.h) * PER_HUNDRED) {
    const f = (hundreds - lo.h) / (hi.h - lo.h);
    return { x: Math.round(lo.x + f * (hi.x - lo.x)), y: Math.round(lo.y + f * (hi.y - lo.y)), how: 'between', near: [lo.h, hi.h] };
  }
  // one block past the end of a stretch on record: on along the street from its last two blocks, or
  // at its last block if that is all there is
  const end = lo && hundreds - lo.h === 1 ? lo : hi && hi.h - hundreds === 1 ? hi : null;
  if (!end) return null;
  const at = blocks.indexOf(end);
  const before = blocks[end === lo ? at - 1 : at + 1];
  if (before && Math.abs(end.h - before.h) === 1 && distance(end.x, end.y, before.x, before.y) <= PER_HUNDRED) {
    return { x: end.x + (end.x - before.x), y: end.y + (end.y - before.y), how: 'next', near: [end.h] };
  }
  return { x: end.x, y: end.y, how: 'next', near: [end.h] };
}

/**
 * Where two streets meet: the intersection on record ({ x, y, known: true, first }, `first` being
 * the street the records name first), or halfway between their nearest blocks when those come within
 * CORNER_GAP metres ({ known: false }). null when they do not meet.
 */
export function cornerOf(index, a, b) {
  const known = index.pairs.get(pairKey(a.i, b.i));
  if (known) return { x: known.x, y: known.y, known: true, first: known.a };
  if (!a.box || !b.box) return null;
  const slack = CORNER_GAP * 1.2;      // in 1e-5 degrees a metre is a little under one unit; a box test only
  if (a.box[0] - slack > b.box[2] || b.box[0] - slack > a.box[2] || a.box[1] - slack > b.box[3] || b.box[1] - slack > a.box[3]) return null;
  let best = null;
  for (const p of a.blocks) {
    for (const q of b.blocks) {
      const d = distance(p.x, p.y, q.x, q.y);
      if (!best || d < best.d) best = { d, p, q };
    }
  }
  if (!best || best.d > CORNER_GAP) return null;
  return { x: Math.round((best.p.x + best.q.x) / 2), y: Math.round((best.p.y + best.q.y) / 2), known: false, first: a.i };
}

/** A street's intersections on record, in order along it (by the block nearest each). */
export function cornersAlong(index, street) {
  const at = (c) => {
    let best = null;
    for (const b of street.blocks) {
      const d = distance(b.x, b.y, c.x, c.y);
      if (!best || d < best.d) best = { d, h: b.h };
    }
    return best ? best.h + best.d / 1e6 : 0;
  };
  return street.corners.map((c) => ({ c, at: at(c) })).sort((p, q) => p.at - q.at).map((p) => p.c);
}

const blockLabel = (hundreds, street) => `${hundreds * 100} block ${street.name}`;

function cornerResult(index, c, score, a, b) {
  const [first, second] = c.first === a.i ? [a, b] : [b, a];
  return {
    kind: 'corner', label: `${first.name} & ${second.name}`, x: c.x, y: c.y, how: c.known ? 'exact' : 'closest',
    score, size: Math.min(a.blocks.length, b.blocks.length), pair: pairKey(a.i, b.i),
  };
}

/**
 * Everything a search could mean, best first: { results, hint }. A result is
 *   { kind: 'block', label, x, y, how, near }   a hundred-block (see blockOn)
 *   { kind: 'corner', label, x, y, how }        an intersection, how 'exact' or 'closest' (see cornerOf)
 *   { kind: 'street', label, complete }         a street's name, to finish typing with
 *   { kind: 'hood', label, beat }               a neighborhood, from `hoods` ([{ beat, name }])
 * and a hint says why nothing was found, or what else to type:
 *   { kind: 'no-street' | 'no-block' | 'no-corner' | 'add-street' | 'add-number', ... }.
 */
export function find(index, text, { hoods = [], limit = 8 } = {}) {
  const q = parse(text);
  if (!q.street && q.number === undefined) return { results: [], hint: null };

  if (q.cross !== undefined) {
    const firsts = matchStreets(index, q.street).filter((m) => m.rank <= 3).slice(0, 5);
    if (!firsts.length) return { results: [], hint: { kind: 'no-street', text: q.street } };
    const cross = key(q.cross);
    if (!cross) return alongOne(index, firsts[0].street, limit);
    const cp = parts(cross);
    const seen = new Map();
    const add = (r) => {
      const old = seen.get(r.pair);
      if (!old || r.score < old.score) seen.set(r.pair, r);
    };
    for (const { street: a, rank: ra } of firsts) {
      for (const c of a.corners) {
        const b = index.streets[c.a === a.i ? c.b : c.a];
        const rb = rank(b, cross, cp);
        if (rb !== null) add(cornerResult(index, { ...c, known: true, first: c.a }, ra + rb, a, b));
      }
    }
    // two streets the records never name together: where they come closest, for whole names only
    for (const { street: a, rank: ra } of firsts.filter((m) => m.rank <= 1).slice(0, 3)) {
      for (const { street: b, rank: rb } of matchStreets(index, q.cross).filter((m) => m.rank <= 1).slice(0, 4)) {
        if (a === b || seen.has(pairKey(a.i, b.i))) continue;
        const c = cornerOf(index, a, b);
        if (c) add(cornerResult(index, c, ra + rb + 0.5, a, b));
      }
    }
    const results = [...seen.values()]
      .sort((r, s) => r.score - s.score || s.size - r.size || r.label.localeCompare(s.label)).slice(0, limit);
    return { results, hint: results.length ? null : { kind: 'no-corner', a: firsts[0].street.name, b: q.cross } };
  }

  if (q.number !== undefined) {
    if (!q.street) return { results: [], hint: { kind: 'add-street' } };
    const hundreds = Math.floor(q.number / 100);
    const streets = matchStreets(index, q.street).filter((m) => m.rank <= 3).slice(0, 12);
    if (!streets.length) return { results: [], hint: { kind: 'no-street', text: q.street } };
    const results = [];
    for (const { street, rank: r } of streets) {
      const at = blockOn(street, hundreds);
      if (at) {
        results.push({ kind: 'block', label: blockLabel(hundreds, street), ...at, score: r + (at.how === 'exact' ? 0 : 0.5) });
      }
    }
    results.sort((r, s) => r.score - s.score);
    if (results.length) return { results: results.slice(0, limit), hint: null };
    const { street } = streets[0];
    return {
      results: [],
      hint: { kind: 'no-block', street: street.name, hundreds, first: street.blocks[0]?.h, last: street.blocks.at(-1)?.h },
    };
  }

  // a name alone: neighborhoods, then a street's intersections when it is plainly one street, else
  // the streets it could be
  const lower = q.street.toLowerCase();
  const places = q.street.length < 3 ? [] : hoods
    .filter((h) => h.name.toLowerCase().includes(lower))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(lower)) - Number(!b.name.toLowerCase().startsWith(lower))
      || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map((h) => ({ kind: 'hood', label: h.name, beat: h.beat }));
  const streets = matchStreets(index, q.street);
  const only = streets[0] && (streets[0].rank === 0 || (streets[0].rank === 1 && !(streets[1] && streets[1].rank === 1)));
  if (only && !places.length) return alongOne(index, streets[0].street, limit);
  // a name with another type or direction ('north park' for Park Blvd) only when there is nothing closer
  const close = streets.filter((m) => m.rank !== 2);
  const names = (close.length || places.length ? close : streets).slice(0, Math.max(0, limit - places.length))
    .map(({ street }) => ({ kind: 'street', label: street.name, complete: `${street.name} `, street: street.i }));
  const results = [...places, ...names];
  return { results, hint: results.length ? null : { kind: 'no-street', text: q.street } };
}

/** One street, named alone: some of its intersections, spread along it, and a reminder of the house numbers. */
function alongOne(index, street, limit) {
  const along = cornersAlong(index, street);
  const n = Math.min(limit - 1, along.length);
  const picks = n <= 0 ? [] : Array.from({ length: n }, (_, k) => along[Math.round((k * (along.length - 1)) / Math.max(1, n - 1))]);
  const corners = [...new Set(picks)].map((c) => {
    const other = index.streets[c.a === street.i ? c.b : c.a];
    return cornerResult(index, { ...c, known: true, first: c.a }, 0, street, other);
  });
  // with no corner on record, the street itself, so the reader sees what the name was taken for
  const results = corners.length ? corners : [{ kind: 'street', label: street.name, complete: `${street.name} `, street: street.i }];
  return {
    results,
    hint: street.blocks.length
      ? { kind: 'add-number', street: street.name, first: street.blocks[0].h, last: street.blocks.at(-1).h }
      : null,
  };
}

/**
 * Whether the search finds a label at a point, give or take `metres`: the test for a name in a link.
 * The slack lets a link outlive a rebuild that moves a block's point by a few metres.
 */
export function confirms(index, label, x, y, metres = 30) {
  return find(index, label, { limit: 50 }).results
    .some((r) => (r.kind === 'block' || r.kind === 'corner') && distance(r.x, r.y, x, y) <= metres);
}

/** The beat whose outline holds a point (x, y in 1e-5 degrees), from beats.geojson; null if none does. */
export function beatAt(beats, x, y) {
  const lon = x / 1e5;
  const lat = y / 1e5;
  const inRing = (ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  for (const f of beats.features) {
    const g = f.geometry;
    const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    if (polygons.some((rings) => inRing(rings[0]) && !rings.slice(1).some(inRing))) return f.properties.beat;
  }
  return null;
}
