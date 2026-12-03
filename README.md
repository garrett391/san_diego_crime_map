# San Diego neighborhood crime dashboard

A dashboard that answers one question about one neighborhood: **how much crime is reported here, how serious is it, and is it getting better or worse?** It opens on North Park and works for any of San Diego's 125 police beats, or for the quarter mile around any address.

![The dashboard, opened on North Park](docs/dashboard.png)

It is built from the San Diego Police Department's public offense records (January 2020 to a day or two ago), with the time of day of each from SDPD's own crime-map service, and an unofficial layer of local news headlines, Reddit posts, recent police dispatch calls and residents' Get It Done reports on top. Rates per resident use the 2020 Census. There is no server and no database. A Python script turns the city's CSV files into small JSON files, and a plain HTML and JavaScript page reads them.

## Run it

You need Python 3.11 or newer. Node is only needed for the JavaScript tests.

```
python -m venv .venv
.venv\Scripts\activate              # macOS / Linux: source .venv/bin/activate
pip install -r requirements.txt

python -m pipeline refresh          # download, build, collect chatter (about 10 minutes the first time)
python -m pipeline serve            # opens http://localhost:8000
```

Run `refresh` again whenever you want newer data. The city rewrites its files every morning, and how far behind they are varies: the file it put out on Tuesday, October 6, 2026 ended with reports approved that Sunday morning, and Wednesday's ended late on Tuesday night. So the top corner of the page gives one date, the day its reports run through. It adds how long ago its copy was downloaded only once that is two days or more, which is when the city is sure to have newer files.

| Command | What it does |
| --- | --- |
| `python -m pipeline fetch` | Downloads the city's files into `data/`: SDPD offense reports, this year's dispatch log, and this year's Get It Done requests (files that have not changed are skipped). Then the time of day of every offense, from the map service behind SDPD's crime map: the whole copy once a week (about 90 seconds), and on other days only the reports approved since the last run (a few seconds) |
| `python -m pipeline build` | Turns `data/` into `site/data/` (about 20 seconds) |
| `python -m pipeline chatter` | Collects news and Reddit posts about every neighborhood into `chatter/items.jsonl` (about 6 minutes, most of it one Google News search per neighborhood name). The published dashboard does this itself every morning and commits what it finds, so a local run is optional; pull first if you do one. It needs a build first, which is what knows the neighborhoods. Add `--backfill` once to dig for older items (about 40 minutes, because Reddit allows one search a minute), or `--offline` to re-score what is stored without fetching |
| `python -m pipeline serve` | Serves `site/` at http://localhost:8000 |
| `python -m pipeline refresh` | `fetch`, then `build`, then `chatter` |
| `python -m pipeline census` | Makes `census/blocks_2020.csv` again from the Census Bureau's file (an 80 MB download). The file is in the repository and never changes, so this is only for when it is lost |

Any neighborhood can be opened from the menu or by clicking it on the map, and each has its own news, Reddit posts and police calls. To change which one the page opens on, edit `HOME_BEAT` in [pipeline/config.py](pipeline/config.py). The same file lists the news feeds and subreddits that are read (`CHATTER_FEEDS`, `CHATTER_SUBREDDITS`), the names people use for a neighborhood that SDPD does not (`CHATTER_ALIASES`), the SDPD names too ordinary to search for (`CHATTER_SKIP`), and the outlets whose headlines are left out (`CHATTER_SKIP_OUTLETS`).

## What is on the page

