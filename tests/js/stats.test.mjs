// Tests for site/js/stats.js. Run with:  node --test tests/js/
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as S from '../../site/js/stats.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// A small world: 2 categories x 3 severities, data through 2022-03-15.
function meta(overrides = {}) {
  return {
    epoch: '2020-01-01',
    data_through: '2022-03-15',
    settle_days: 30,
    year_days: 365,
    windows: [90, 365],
    categories: [{ id: 'violent', label: 'Violent' }, { id: 'theft', label: 'Theft' }],
    severities: [{ id: 'high', label: 'High' }, { id: 'medium', label: 'Medium' }, { id: 'low', label: 'Low' }],
    offenses: [
      { code: '13A', label: 'Aggravated assault', cat: 0, sev: 0 },
      { code: '23H', label: 'Other theft', cat: 1, sev: 2 },
      { code: '240', label: 'Vehicle theft', cat: 1, sev: 1 },
    ],
    ...overrides,
  };
}

const day = (iso) => S.dayNumber(iso, '2020-01-01');

/** records: [isoDate, lagDays, offenseIndex, placeIndex] in any order */
function hood(records, places = []) {
  const rows = records.map(([iso, lag = 0, off = 1, place = -1]) => ({ d: day(iso), lag, off, place }))
    .sort((a, b) => a.d - b.d);
  return {
    places,
    day: rows.map((r) => r.d), lag: rows.map((r) => r.lag), off: rows.map((r) => r.off), place: rows.map((r) => r.place),
  };
}

test('context: day numbers, months and their reporting status', () => {
  const ctx = S.context(meta());
  assert.equal(ctx.today, day('2022-03-15'));
  assert.equal(ctx.settled, day('2022-02-13'));
  assert.equal(ctx.months.length, 27);                       // Jan 2020 .. Mar 2022
  assert.deepEqual(ctx.months.slice(-3).map((m) => m.status), ['final', 'provisional', 'partial']);
  assert.equal(ctx.dayMonth[0], 0);
  assert.equal(ctx.dayMonth[day('2020-02-29')], 1);          // leap day belongs to February
  assert.equal(ctx.dayMonth[day('2020-03-01')], 2);
  assert.equal(ctx.dayMonth[ctx.today], 26);
  assert.equal(S.lastFinalMonth(ctx), 24);                   // January 2022
  assert.equal(S.dayToDate(day('2021-07-04'), '2020-01-01').toISOString().slice(0, 10), '2021-07-04');
});

test('count: the range excludes its first day and includes its last', () => {
  const ctx = S.context(meta());
  const h = hood([['2022-01-01'], ['2022-01-02'], ['2022-01-31'], ['2022-02-01']]);
  const all = S.offenseMask(ctx, null, null);
  assert.equal(S.count(h, all, day('2022-01-01'), day('2022-01-31')), 2);
  assert.equal(S.count(h, all, day('2021-12-31'), day('2022-02-01')), 4);
  assert.equal(S.count(h, all, day('2022-02-01'), day('2022-03-01')), 0);
});

test('filters: masks follow category and severity selections', () => {
  const ctx = S.context(meta());
  assert.deepEqual([...S.offenseMask(ctx, null, null)], [1, 1, 1]);
  assert.deepEqual([...S.offenseMask(ctx, new Set([1]), null)], [0, 1, 1]);
  assert.deepEqual([...S.offenseMask(ctx, new Set([1]), new Set([1]))], [0, 0, 1]);
  assert.deepEqual([...S.cellMask(ctx, new Set([1]), new Set([1]))], [0, 0, 0, 0, 1, 0]);
});

