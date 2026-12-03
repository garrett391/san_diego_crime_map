// Tests for site/js/search.js, the address search. Run with:  node --test tests/js/search.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Q from '../../site/js/search.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Points are in 1e-5 degrees, as in streets.json: 100 units is about 93 m east-west, 111 m north-south.
const X = -11725000;
const Y = 3279000;

/** streets.json from { name: [[hundreds, dx, dy], ...] } and [[name, name, dx, dy], ...], as pipeline/streets.py packs it. */
function index(streets, corners = []) {
  const names = Object.keys(streets);
  const blocks = names.map((name) => {
    let prev = [0, 0, 0];
    return streets[name].flatMap((b) => {
      const step = [b[0] - prev[0], b[1] - prev[1], b[2] - prev[2]];
      prev = b;
      return step;
    });
  });
  return Q.loadIndex({
    x0: X, y0: Y, names, blocks,
    corners: corners.flatMap(([a, b, dx, dy]) => [names.indexOf(a), names.indexOf(b), dx, dy]),
  });
}

// Dawes St runs north from the 4300 block, 150 units a block, with nothing on record for the 4500
// block; Garnet Ave crosses it at the 4400 block. Felspar St crosses it at the 4600 block, but no
// record names that corner. Broadway and W Broadway are two streets.
const world = index({
  'Dawes St': [[43, 0, 0], [44, 0, 150], [46, 0, 450], [47, 0, 600]],
  'Garnet Ave': [[8, -100, 150], [9, 50, 150], [10, 200, 150]],
  'Felspar St': [[8, -120, 450], [9, 40, 455]],
  Broadway: [[1, 3000, 0], [2, 3150, 0]],
  'W Broadway': [[1, 2850, 0]],
  'University Ave': [[30, 9000, 0], [31, 9150, 0], [32, 9300, 0]],
  'University Pl': [[1, 9000, 900]],
  'E St': [[1, 5000, 0]],
}, [['Garnet Ave', 'Dawes St', 0, 150]]);
const at = (dx, dy) => ({ x: X + dx, y: Y + dy });
const labels = (found) => found.results.map((r) => r.label);

test('names are tidied by the same rules as pipeline/streets.py', () => {
  assert.equal(Q.key('West Point Loma Boulevard'), 'w point loma blvd');
  assert.equal(Q.key('W POINT LOMA BLVD'), 'w point loma blvd');
  assert.equal(Q.key('PALM (SB) AVE'), 'palm ave');
  assert.equal(Q.key('05TH AVE'), '5th ave');
  assert.equal(Q.key('S 28TH ST S'), 's 28th st');
  assert.equal(Q.key('Hotel Circle South'), 'hotel cir s');
  assert.equal(Q.key('E St.'), 'e st');
  assert.deepEqual(Q.parts('w point loma blvd'), { lead: 'w', base: 'point loma', type: 'blvd', trail: null });
  assert.equal(Q.parts('hotel cir s').base, 'hotel');
  assert.equal(Q.parts('e st').base, 'e');
  assert.equal(Q.key('Fifth Avenue'), '5th ave');
  assert.equal(Q.key('constructor'), 'constructor');          // not a property of a plain object
});

test('parse: an address, two streets, or a name, whatever else a pasted address carries', () => {
  assert.deepEqual(Q.parse('4321 Dawes St'), { number: 4321, street: 'dawes st' });
  assert.deepEqual(Q.parse('4321 Dawes St, San Diego, CA 92109'), { number: 4321, street: 'dawes st' });
  assert.deepEqual(Q.parse('4321 dawes st san diego ca 92109-1234'), { number: 4321, street: 'dawes st' });
  assert.deepEqual(Q.parse('4321 Dawes St Apt 5'), { number: 4321, street: 'dawes st' });
  assert.deepEqual(Q.parse('4321 Dawes St #5B'), { number: 4321, street: 'dawes st' });
  assert.deepEqual(Q.parse('4321 1/2 Dawes St'), { number: 4321, street: 'dawes st' });
  assert.deepEqual(Q.parse('4300 block of Dawes St'), { number: 4300, street: 'dawes st' });
  assert.deepEqual(Q.parse('Dawes St 4321'), { number: 4321, street: 'dawes st' });
  assert.deepEqual(Q.parse('3900 San Diego Ave'), { number: 3900, street: 'san diego ave' });
  assert.deepEqual(Q.parse('30th and University'), { street: '30th', cross: 'university' });
  assert.deepEqual(Q.parse('Garnet Ave & Dawes St'), { street: 'garnet ave', cross: 'dawes st' });
  assert.deepEqual(Q.parse('garnet / dawes'), { street: 'garnet', cross: 'dawes' });
  assert.deepEqual(Q.parse('Dawes &'), { street: 'dawes', cross: '' });
  assert.deepEqual(Q.parse('30th St'), { street: '30th st' });
  assert.deepEqual(Q.parse('Atlas'), { street: 'atlas' });          // "at" only as a word
  assert.deepEqual(Q.parse('4321'), { number: 4321, street: '' });
});