- **The headline.** Offenses reported in the past 12 months, the change from the 12 months before, and whether that change is more than chance. Under it, the same count per 1,000 residents, with the city's rate and where the neighborhood ranks among the 111 that have one. Four smaller figures sit beside it: high-severity offenses, the latest 3 months, the newest 30 days so far, and the city as a whole.
- **Monthly trend since 2020**, stacked by severity, with a 12-month average line and a rough outlook for the next three months.
- **The neighborhood against the city**, both as running 12-month totals indexed to 2020.
- **Map.** One circle per block, sized by the number of reports and colored by the most serious one. Click a circle for its reports. A density view is one click away.
- **Around one address.** Type an address (4321 Dawes St) or two streets that meet (30th and University) in the search at the top, or use the link in a block's pop-up, and the whole page narrows to a quarter or half mile around that block or corner, across neighborhood lines: the headline, the trend, the map and the lists. Beside the count is what the neighborhood's own count comes to for an area that size, and the trend is drawn against the neighborhood's. Bookmark it to keep the view around your own block. The search needs no geocoding service: SDPD's records since 2020 name about 26,000 hundred-blocks and 5,400 intersections, each with the point the city's geocoder gave it, and the page looks a typed address up among them, in the browser. A house number goes no further than its hundred-block, not even into the link.
- **By type, busiest blocks, latest reports**, all for the period you pick (30 days, 3 months, 12 months, or everything since 2020). The latest reports give the time of day as well as the date.
- **Day and hour.** For the same period, a grid of the week: one row per day, one column per hour, brighter where more happened, with each hour's and each day's total beside it and a sentence saying which hours and day stand out (only when they do by more than chance). A row runs from 6 am to 6 am, so a Friday night, bar closing included, stays on Friday's line.
- **Next-door neighborhoods**, compared on the same footing: offenses, offenses per 1,000 residents and per square mile, and the change.
- **What people are saying**, for whichever neighborhood is open. News and Reddit posts that name it, grouped so one incident covered by eight outlets shows once. A post that names an intersection or block is pinned on the map. Police dispatch calls and Get It Done reports from the last 30 days are listed day by day and drawn as small dots on their blocks (a hollow ring where the only report was graffiti). Buttons above the map show or hide each layer, offenses included, with a count beside each.

![The day-and-hour chart for the Gaslamp since 2020: Friday and Saturday nights from 11 pm to 3 am stand out](docs/day-and-hour.png)

![The address search with Adams Ave typed: its corners from University Heights to Rolando, and a note that a house number finds its block](docs/address-search.png)

Severity and type filters at the top apply to everything. The filters, period, neighborhood and area are kept in the URL, so a view can be bookmarked, or shared with the Copy link button beside the filters. The browser's Back button returns to the neighborhood or area you were looking at before; changing a filter or the period does not add a step to go back through.

## Five decisions behind the numbers

**1. Paperwork is not crime.** The largest single code in SDPD's data is "All Other Offenses," and most of it is not crime at all: 72-hour mental-health holds, warrant arrests, parole and probation violations, missing-person reports. That is 15% of all records. They are left out of every count and off the map. The rule is in [pipeline/categories.py](pipeline/categories.py).

**2. A neighborhood is where the address is.** SDPD labels each record with a beat, but about one label in twelve disagrees with where the block address actually falls. Hundreds of reports at plainly North Park addresses carry another neighborhood's label, and some labeled North Park geocode miles away. A map needs the two to agree, so a record is placed by its address when the city's geocoding is confident and by SDPD's label otherwise. Totals therefore differ slightly from SDPD's own dashboard.

**3. Late reports must not flatter the present.** Reports reach the data days to months after the offense. About a quarter of a month's reports are still missing when the month ends, and burglary and fraud run later still. Comparing a fresh period with a fully reported old one always makes the present look safer than it is. So every comparison here:

- stops 30 days before the newest data, and
- counts the year-earlier period only as it looked at the same point last year.

`python -m analysis.backtest` replays this on the first of every month since 2022: pretend the data ended that day, estimate the year-over-year change, and compare it with what the change turned out to be. Errors, in percentage points:

| North Park | Raw counts | This method |
| --- | --- | --- |
| 12 months, ending 30 days back | 2.0 too low on average | 0.7 on average, 1.8 at worst |
| 3 months, ending 30 days back | 5.1 too low | 2.3 on average, 7.0 at worst |
| 3 months, ending today | 13.8 too low | 4.3 on average, 15.4 at worst |
| 30 days, ending today | 29.6 too low | 10.9 on average, 37.3 at worst |

The last two rows are why the newest 30 days are shown but never compared. Approval speed changes too much from month to month (there was a backlog in early 2026 and a speed-up that September) for any correction to hold there.

A change is called "lower" or "higher" only when it is at least 5% and at least twice the ordinary chance variation for counts that size. Otherwise the page says "no clear change."