test('compare: the window stops short of today and last year counts only what had arrived', () => {
  const ctx = S.context(meta());
  // settled window of 90 days: 2021-11-16 .. 2022-02-13
  const h = hood([
    ['2022-02-13', 0], ['2022-01-10', 3], ['2021-11-16', 1],        // in the window (3)
    ['2022-02-14', 0], ['2022-03-10', 0], ['2021-11-15', 0],        // just outside it
    ['2021-02-13', 1], ['2020-12-01', 20],                          // a year earlier, approved in time (2)
    ['2021-02-10', 40],                                             // a year earlier, approved 2021-03-22: too late
    ['2021-02-14', 0],                                              // a year earlier, one day past the window
  ]);
  const cmp = S.compare(h, S.offenseMask(ctx, null, null), ctx, 90);
  assert.equal(cmp.cur, 3);
  assert.equal(cmp.prior, 2);
  assert.equal(cmp.to, day('2022-02-13'));
  assert.equal(cmp.from, day('2021-11-16'));
  // the cut-off for "had arrived" is one year before today: 2021-03-15
  assert.equal(S.countAsOf(h, S.offenseMask(ctx, null, null), day('2021-02-01'), day('2021-02-13'), day('2021-03-22')), 2);
});

test('judge: only clear differences are called up or down', () => {
  assert.equal(S.judge(100, 100).verdict, 'flat');
  assert.equal(S.judge(104, 100).verdict, 'flat');
  assert.equal(S.judge(1000, 940).verdict, 'flat');       // +6%, but within chance for counts this size
  assert.equal(S.judge(1100, 1000).verdict, 'up');
  assert.equal(S.judge(80, 120).verdict, 'down');
  assert.equal(S.judge(10000, 9700).verdict, 'flat');     // clearly not chance, but under 5%
  assert.equal(S.judge(10, 5).verdict, 'few');
  assert.deepEqual(S.judge(0, 0), { change: null, verdict: 'few' });
  assert.ok(Math.abs(S.judge(80, 100).change + 0.2) < 1e-12);
});

test('compareScope sums the selected cells of the pipeline table', () => {
  const ctx = S.context(meta());
  const city = { compare: { 813: { 365: { cur: [10, 0, 0, 0, 5, 85], prior: [8, 0, 0, 0, 10, 100] } } } };
  const all = S.compareScope(city, '813', 365, S.cellMask(ctx, null, null));
  assert.deepEqual([all.cur, all.prior], [100, 118]);
  const high = S.compareScope(city, '813', 365, S.cellMask(ctx, null, new Set([0])));
  assert.deepEqual([high.cur, high.prior, high.verdict], [10, 8, 'few']);
  assert.equal(S.compareScope(city, '999', 365, S.cellMask(ctx, null, null)).cur, 0);
});

test('compareRates: two places of different size, and whether they differ by more than chance', () => {
  // half the residents and half the offenses: the same rate
  assert.deepEqual(S.compareRates(100, 10000, 200, 20000), { change: 0, verdict: 'flat' });
  // fewer offenses, but far fewer residents: the rate is higher
  const higher = S.compareRates(68, 14687, 128, 38572);
  assert.equal(higher.verdict, 'up');
  assert.equal(higher.change.toFixed(2), '0.40');
  assert.equal(S.compareRates(128, 38572, 68, 14687).verdict, 'down');
  assert.equal(S.compareRates(22, 10000, 34, 20000).verdict, 'flat');        // 29% higher, but on counts this small that is chance
  assert.equal(S.compareRates(10300, 10000, 10000, 10000).verdict, 'flat');  // beyond chance, but under 5%
  assert.equal(S.compareRates(5, 10000, 9, 10000).verdict, 'few');
  assert.deepEqual(S.compareRates(50, 10000, 0, 10000), { change: null, verdict: 'few' });
});

test('perThousand: a rate only where enough people live, and standing among the rates there are', () => {
  assert.equal(S.perThousand(1575, { residents: 38572, rated: true }).toFixed(1), '40.8');
  assert.equal(S.perThousand(437, { residents: 256, rated: false }), null);    // a park: nearly everyone is a visitor
  assert.equal(S.perThousand(0, { residents: 5000, rated: true }), 0);
  assert.equal(S.perThousand(10, { residents: null, rated: false }), null);    // the pipeline had no census file
  assert.deepEqual(S.standing(40, [300, null, 40, 12, 55, null]), { place: 3, of: 4 });
  assert.deepEqual(S.standing(300, [300, 300, 40]), { place: 1, of: 3 });     // a tie shares the better place
});