test('a block on record is found where the records put it', () => {
  const found = Q.find(world, '4321 Dawes St');
  assert.equal(found.hint, null);
  assert.deepEqual(found.results[0], { kind: 'block', label: '4300 block Dawes St', ...at(0, 0), how: 'exact', near: [43], score: 1 - 1 });
  assert.equal(Q.find(world, '4300 dawes').results[0].label, '4300 block Dawes St');      // the type left off
  assert.equal(Q.find(world, '4300 dawes ave').results[0].label, '4300 block Dawes St');  // the wrong type
});

test('a block with no record is placed between the blocks either side, or one block past the end', () => {
  const between = Q.find(world, '4512 Dawes St').results[0];
  assert.deepEqual([between.label, between.how, between.near, between.x, between.y], ['4500 block Dawes St', 'between', [44, 46], X, Y + 300]);
  const next = Q.find(world, '4800 Dawes St').results[0];
  assert.deepEqual([next.how, next.x, next.y], ['next', X, Y + 750]);
  const before = Q.find(world, '4200 Dawes St').results[0];
  assert.deepEqual([before.how, before.x, before.y], ['next', X, Y - 150]);
  // a street with one block on record: the block next to it is placed at it (and the other Broadway's is offered too)
  assert.deepEqual(Q.find(world, '200 W Broadway').results.map((r) => [r.label, r.how, r.x]),
    [['200 block W Broadway', 'next', X + 2850], ['200 block Broadway', 'exact', X + 3150]]);
  // too far from anything on record
  assert.deepEqual(Q.find(world, '6000 Dawes St'), { results: [], hint: { kind: 'no-block', street: 'Dawes St', hundreds: 60, first: 43, last: 47 } });
  assert.deepEqual(Q.find(world, '100 Nowhere Ln'), { results: [], hint: { kind: 'no-street', text: 'nowhere ln' } });
  assert.deepEqual(Q.find(world, '4321'), { results: [], hint: { kind: 'add-street' } });
});

test('two blocks far apart for their numbers are not one stretch of street', () => {
  const split = index({ 'Elm St': [[1, 0, 0], [5, 4000, 0]] });
  assert.equal(Q.blockOn(split.streets[0], 3), null);
  assert.equal(Q.blockOn(split.streets[0], 2).how, 'next');
});

test('the same block number on two streets of the same name: both, the very name first', () => {
  assert.deepEqual(labels(Q.find(world, '100 Broadway')), ['100 block Broadway', '100 block W Broadway']);
  assert.deepEqual(labels(Q.find(world, '100 W Broadway')), ['100 block W Broadway', '100 block Broadway']);
});

test('an intersection: on record in the order the records name it, as it is typed, or where two streets come closest', () => {
  const corner = Q.find(world, 'Dawes and Garnet').results[0];
  assert.deepEqual([corner.label, corner.x, corner.y, corner.how], ['Garnet Ave & Dawes St', X, Y + 150, 'exact']);
  assert.deepEqual(labels(Q.find(world, 'garnet & da')), ['Garnet Ave & Dawes St']);
  // Felspar St's 900 block is 38 m from Dawes St's 4600 block: the corner is halfway between them
  const closest = Q.find(world, 'Felspar St & Dawes St').results[0];
  assert.deepEqual([closest.label, closest.how, closest.x, closest.y], ['Felspar St & Dawes St', 'closest', X + 20, Y + 453]);
  assert.deepEqual(Q.find(world, 'Broadway & Dawes St'), { results: [], hint: { kind: 'no-corner', a: 'Broadway', b: 'dawes st' } });
});