**4. Severity is three plain levels.** High is serious violence, medium is a direct threat to a person, home or car, and low is property loss and nuisance. The full mapping from FBI offense codes is one table in [pipeline/categories.py](pipeline/categories.py). It is this project's judgment, not an official scale, and that file is the one place to change it.

**5. A rate needs the right residents, or none.** Residents come from the 2020 Census, block by block, and a block belongs to the neighborhood its centre falls in. Added up, the blocks come within 0.01% of the city's official count of 1,386,932. Two things are then left out on purpose:

- **People SDPD does not police where they live:** those in barracks or on ships, in jails and in college dorms, 46,565 in all. Crime there is mostly recorded by the Navy, the Sheriff or campus police. Counted in, nearly two thirds of Barrio Logan's residents would be sailors at the naval base and nine tenths of Torrey Pines' would be UCSD students in dorms, and their rates would come out at a third and a tenth of what they are.
- **A rate where it would mean nothing:** a neighborhood with fewer than 1,000 residents (Balboa Park would come out at 1,700 offenses per 1,000 residents), or one where a single census block holds more than half the residents, because the count then hangs on which side of the line that block's centre falls. Fourteen of the 125 neighborhoods get no rate.

The rules are in [pipeline/census.py](pipeline/census.py), and the 1,000 is `MIN_RESIDENTS` in [pipeline/config.py](pipeline/config.py).

## How it is put together

```
City open data portal ──fetch──▶ data/*.csv, *.geojson ──build──▶ site/data/*.json ──▶ site/ (static page)
SDPD crime-map service ─fetch──▶ data/offense_times.csv ──────────┤
News, Reddit, archive ─chatter─▶ chatter/items.jsonl ─────────────┤
2020 Census (once) ────census──▶ census/blocks_2020.csv ──────────┘
```

| Path | What is in it |
| --- | --- |
| `pipeline/fetch.py` | Downloads the yearly SDPD files; a failed download never replaces a good file |
| `pipeline/times.py` | The time of day of every offense, from the ArcGIS service behind SDPD's crime map (the CSV files give only the date), 1,000 records a request; which clock times mean "not known" |
| `pipeline/build.py` | DuckDB: load, classify, place each offense in a neighborhood, write JSON |
| `pipeline/categories.py` | Offense code to category and severity; what counts as paperwork |
| `pipeline/chatter.py` | News and Reddit: fetch, match to neighborhoods by name, score for relevance, group into stories, locate intersections |
| `pipeline/census.py`, `census/blocks_2020.csv` | Residents: the 2020 Census count for every block in the county (kept in the repository), and the rules that turn blocks into a neighborhood's residents |
| `pipeline/dispatch.py` | Police dispatch: each neighborhood's recent calls about a possible crime, in plain words, placed on their blocks |
| `pipeline/getitdone.py` | Get It Done (311): residents' recent reports of graffiti, and of anything else whose own words describe a crime, placed on their blocks |
| `pipeline/streets.py` | The address search's list of streets: every hundred-block and intersection in the records, with the point most of its reports were given, and the different ways one street is written made into one |
| `pipeline/config.py` | Home neighborhood, data URLs, the fewest residents a rate needs, chatter settings |
| `site/js/stats.js` | Every number on the page, as pure functions |
| `site/js/search.js` | The address search: reading what was typed, matching street names however they are written, and placing a block or a corner that has no report of its own |
| `site/js/charts.js`, `map.js`, `app.js` | Hand-drawn SVG charts, the MapLibre map, and the page logic |
| `site/css/styles.css`, `site/fonts/` | The look of the page. On a phone it is laid out differently: no boxes, the map edge to edge, tables as lines, and a bar along the bottom to jump between parts. Headings and figures are set in Newsreader (SIL Open Font License), served from this folder |
| `analysis/backtest.py` | The replay behind decision 3 |
| `tests/` | Python tests, including a full build of a tiny made-up city, and JavaScript tests for the statistics and the address search |