test('compareByCategory adds up to compare', () => {
  const ctx = S.context(meta());
  const h = hood([
    ['2022-01-10', 0, 0], ['2022-01-11', 0, 1], ['2022-01-12', 0, 2], ['2022-02-01', 2, 1],
    ['2021-01-10', 0, 0], ['2021-01-11', 90, 1], ['2021-01-12', 0, 2],
  ]);
  const all = S.offenseMask(ctx, null, null);
  const byCat = S.compareByCategory(h, all, ctx, 90);
  const whole = S.compare(h, all, ctx, 90);
  assert.deepEqual(byCat.map((c) => c.cur), [1, 3]);
  assert.deepEqual(byCat.map((c) => c.prior), [1, 1]);
  assert.equal(byCat.reduce((a, c) => a + c.cur, 0), whole.cur);
  assert.equal(byCat.reduce((a, c) => a + c.prior, 0), whole.prior);
});

test('monthly: every record lands in its month and severity', () => {
  const ctx = S.context(meta());
  const h = hood([['2020-01-01', 0, 0], ['2020-01-31', 0, 1], ['2020-02-01', 0, 1], ['2022-03-15', 0, 2]]);
  const bySev = S.monthly(h, S.offenseMask(ctx, null, null), ctx);
  assert.equal(bySev.length, 3);
  assert.deepEqual(bySev[0].slice(0, 2), [1, 0]);     // high: the assault, January 2020
  assert.deepEqual(bySev[2].slice(0, 2), [1, 1]);     // low: one theft in January, one in February
  assert.equal(bySev[1][26], 1);                      // medium: the vehicle theft, March 2022
  assert.equal(bySev.flat().reduce((a, v) => a + v, 0), 4);
  assert.equal(S.monthly(h, S.offenseMask(ctx, new Set([0]), null), ctx).flat().reduce((a, v) => a + v, 0), 1);
});

test('cityMonthly sums the selected cells', () => {
  const ctx = S.context(meta());
  const city = { monthly: [[1, 2], [0, 0], [0, 0], [0, 0], [10, 20], [100, 200]] };
  assert.deepEqual(S.cityMonthly(city, S.cellMask(ctx, null, null), 2), [111, 222]);
  assert.deepEqual(S.cityMonthly(city, S.cellMask(ctx, new Set([1]), new Set([2])), 2), [100, 200]);
});

test('trailingMean and indexTo100', () => {
  assert.deepEqual(S.trailingMean([10, 20, 30, 40, 50], 3, 3), [null, null, 20, 30, null]);
  assert.deepEqual(S.indexTo100([null, 50, 75, 25, null]), [null, 100, 150, 50, null]);
  assert.deepEqual(S.indexTo100([null, null]), [null, null]);
});

test('seasonalIndex recovers a known seasonal pattern from complete years only', () => {
  const ctx = S.context(meta({ data_through: '2023-06-20' }));       // 2020-2022 complete; 2023 is not
  const totals = ctx.months.map((m) => (m.month === 6 ? 110 : 100) * (m.year === 2023 ? 5 : 1));
  const index = S.seasonalIndex(totals, ctx);
  const yearMean = (11 * 100 + 110) / 12;
  assert.ok(Math.abs(index[6] - 110 / yearMean) < 1e-9);
  assert.ok(Math.abs(index[0] - 100 / yearMean) < 1e-9);
  assert.ok(Math.abs(index.reduce((a, v) => a + v, 0) / 12 - 1) < 1e-9);
});

