# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Experienced Warframe players who min-max: veterans who already know the game's terms (status
chance, multishot, rivens, Steel Path, relic refinements, ducats) and want dense, exact numbers
rather than explanations. The site is public (GitHub Pages), but it is designed for them, not for
newcomers. They use it beside the game, on a second screen or on a phone.

## Product Purpose

wfcalc is a Warframe damage calculator: it computes what a build does to a given enemy and searches
for the best build. The calculator is the core and the first thing a visitor sees.

Reference tabs sit beside it and support building and farming a build: where things drop and at
what rate, what Baro Ki'Teer is likely to bring, and which Primes come next. They are side tabs,
not equal sections; the product does not become a general Warframe companion.

Success: a veteran gets a number they can trust, and can see where it comes from.

## Positioning

Every figure is traceable. Formulas follow the wiki and DE's own data, floors and assumptions are
written down with their source, and a prediction states how well it has done against history
instead of presenting itself as certain.

## Operating Context

- Runs as a local server (`npm run serve`) and as a static GitHub Pages build of the same UI, with
  the API in a Web Worker.
- Game data is fetched by tools at update time and shipped with the site: the snapshot, DE's drop
  tables, Baro Ki'Teer's offering history.
- Used while playing: quick lookups between missions, longer sessions when planning a build.

## Capabilities and Constraints

- Every tab must stay usable on a phone-sized screen.
- New UI must work in every existing theme, the Windows XP one included, not only the default.
- Not binding (asked 2026-12-04, not chosen): staying free of a framework or build step, and
  keeping the published site free of third-party requests. The current code is plain HTML, CSS and
  JavaScript, and the privacy note from #121 describes what the site contacts today; changing
  either is allowed, but the privacy note must stay true.
- Predictions (Baro's inventory, Prime order) are estimates and are shown with their track record.

## Evidence on Hand

- `data/snapshot.json`: weapons, mods, arcanes, enemies (wiki, WFCD, DE's Public Export).
- `data/drops.json`: DE's official drop tables.
- `data/baro.json`: Baro Ki'Teer's offering dates per item since 2014-12-12 (wiki).
- The Baro forecast's back-test: about 22% of its top picks were in the visit, against about 10%
  for ranking by frequency (`/api/baro/backtest`). Future work must not present it as more than that.
- No testimonials, user counts or benchmarks against other calculators exist; none may be invented.

## Product Principles

1. Exact over friendly: show the number, its unit and its source; do not round away what a
   min-maxer would want.
2. The calculator comes first; reference tabs serve it.
3. Say how sure we are: a measured value, a wiki statement and an estimate must not look alike.
4. Dense but scannable: a veteran should find the figure without reading prose.
5. Phone and every theme, always.