The build is rerun from scratch every time, because the city rewrites past years as investigations proceed. It writes to a temporary folder and swaps it in only on success. The page loads about 400 KB of its own files up front, then four files for the neighborhood on screen: its offenses (North Park's is 480 KB), its stories, its police calls and its Get It Done reports. The view around a block loads the same four for each neighborhood its circle comes near, and picks the records inside the circle out of them in the browser. The address search's list of streets (`streets.json`, 210 KB as sent) loads the first time the search is used.

The only Python dependency is DuckDB. The page uses MapLibre GL from a CDN and CARTO's free Dark Matter basemap, with no build step and no API keys.

## Tests

```
python -m pytest
node --test tests/js/stats.test.mjs tests/js/search.test.mjs
```

When a build is present, the JavaScript suites also check that the browser's year-over-year counts match the pipeline's for the real data, and that the search finds real addresses in the real list of streets.

## Publishing on GitHub Pages

[.github/workflows/publish.yml](.github/workflows/publish.yml) runs the tests, downloads the data, builds, and publishes `site/` every morning and on every push. To turn it on, push the repository to GitHub and set Settings → Pages → Source to "GitHub Actions". Pages is free for public repositories.

GitHub switches off scheduled workflows in a repository that has had no commits for 60 days. The scheduled run re-enables its own workflow each morning, which resets that clock, so the page keeps updating without anyone pushing.

Each run also collects news and Reddit posts and commits what it found to `chatter/items.jsonl`. Reddit turns away requests from cloud servers, so there its posts come from Arctic Shift, a public archive that runs a little behind; running `python -m pipeline chatter` on your own computer reads Reddit directly. Dispatch calls and Get It Done reports come with the city's files, so the published page gets those fresh every morning, and the times of day come from SDPD's map service on the same run. The run keeps `data/` in GitHub's cache, which is what lets most mornings ask that service only for the newest reports.

## Limits

- These are **reports**, not convictions, and crimes nobody reported are not here.
- Addresses are rounded to the hundred-block. A circle marks a block, never a building.
- The address search knows only what SDPD's records name. A block with no report since 2020 is placed between the blocks either side of it on the same street, when those are near, and two streets that no report names together meet where their nearest blocks do; the list says when a place was found that way. A street with no report at all cannot be found, nor can an address outside the city's police beats.
- The view around a block counts a report when its block's point falls inside the circle, so its edge is only as exact as a block. About 4% of offenses have no usable address; they cannot be placed and are left out of it, so its counts run slightly low beside a neighborhood's. There is no count of the residents of such an area, so it has no rate per resident.
- A rate per resident divides everyone's reports by only the people who live there. Where many people come to work, shop, drink or swim (downtown, Mission Valley, Old Town, the beaches) it runs far above anything a resident experiences: East Village comes out at 261 per 1,000 and Old Town at 516, against 41 for North Park. Compare residential neighborhoods with each other, not with those.
- Residents are counted as of 2020. Where a lot of housing has been built since, more people live there now and the true rate is lower than the one shown.
- A census block is given whole to the neighborhood its centre falls in, though a few straddle a boundary. Checked once against splitting every block by area, 96 of the 111 neighborhoods with a rate agree within 5% and 104 within 10%. The widest gaps are Loma Portal (19% more residents by this method), Midway District (15% fewer) and Torrey Highlands (14% fewer).
- The time of day is not in the city's files. It comes from the map service behind SDPD's own crime map, which has the same reports by the same id, and it is the time the report gives: for a crime found afterwards (a car broken into overnight, a fraud) that is only the victim's guess. Two clock times stand for "not known" rather than for a time: since 2020, reports at exactly 12:00 noon have outnumbered those at 11:00 or 1:00 for every kind of crime victims report (about two to one for assaults, nearly seven to one for fraud) but not for arrests officers make on the spot, and 12:01 am comes up 20 times as often as 1:01 am. Reports at those two times count as having no time (`UNKNOWN_TIMES` in [pipeline/times.py](pipeline/times.py)), which leaves the hour after noon a little low; with the few that have none at all, that is about 3% of offenses, which the day-and-hour chart leaves out.
- The chatter filter is keyword rules, and a story is matched to a neighborhood by name. It misses some relevant posts and keeps a few irrelevant ones, more of them where the name is also a place somewhere else (Sacramento has an Oak Park, the Bay Area a Burlingame). Twelve of SDPD's names are too ordinary to search for at all (`CHATTER_SKIP` in [pipeline/config.py](pipeline/config.py)); those neighborhoods get their police calls, and stories that use a wider name such as City Heights. Coverage is uneven: when this was written the typical neighborhood had about 40 stories, Pacific Beach had 178, and ten had none. The number of posts says nothing about the amount of crime.
- Chatter history is thin. Google News returns at most 100 headlines for a name (`--backfill` searches the names that fill that one half-year at a time, which recovers the notable older events, not everything), Reddit's search returns the 100 newest posts with a crime word (about a month of r/sandiego; `--backfill` reaches back about three months, and a year or two for posts that name a neighborhood), and an outlet's own feed holds only its last few days. The published dashboard runs `chatter` every morning, which keeps up with all of them; the Reddit archive also fills in any gap of up to 90 days since the newest stored post.
- A Get It Done report is what a resident told the city, not a confirmed crime. Only graffiti is kept by type; any other request (an encampment, an abandoned car, illegal dumping) is kept only when the reporter's words pass the same keyword filter as the news, so most reports that mention a crime in passing are missed and a few are kept wrongly. A report is drawn on the nearest block with an offense on record when one is within about 80 metres, otherwise at its own spot. Phone numbers and e-mail addresses are taken out of the words shown.
- A dispatch call is what someone told a dispatcher, not a confirmed crime, and most end without a report. Only the last 30 days are shown, and only the call types that describe a possible crime (the table in [pipeline/dispatch.py](pipeline/dispatch.py)). The log has no coordinates, so a call's neighborhood is SDPD's own label (decision 2 cannot be applied to it) and a call is drawn only on a block that already has an offense on record: 89% of calls across the city when this was written, 114 of 117 in North Park. The log runs about two days behind.
- Nextdoor, Facebook groups, Threads and X are not sources. None of them has a public feed: posts sit behind a login, and their APIs are closed, paid, or approval-only. Reading them would mean scraping with a personal account, which breaks their terms and breaks whenever the site changes.
- The outlook is the past year's level adjusted for season. It describes what "no change" would look like and does not predict events.

## Ideas for later

- **More from the dispatch log.** It goes back to 2015 and has the time of every call. Only the last 30 days are used, as a feed; a trend of calls, or calls by hour, would come from the same files.
- **A better chatter filter.** A small language model could replace the keyword rules for relevance and location.
- **Every street in the search.** The search knows the blocks and corners in SDPD's records. The county's street centerlines (SanGIS), which carry each block's range of house numbers, would add the quiet streets that have no report at all.
- **Better resident counts.** Splitting each census block between neighborhoods by area instead of by its centre, and bringing 2020 up to date with the Census Bureau's yearly estimates.

## Data and credits

- [Police NIBRS Crime Offenses](https://data.sandiego.gov/datasets/police-nibrs/), and the same records with their times of day from [SDPD's NIBRS Crime Offenses map service](https://webmaps.sandiego.gov/arcgis/rest/services/SDPD/SDPD_NIBRS_Crime_Offenses_Geo/FeatureServer) (ArcGIS REST, no key). [Police Calls for Service](https://data.sandiego.gov/datasets/police-calls-for-service/), [Get It Done Reports](https://data.sandiego.gov/datasets/get-it-done-reports/) and [Police Beats](https://data.sandiego.gov/datasets/police-beats/), City of San Diego open data portal.
- [2020 Census Redistricting Data (P.L. 94-171)](https://www.census.gov/programs-surveys/decennial-census/about/rdo/summary-files.html), U.S. Census Bureau: people, and people in group quarters, by census block.
- Basemap © [CARTO](https://carto.com/attributions), map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, drawn with [MapLibre GL JS](https://maplibre.org/).
- Headlines from Google News RSS and from the RSS feeds of NBC 7, FOX 5, 10News, CBS 8, Times of San Diego, KPBS and Patch; posts from Reddit's public RSS feeds, and the same subreddits through [Arctic Shift](https://arctic-shift.photon-reddit.com), a public archive of Reddit posts that answers the cloud servers Reddit turns away. All are shown as title, source, a short excerpt and a link. No usernames are stored.