test('outlook: level x season, with a range measured on the series itself', () => {
  const ctx = S.context(meta({ data_through: '2024-06-20' }));
  const flat = ctx.months.map(() => 120);
  const index = new Array(12).fill(1);
  index[7] = 1.1;                                                   // Augusts run 10% high
  const out = S.outlook(flat, index, ctx);
  assert.deepEqual(out.map((o) => [o.year, o.month]), [[2024, 6], [2024, 7], [2024, 8]]);
  assert.equal(out[0].expected, 120);
  assert.ok(Math.abs(out[1].expected - 132) < 1e-9);
  // the series never strayed from the rule except in the Augusts the rule over-predicts
  assert.ok(out[0].low <= 120 && out[0].high >= 120);
  assert.ok(out[0].high - out[0].low < 20);

  // a noisy series earns a wider range than a steady one
  const noisy = ctx.months.map((_, i) => 120 + (i % 2 ? 40 : -40));
  const wide = S.outlook(noisy, new Array(12).fill(1), ctx);
  assert.ok(wide[0].high - wide[0].low > 60);

  // with under two years of history the range falls back to a generous allowance for chance
  const short = S.context(meta({ data_through: '2021-06-20' }));
  const few = S.outlook(short.months.map(() => 100), new Array(12).fill(1), short);
  assert.ok(few[0].low < 100 && few[0].high > 100);
  assert.deepEqual(S.outlook([1, 2, 3], new Array(12).fill(1), S.context(meta({ data_through: '2020-03-10' }))), []);
  // and nothing is projected from a couple of reports a month
  assert.deepEqual(S.outlook(ctx.months.map(() => 2), new Array(12).fill(1), ctx), []);
});

test('placeCounts, countByCategory, countByOffense and records', () => {
  const ctx = S.context(meta());
  const places = [['3000 block University Ave', -11713000, 3274850], ['100 block Main St', null, null]];
  const h = hood([
    ['2022-01-05', 0, 0, 0], ['2022-01-06', 0, 1, 0], ['2022-01-07', 0, 1, 1], ['2022-01-08', 0, 2, -1],
    ['2021-06-01', 0, 1, 0],
  ], places);
  const all = S.offenseMask(ctx, null, null);
  const after = day('2021-12-31');
  const counts = S.placeCounts(h, all, ctx, after, ctx.today);
  assert.deepEqual(counts.get(0), { n: 2, sev: [1, 0, 1] });
  assert.deepEqual(counts.get(1), { n: 1, sev: [0, 0, 1] });
  assert.equal(counts.has(-1), false);                              // no address: counted, never placed
  assert.deepEqual(S.countByCategory(h, all, ctx, after, ctx.today), [1, 3]);
  assert.deepEqual(S.countByOffense(h, all, ctx, after, ctx.today), [1, 2, 1]);
  const newest = S.records(h, all, after, ctx.today, { limit: 2 });
  assert.deepEqual(newest.map((i) => h.day[i]), [day('2022-01-08'), day('2022-01-07')]);
  assert.equal(S.records(h, all, -1, ctx.today, { place: 0 }).length, 3);
});

test('weekGrid: rows are days from 6 am to 6 am, Monday first; columns are hours from 6 am', () => {
  const ctx = S.context(meta());
  assert.equal(ctx.weekday0, 2);                               // 2020-01-01 was a Wednesday
  const at = (h, m = 0) => h * 60 + m;
  const records = [
    ['2022-01-03', at(5, 59), 1],     // Monday before 6 am: the end of Sunday night
    ['2022-01-07', at(21, 30), 1],    // Friday, 9:30 pm
    ['2022-01-08', at(1, 15), 1],     // Saturday, 1:15 am: still Friday night
    ['2022-01-08', at(6), 1],         // Saturday, 6 am: Saturday's row begins
    ['2022-01-08', -1, 1],            // no time: counted, not placed
    ['2022-01-09', at(23), 0],        // Sunday, 11 pm, but a type the mask leaves out
  ];
  const h = {
    day: records.map((r) => day(r[0])), tod: records.map((r) => r[1]), off: records.map((r) => r[2]),
    lag: records.map(() => 0), place: records.map(() => -1),
  };
  const mask = S.offenseMask(ctx, new Set([1]), null);
  const { cells, timed, total } = S.weekGrid(h, mask, ctx, -1, ctx.today);
  assert.equal(total, 5);
  assert.equal(timed, 4);
  const placed = [];
  cells.forEach((row, r) => row.forEach((n, c) => { if (n) placed.push([r, c, n]); }));
  assert.deepEqual(placed, [[4, 15, 1], [4, 19, 1], [5, 0, 1], [6, 23, 1]]);
  // a build without times has no tod column: nothing is placed, everything is counted
  const { tod, ...untimed } = h;
  assert.deepEqual(S.weekGrid(untimed, mask, ctx, -1, ctx.today).timed, 0);
  assert.deepEqual(S.weekGrid(untimed, mask, ctx, -1, ctx.today).total, 5);
  // and the range bounds work as everywhere else: after a day, through a day
  assert.equal(S.weekGrid(h, mask, ctx, day('2022-01-07'), day('2022-01-08')).total, 3);
});