test('a street named alone: its intersections, and a reminder to add a house number; a name typed part way: the streets it could be', () => {
  const dawes = Q.find(world, 'Dawes St');
  assert.deepEqual(labels(dawes), ['Garnet Ave & Dawes St']);
  assert.deepEqual(dawes.hint, { kind: 'add-number', street: 'Dawes St', first: 43, last: 47 });
  assert.deepEqual(labels(Q.find(world, 'dawes &')), ['Garnet Ave & Dawes St']);
  const univ = Q.find(world, 'univ');
  assert.deepEqual(univ.results.map((r) => [r.kind, r.label, r.complete]),
    [['street', 'University Ave', 'University Ave '], ['street', 'University Pl', 'University Pl ']]);
  // neighborhoods by name come first
  const hoods = [{ beat: 813, name: 'North Park' }, { beat: 115, name: 'University City' }, { beat: 1, name: 'Park West' }];
  assert.deepEqual(labels(Q.find(world, 'univ', { hoods })), ['University City', 'University Ave', 'University Pl']);
  assert.deepEqual(labels(Q.find(world, 'park', { hoods })), ['Park West', 'North Park']);
  // a street with another direction or type is not offered when a neighborhood is the plainer answer
  assert.deepEqual(labels(Q.find(world, 'west broadway', { hoods })), ['W Broadway']);
  assert.deepEqual(labels(Q.find(world, 'north broadway', { hoods })), ['Broadway', 'W Broadway']);
  assert.deepEqual(Q.find(world, ''), { results: [], hint: null });
  // the letter streets: 'e' is E St, not "east"
  assert.equal(Q.find(world, '100 E St').results[0].label, '100 block E St');
});

test('confirms: a label in a link must be what the search finds at that very point', () => {
  assert.ok(Q.confirms(world, '4300 block Dawes St', X, Y));
  assert.ok(Q.confirms(world, '4500 block Dawes St', X, Y + 300));
  assert.ok(Q.confirms(world, 'Garnet Ave & Dawes St', X, Y + 150));
  assert.ok(Q.confirms(world, '4300 block Dawes St', X + 20, Y));           // 19 m off: a block's point can shift a little
  assert.ok(!Q.confirms(world, '4300 block Dawes St', X, Y + 150));         // the next block is not this one
  assert.ok(!Q.confirms(world, 'Somewhere nice', X, Y));
});

test('beatAt: the outline a point falls in, holes and all', () => {
  const square = (beat, w, s, e, n, holes = []) => ({
    type: 'Feature', properties: { beat },
    geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]], ...holes] },
  });
  const beats = { type: 'FeatureCollection', features: [
    square(1, -117.2, 32.7, -117.1, 32.8, [[[-117.16, 32.74], [-117.14, 32.74], [-117.14, 32.76], [-117.16, 32.76], [-117.16, 32.74]]]),
    { type: 'Feature', properties: { beat: 2 }, geometry: { type: 'MultiPolygon', coordinates: [square(0, -117.1, 32.7, -117.0, 32.8).geometry.coordinates] } },
  ] };
  assert.equal(Q.beatAt(beats, -11718000, 3272000), 1);
  assert.equal(Q.beatAt(beats, -11715000, 3275000), null);       // in the hole
  assert.equal(Q.beatAt(beats, -11705000, 3275000), 2);
  assert.equal(Q.beatAt(beats, -11605000, 3275000), null);
});

const built = path.join(root, 'site/data/streets.json');
test('the real index finds real places', { skip: !existsSync(built) && 'run `python -m pipeline build` first' }, () => {
  const load = (p) => JSON.parse(readFileSync(path.join(root, 'site/data', p), 'utf8'));
  const real = Q.loadIndex(load('streets.json'));
  const beats = load('beats.geojson');
  const meta = load('meta.json');
  const named = (beat) => meta.hoods.find((h) => h.beat === beat).name;
  // a block on record is at the very point the neighborhood's own file gives it
  const block = Q.find(real, '4321 Dawes St, San Diego, CA 92109').results[0];
  assert.equal(block.label, '4300 block Dawes St');
  const pb = Q.beatAt(beats, block.x, block.y);
  assert.equal(named(pb), 'Pacific Beach');
  assert.ok(load(`hood/${pb}.json`).places.some((p) => p[0] === block.label && p[1] === block.x && p[2] === block.y));
  const corner = Q.find(real, '30th and University').results[0];
  assert.equal(corner.how, 'exact');
  assert.match(corner.label, /30th St & University Ave|University Ave & 30th St/);
  assert.equal(named(Q.beatAt(beats, corner.x, corner.y)), 'North Park');
  assert.ok(Q.confirms(real, block.label, block.x, block.y));
});