test('busiest: the run of neighbors with the largest (or smallest) sum, going round the ring', () => {
  const hours = [5, 1, 1, 1, 9, 9, 2, 1];
  assert.deepEqual(S.busiest(hours, 2), { start: 4, sum: 18 });
  assert.deepEqual(S.busiest(hours, 3), { start: 4, sum: 20 });
  assert.deepEqual(S.busiest(hours, 2, { least: true }), { start: 1, sum: 2 });
  assert.deepEqual(S.busiest([4, 0, 0, 3], 2), { start: 3, sum: 7 });        // the run wraps past the end
});

test('daysSince counts calendar days on the reader’s clock, not 24-hour stretches', () => {
  const downloaded = new Date(2026, 9, 6, 17, 58).toISOString();             // 5:58 pm on Oct 6, local time
  assert.equal(S.daysSince(downloaded, new Date(2026, 9, 6, 23, 59)), 0);
  assert.equal(S.daysSince(downloaded, new Date(2026, 9, 7, 0, 5)), 1);       // six hours on, but the next day
  assert.equal(S.daysSince(downloaded, new Date(2026, 9, 7, 23, 0)), 1);      // 29 hours on, still the next day
  assert.equal(S.daysSince(downloaded, new Date(2026, 9, 17, 9, 0)), 11);
  assert.equal(S.daysSince(new Date(2026, 2, 7, 12).toISOString(), new Date(2026, 2, 9, 12)), 2);   // across a 23-hour day
});

// A point every 100 m going north from a corner in North Park, in the 1e-5 degrees of hood.places.
const CORNER = [-11713000, 3274850];
const north = (metres) => [CORNER[0], CORNER[1] + Math.round(metres / 1.1095)];

test('distance and ring: metres on the ground from points in degrees', () => {
  const [x, y] = CORNER;
  assert.ok(Math.abs(S.distance(x, y, ...north(400)) - 400) < 1);
  // a degree of longitude is shorter than one of latitude here: cos(32.7485 degrees) = 0.841
  assert.ok(Math.abs(S.distance(x, y, x + 1000, y) - 936.2) < 0.5);
  assert.equal(S.distance(x, y, x, y), 0);

  const ring = S.ring(x, y, 402, 72);
  assert.equal(ring.length, 73);
  assert.deepEqual(ring[0], ring[72]);                                         // closed
  for (const [lon, lat] of ring) assert.ok(Math.abs(S.distance(x, y, lon * 1e5, lat * 1e5) - 402) < 0.5);
  assert.ok(ring[0][0] > x / 1e5 && Math.abs(ring[0][1] - y / 1e5) < 1e-9);    // starts due east
  assert.ok(Math.abs(ring[18][0] - x / 1e5) < 1e-9 && ring[18][1] > y / 1e5);  // a quarter turn on, due north
});

test('within: the records around a point, from more than one hood, as one hood', () => {
  const quarterMile = 0.25 * 1609.344;                                         // 402.3 m
  // One neighborhood holds the corner and the blocks north of it; the next one starts 200 m south.
  const here = {
    places: [['Corner', ...CORNER], ['400 m north', ...north(400)], ['405 m north', ...north(405)], ['No address', null, null]],
    sections: ['484 PC THEFT', '459 PC BURGLARY'],
    day: [day('2021-03-01'), day('2022-01-05'), day('2022-01-06'), day('2022-01-07'), day('2022-01-08')],
    lag: [1, 2, 3, 4, 5], off: [1, 0, 1, 2, 1], sec: [0, 1, 0, 1, 0],
    place: [0, 1, 2, 3, -1],                    // the corner, 400 m, 405 m, a place with no point, no place at all
    tod: [600, -1, 300, 10, 20],
  };
  const next = {
    places: [['200 m south', ...north(-200)], ['Corner, as the next neighborhood has it', ...CORNER], ['Far away', ...north(-900)]],
    sections: ['594 PC VANDALISM', '484 PC THEFT'],
    day: [day('2020-06-01'), day('2022-01-06'), day('2022-02-01')],
    lag: [9, 8, 7], off: [2, 2, 0], sec: [0, 1, 0],
    place: [0, 1, 2],
    tod: [1000, 90, 5],
  };
  const area = S.within([here, next], ...CORNER, quarterMile);

  // 400 m is inside a quarter mile and 405 m is not; the corner is one place though two files have it
  assert.deepEqual(area.places.map((p) => p[0]), ['Corner', '400 m north', '200 m south']);
  assert.deepEqual(area.day, [day('2020-06-01'), day('2021-03-01'), day('2022-01-05'), day('2022-01-06')]);
  assert.deepEqual(area.lag, [9, 1, 2, 8]);
  assert.deepEqual(area.off, [2, 1, 0, 2]);
  assert.deepEqual(area.place, [2, 0, 1, 0]);
  assert.deepEqual(area.place.map((p) => area.places[p][0]), ['200 m south', 'Corner', '400 m north', 'Corner']);
  assert.deepEqual(area.sec.map((s) => area.sections[s]), ['594 PC VANDALISM', '484 PC THEFT', '459 PC BURGLARY', '484 PC THEFT']);
  assert.deepEqual(area.tod, [1000, 600, -1, 90]);

  // it is a hood like any other: the counting functions read it unchanged
  const ctx = S.context(meta());
  const all = S.offenseMask(ctx, null, null);
  assert.equal(S.count(area, all, -1, ctx.today), 4);
  assert.equal(S.count(area, S.offenseMask(ctx, null, new Set([0])), -1, ctx.today), 1);
  assert.deepEqual(S.placeCounts(area, all, ctx, -1, ctx.today).get(0), { n: 2, sev: [0, 1, 1] });
  assert.equal(S.records(area, all, -1, ctx.today, { limit: 1 })[0], 3);

  // a wider circle takes in the block 405 m north, and nothing at all is an empty hood
  // (two reports on one day, one from each file, in the order they happened)
  const wide = S.within([here, next], ...CORNER, 2 * quarterMile);
  assert.equal(wide.day.length, 5);
  assert.deepEqual(wide.tod, [1000, 600, -1, 90, 300]);
  assert.deepEqual(S.within([here, next], CORNER[0] + 500000, CORNER[1], quarterMile),
    { places: [], sections: [], day: [], lag: [], off: [], place: [], sec: [], tod: [] });
});

// When the pipeline has been run, the browser and the pipeline must agree on every comparison.
const built = path.join(root, 'site/data/meta.json');
test('the browser reproduces the pipeline’s year-over-year counts', { skip: !existsSync(built) && 'run `python -m pipeline build` first' }, () => {
  const load = (p) => JSON.parse(readFileSync(path.join(root, 'site/data', p), 'utf8'));
  const m = load('meta.json');
  const city = load('city.json');
  const ctx = S.context(m);
  const beats = [m.home_beat, ...m.hoods.find((h) => h.beat === m.home_beat).neighbors.slice(0, 3)];
  const filters = [[null, null], [null, new Set([0])], [new Set([3, 4]), null], [new Set([0]), new Set([0, 1])]];
  for (const beat of beats) {
    const h = load(`hood/${beat}.json`);
    for (const [cats, sevs] of filters) {
      for (const w of m.windows) {
        const mine = S.compare(h, S.offenseMask(ctx, cats, sevs), ctx, w);
        const theirs = S.compareScope(city, String(beat), w, S.cellMask(ctx, cats, sevs));
        assert.deepEqual([mine.cur, mine.prior], [theirs.cur, theirs.prior], `beat ${beat}, window ${w}`);
      }
    }
  }
});

// ---- finding a block by its address --------------------------------------------------------------

// streets, then six numbers a block: street, hundred (-1: the name is all there is), x, y, beat, reports
const blocks = {
  streets: ['University Ave', 'University Avenue', 'W University Ave', 'University Pl', '30th St & University Ave', '30th St'],
  blocks: [
    0, 3000, 10, 10, 1, 47,
    1, 3000, 11, 11, 1, 3,       // the same block, spelled the other way
    0, 3100, 20, 10, 1, 29,
    0, 3900, 90, 10, 2, 60,
    0, 5000, 99, 10, 2, 5,
    2, 3000, 5, 5, 3, 2,
    3, 3000, 7, 7, 3, 1,
    4, -1, 12, 10, 1, 9,
    5, 3900, 12, 40, 1, 31,
  ],
};
const labels = (found) => found.map((f) => f.label);

test('parseAddress: the house number, the street, and what is dropped', () => {
  assert.deepEqual(S.parseAddress('3012 University Avenue, San Diego, CA 92104'), { number: 3012, sides: [['university', 'ave']] });
  assert.deepEqual(S.parseAddress('3012 University Ave Apt 4'), { number: 3012, sides: [['university', 'ave']] });
  assert.deepEqual(S.parseAddress('3000 block Fifth Ave.'), { number: 3000, sides: [['5th', 'ave']] });
  assert.deepEqual(S.parseAddress('30th St').number, null);                    // a numbered street is not a house number
  assert.deepEqual(S.parseAddress('3012'), { number: null, sides: [['3012']] });   // nor is a number on its own, yet
  assert.deepEqual(S.parseAddress('30th and University'), { number: null, sides: [['30th'], ['university']] });
  assert.deepEqual(S.parseAddress('  ').sides, [[]]);
});

test('streetFit: whole name, start of it, later in it, or not at all', () => {
  const street = S.streetWords('W University Ave');
  assert.equal(S.streetFit(['w', 'university', 'ave'], street), 0);
  assert.equal(S.streetFit(['w', 'univ'], street), 1);
  assert.equal(S.streetFit(['university'], street), 2);
  assert.equal(S.streetFit(['univ', 'ave'], street), -1);                      // only the last word may be unfinished
  assert.equal(S.streetFit(['university', 'ave', 'e'], street), -1);
});

test('findBlocks: the block of a house number first, then the nearest on the street', () => {
  const found = S.findBlocks(blocks, '3012 university ave');
  assert.deepEqual(labels(found), ['3000 block University Ave', '3100 block University Ave', '3000 block W University Ave']);
  assert.deepEqual(found.map((f) => f.exact), [true, false, true]);
  assert.deepEqual(found[0], { label: '3000 block University Ave', x: 10, y: 10, beat: 1, n: 47, exact: true });
});

test('findBlocks: a block the files spell two ways is offered once, at its busier point', () => {
  const found = S.findBlocks(blocks, '3000 University Avenue');
  assert.equal(found.filter((f) => f.x === 11).length, 0);
  assert.equal(found[0].n, 47);
});

test('findBlocks: a block too far along the street is not offered as near', () => {
  assert.deepEqual(labels(S.findBlocks(blocks, '4400 University Ave')), ['3900 block University Ave']);
  assert.deepEqual(S.findBlocks(blocks, '9000 University Ave'), []);
});

test('findBlocks: without a number, the busiest blocks of the streets that fit, the better fit first', () => {
  assert.deepEqual(labels(S.findBlocks(blocks, 'univ')),
    ['3900 block University Ave', '3000 block University Ave', '3100 block University Ave', '5000 block University Ave',
      '3000 block University Pl', '3000 block W University Ave']);
  assert.equal(S.findBlocks(blocks, 'univ', 2).length, 2);
  assert.deepEqual(S.findBlocks(blocks, 'zzz'), []);
  assert.deepEqual(S.findBlocks(blocks, ''), []);
});

test('findBlocks: an intersection is found by both streets, in either order', () => {
  assert.deepEqual(labels(S.findBlocks(blocks, 'University & 30th')), ['30th St & University Ave']);
  assert.deepEqual(labels(S.findBlocks(blocks, '30th st and univ')), ['30th St & University Ave']);
  assert.deepEqual(S.findBlocks(blocks, '30th & El Cajon'), []);
  assert.deepEqual(labels(S.findBlocks(blocks, '30th')), ['3900 block 30th St']);      // one street: its blocks, not its corners
});
