# wfcalc

Offline damage calculator for WARFRAME. Builds a weapon with mods, a riven later,
and asks what it actually does to a real enemy at a real level.

Not a DPS leaderboard: it uses the game's own formulas (documented on the official
wiki) and the game's own data export, so the numbers answer the question
"is this build better than that one, and why".

**Use it in the browser: <https://damarxrider.github.io/wfcalc/>** — nothing to install; the
whole calculator, GPU search included, runs on your own machine in the page.

The CLI and the local server run on Node ≥ 23 with **no runtime dependencies** — the TypeScript
sources are executed directly through Node's type stripping.

## warframe-dmg-optimizer

This repository is a fork of [asphyksia/wfcalc](https://github.com/asphyksia/wfcalc) (GPL-3.0),
chosen as the base after comparing the public Warframe damage calculators on GitHub: it was the
only one combining a permissive-to-fork licence, wiki-sourced formulas, an automated test suite
and in-game calibration. On top of it this fork adds:

- **`wfcalc bruteforce`** — an exhaustive build search: every feasible mod combination for one
  weapon against one enemy, at any level, with or without **Steel Path**, with **fixed mods**
  the search must keep. Warframe buffs (`--buff`, `--strength`) and Incarnon evolutions
  (`--incarnon`) are inputs, not searched. Parallel across cores; pruned by capacity, Forma and
  incompatible mods; one evaluation per distinct elemental pairing rather than per slot order.
- **Modular weapons**: every zaw, kitgun and amp part combination (wiki part data,
  `tools/fetch-modular.ts`), named `"Strike / Grip / Link"`, `"Chamber / Grip / Loader"` or
  `"Prism / Scaffold / Brace"`, with their own arcane slots (Exodia, Pax, Residual, Virtuos,
  Eternal, Magus). **`wfcalc parts <kind>`** (web UI: Find tab, "Modular parts") finds the best
  part combination for a target, mods and arcane included, optionally limited to the parts you own.
- **GPU brute force** (web UI, Settings tab): WebGPU, so AMD, Nvidia, Intel and Apple GPUs alike.
  The browser scores every combination of up to 64 candidates with a reduced damage model
  (`src/web/gpu-search.js`, mod vectors from `src/engine/gpu-model.ts`) and the full engine scores
  the best 20,000 (on the local server, or in Web Workers on the GitHub Pages site). Falls back to
  the CPU brute force without a hardware GPU.
- **`--steel-path`** on every command: enemy health and shields ×2.5 (armour unchanged).
- **Arch-guns take two arcanes**, one Primary and one Secondary (Archgun Arcane Adapter); every
  other weapon is checked for a single arcane.
- **Fight simulation**: Viral, Corrosive, Heat (refresh and ramped strip), Magnetic, Cold,
  Puncture, Tau, Blast and the DoTs build up during the fight and feed back into damage until
  the target dies; beams ramp up. Searches rank on a fast estimate of the same build-up (stacks
  and DoT ticks only as far as they get before the kill) and simulate the best.
- **Hit location**: `--hit head|body` with the wiki's weak-point model (3x, 1.5x weak point
  damage on heads, headshot multipliers, weak point crit chance, head crits).
- **Stacks**: `--stacks none|max` or per source (`--source-stacks "Primary Merciless=6"`); caps
  come from DE's own effect text, effects without a cap count once.
- **Your own riven**: `--riven "crit-chance=142.3,multishot=110.2,-zoom=40.1" --riven-drain 18
  --riven-polarity madurai` uses the card's values and slot cost (drain defaults to 16, a max-rank riven); brute force keeps it in its slot
  and searches the other seven. The web UI has the same fields on the Build and Find tabs.
- **Primary Compression**, **Archon Shards** (`--shards`), **sniper zoom and Shot Combo**
  (`--zoom`, `--sniper-combo`) and the **mismatched-polarity** drain penalty.
- **Web UI** (`wfcalc serve`): a dark frosted-glass theme with a gold accent; a Steel Path switch
  on the Build, Find and Abilities tabs (optionally adding the +100 node level); a Brute force
  mode on the Find tab with fixed mods, a combination budget, and the player's loadout (arcanes,
  Warframe buffs, Ability Strength) as fixed inputs. `?tab=find` opens a tab directly.
- **GitHub Pages version** (<https://damarxrider.github.io/wfcalc/>): the same UI with the API in
  a Web Worker instead of a server, published from `main` on every push (see
  [In the browser](#in-the-browser-no-install-github-pages)).
- **DE Public Export**: `node tools/fetch.ts --export` downloads DE's official export (with a
  built-in LZMA decoder for the index), and `npm run public-export` checks or updates every
  weapon's stat block against the saved copy.
- Formula fixes found while checking wfcalc against the wiki (see `docs/formulas.md`): elemental
  combination order (innate elements last; a repeated element keeps its first slot), 1/32 damage
  quantization, Eximus base health/shield increase, Techrot and Anarch scaling curves, and
  category-wide mods (Hunter Munitions) that the search never considered.

```sh
# Best build for a Soma Prime against a level 200 Steel Path Heavy Gunner, keeping two mods
./bin/wfcalc bruteforce "Soma Prime" --enemy "Heavy Gunner" --level 200 --steel-path \
    --fixed "Serration,Hunter Munitions" --buff roar --strength 150
```

## Install

For the web UI alone there is nothing to install: open <https://damarxrider.github.io/wfcalc/>.
For the CLI, the API and the local server: Node ≥ 23 and nothing else (no runtime dependencies). The snapshot ships with the repo, so
a clone works without downloading the game data:

```sh
git clone https://github.com/daMarxrider/wfcalc.git
cd wfcalc
./bin/wfcalc calc "Torid" --mod Serration --enemy Bombard --level 150
./bin/wfcalc serve            # UI at http://127.0.0.1:7777
```

The rest of this README writes `wfcalc` for `./bin/wfcalc`; run `npm link` once to put it on
your PATH.

`npm run update` refreshes the data from WFCD and the wiki (~12 MB); `npm run sync` only does
it when an upstream changed. Both rebuild the snapshot and re-apply the patch tools; see
[docs/data-notes.md](docs/data-notes.md#refresh-order). `npm install` is only needed for `npm run check` (TypeScript).

## For agents

The calculator is designed to be driven headless by an AI agent through the CLI, not through
an MCP server: one process per question, compact text, and `--brief` for a one-line answer.
JSON exists (`--json`) for the cases where a field must be parsed, but it is the expensive
output, not the default.

The operating manual is [`skills/wfcalc/SKILL.md`](skills/wfcalc/SKILL.md); the detailed contract
(flags, fields, assumptions, limits) is [`docs/agent.md`](docs/agent.md). Copy `skills/wfcalc/`
into your agent's skills directory to install it.

```sh
wfcalc search "Soma Prime" --enemy Bombard --level 150 --top 1 --brief
wfcalc calc "Soma Prime" --mod Serration --strip-from Avalanche --strength 200 --enemy Bombard --level 150 --brief
wfcalc ability Miasma --strength 200 --enemy Bombard --level 150 --brief
wfcalc calc "Soma Prime" --mod Serration --enemy Bombard --level 150 --brief=answer  # answer only
wfcalc batch builds.jsonl --brief=answer                                           # one process, one line each
```

`batch` reads JSONL (the same fields as `POST /api/calc`, plus `label` and `ability`; without `level` it uses 100 like the
other commands, the API 150); a bad
record is reported on its own line and does not stop the rest. `npm run eval` runs ten pinned
agent cases (best build, strip, melee Incarnon, errors, batch) and fails if an answer moves.

## Quick start

```sh
wfcalc calc "Kuva Bramma" --mod Serration --mod "Split Chamber" --mod "Vital Sense" \
       --mod Hellfire --mod "Cryo Rounds" --enemy Bombard --level 150
```

```
build  —  Kuva Bramma (Bow) vs Bombard lv150
──────────────────────────────────────────────────────────────────────────────
  damage/shot   7,612.92  ×1.90 multishot  ×2.27 crit avg
  crit           35.0% ×4.62   status 21.0%   fire rate 0.67/s
  elements     impact 6.5%, blast 93.5%
  dps          burst 21,860.8   sustained 15,614.8   avg hit 32,791.1
  target       hp 118,480.2  shields 0  armor 2,700   -> 27.4 shots, 57.51s
```

Interactive UI: `wfcalc serve` → <http://127.0.0.1:7777>. Tabs: **Build** (mods, target,
armour strip from Corrosive Projections / Shattering Impact / an ability), **Find** (the best
eight-slot build for a target, with its Forma), **Abilities** (damage per cast), Compare,
Saved, **Riven** (which riven to roll and which mod it replaces), **Drops** (where an item
drops and at what rate, what Baro Ki'Teer sells now and is likely to bring next) and **Primes**
(which Warframes and weapons are expected to be primed next, and what Prime Resurgence sells now).

The Riven tab has no settings of its own besides the goal and a stat filter: it uses the Build
tab's weapon, mods, target, arcanes, buffs, Incarnon perks, headshots and the Conditions & stacks
panel. Set those on the Build tab first; for Primary Compression tick "aiming" there, or the
arcane does nothing and radius mods look useless. The riven only takes one of the eight
standard slots; the Exilus and stance mods always stay.

### In the browser, no install (GitHub Pages)

<https://damarxrider.github.io/wfcalc/> is the same UI with every tab, but no server behind it:
the API (`src/api.ts`, shared with `wfcalc serve`, so both answer the same) runs in a Web Worker
in the page, and the CPU brute force, the GPU search's exact pass and the riven picker run on Web
Workers across your cores (at most 16 threads: a tab's workers share one memory limit, so the local
server is faster on a bigger machine). Saved builds and settings stay in your browser (localStorage), and a
build link (the URL fragment) opens the same build for anyone.

- The first visit downloads the data snapshot (about 3 MB, served compressed); after that the
  browser caches it.
- The GPU brute force needs a browser with WebGPU (Chrome, Edge, or Brave with WebGPU enabled);
  without it the Find tab uses the CPU brute force.
- Mod and weapon art is linked from the WFCD repo and the wiki rather than cached; the 13 mods
  whose art only the raw exports know show none.
- What Baro Ki'Teer and Varzia sell right now comes from [WFCD's Warframe API](https://docs.warframestat.us)
  (DE's world state sends no CORS header, so a browser cannot read it): the one request the site
  makes to another server, named in the privacy note in Settings. If it fails, the copy of the
  world state made when the site was built is shown, with its age.

Every push to `main` publishes it through `.github/workflows/pages.yml` once the `tests` workflow
passes on that commit (repo Settings → Pages → Source: GitHub Actions). To build and preview it locally:

```sh
npm run build:pages               # writes the static site to dist/ (gitignored)
python -m http.server -d dist     # any static file server; open http://127.0.0.1:8000
```

`tools/build-pages.ts` strips the TypeScript types with Node's own stripper (still no
dependencies) and points the engine's `node:` imports at the small browser stand-ins in
`src/pages/shims/`; an engine module that imports anything else from Node fails the build. After
changing anything under `src/`, `tests/pages-browser.test.ts` checks the built site against the
Node API in a headless browser.

### From the phone or another device

The session shares Android's network stack, so the loopback address works from the phone's own
browser: open `http://127.0.0.1:7777`. To reach it from another device on the Wi-Fi, or from the
phone by IP, listen on all interfaces:

```sh
wfcalc serve --host 0.0.0.0    # prints every reachable address on startup
```

It has no authentication, so use it at home and stop it when you are done. To keep it running
after closing the terminal: `setsid wfcalc serve --host 0.0.0.0 >/tmp/wfcalc.log 2>&1 &`.

## Commands

| Command | What it does |
|---|---|
| `wfcalc search <weapon> [options]` | Find the best build for a target (greedy + local search) |
| `wfcalc bruteforce <weapon> [options]` | Try every mod combination for a target (exhaustive) |
| `wfcalc parts zaw\|kitgun-primary\|kitgun-secondary\|amp [--optimize] [--parts "A,B\|C\|"]` | Best modular parts for a target (search options apply) |
| `wfcalc calc <weapon> [options]` | Full damage report |
| `wfcalc compare <weapon> --vs a,b --vs c,d` | Same build, different mod choices |
| `wfcalc weapons [query]` | Search the 622 weapons |
| `wfcalc mods <weapon> [query]` | Mods that fit that weapon |
| `wfcalc arcanes [query]` | Weapon arcanes |
| `wfcalc buffs` | Warframe buffs the calculator models |
| `wfcalc rivens [query]` | Riven attribute ids |
| `wfcalc incarnon <weapon>` | Incarnon evolution options for a weapon |
| `wfcalc enemies [query]` | Search the 479 enemies |
| `wfcalc serve [--port 7777]` | Local web UI + JSON API |
| `wfcalc update` | Re-download sources and rebuild the snapshot |

Every command takes `--json`. For driving the tool from an AI agent, see
[docs/agent.md](docs/agent.md) and the `wfcalc` skill. [docs/plan.md](docs/plan.md) records the
current state, the working method and what is left to do.

### Options

| Option | Meaning |
|---|---|
| `--mod NAME` / `--mod "A,B"` | Equip one or more mods, optionally under-levelled (`:R5`) |
| `--arcane NAME[:R5]` | Equip a weapon arcane (Primary Merciless, Melee Exposure...) |
| `--arcane auto` | (search) Let the search choose the arcane whose slot fits |
| `--capacity 30\|60` | Mod capacity for calc/search (60 = Orokin Catalyst, default) |
| `--buff roar,eclipse` | Activate Warframe buffs (see `wfcalc buffs`) |
| `--strength 284` | Caster's Ability Strength in percent (default 100) |
| `--frame-mods "Intensify,Blind Rage"` | Derive Ability Strength from Warframe mods |
| `--riven damage,multishot,-zoom` | Riven stats (`-` marks the malus) |
| `--riven-roll 1.05` / `--riven-rank 6` | Riven random roll (0.9-1.1) and rank |
| `--frame Rhino` | Validate that the frame can actually bring those buffs, at their Helminth value when they are not its own |
| `--frame-arcane "Arcane Avenger"` | Warframe arcanes (also feed Ability Strength) |
| `--element-bonus toxin:60` | Kuva/Tenet/Coda bonus element: impact, heat, cold, electricity, toxin, magnetic or radiation, 25-60% (default `heat:60`, `none` turns it off) |
| `--covenant-damage 4000` | Damage prevented, for Harrow's Covenant |
| `--viral 10`, `--corrosive 10` | Status stacks kept up on the target |
| `--incarnon "EVO2:0,EVO4:1"` | Incarnon evolutions per tier (see `wfcalc incarnon`) |
| `--incarnon form` | Transformed profile with no evolution perks |
| `--eximus` / `--overguard N` | An Eximus: its health, shields and level-scaled Overguard. `--overguard` sets the amount, with or without `--eximus`; `0` removes a Nox's or Scaldra Dedicant's own |
| `--targets N` | Group report: abilities hit N enemies at full damage; Torid chains; an AoE weapon adds the radial share for the extras |
| `--ability-distance N` | Distance from the cast point: Discharge's falloff, Rhino Stomp's first hit |
| `--mutation N`, `--target-status LIST` | Virulence's Mutation stacks; statuses the target has, for `--shards "emerald:abilityDamage"` |
| `--attenuation archon\|eidolon` | Boss damage caps; Eidolons are automatic |
| `--mdpt N --mdps N` | Custom caps per hit / per second |
| `--flat-dr 20 --status-dr 50` | Extra flat and status-only damage reduction, percent |
| `--combo-hits 220` / `--heavy` | Melee combo counter and heavy attack |
| `--aoe-distance 4` | Distance to the blast centre for AoE weapons (falloff) |
| `--enemy NAME`, `--level N` | Target and level (default Bombard at 100) |
| `--steel-path` | Steel Path target: health and shields ×2.5. `--level` is the actual enemy level (node level + 100) |
| `--fixed "A,B:R3"` | (bruteforce) Mods always equipped; an Exilus mod goes in the Exilus slot |
| `--max-evals N` / `--pool N` | (bruteforce) Combination budget that sizes the shortlist (default 2,000,000; builds that beat every plain seed may add mods past it) / a shortlist of N candidate mods (never fewer than the seed builds' mods; nothing is added past it) |
| `--all-combinations` | (bruteforce) No shortlist: every candidate mod, however long it takes. A mod whose Primed version is a candidate is never searched |
| `--riven-search` / `--riven-runs N` / `--riven-rounds N` | (bruteforce) Choose the riven with the mods (#367): the plain brute force runs first, every riven effect group (+2, +2 -1, +3 and +3 -1, perfect rolls) is scored in its winner, and two shortlists of N (default 8) each get a brute force with that riven fixed, each with an N-th of the plain budget: the best +3 -1 with the negative at its largest roll, then the best of every layout with it at its better roll. If that finds a better build, the rivens are scored again in it and the best new ones run, up to N rounds (default 2). The plain builds stay in the race, so it is never worse; each run costs its own planning and simulated re-rank (Hek and Soma Prime at 200k: 2-6 min per run on 28 threads) |
| `--riven-exclude a,b` / `--riven-exclude-malus a,b` | (bruteforce with `--riven-search`) Riven stats left out as positives / as the negative, by id (`status-duration`, `zoom`, ...) |
| `--workers N` | (bruteforce) Threads, default every core |
| `--enemies "A,B,C"` / `--all-rounder` | (bruteforce) One build for several enemies at once: each enemy's time to kill is divided by the best any build reaches there (a single-enemy brute force per enemy runs first), and the mean of those ratios is minimised. `--all-rounder` uses one common heavy per faction: Heavy Gunner, Corpus Tech, Ancient Healer, Corrupted Bombard, Rogue Culverin, Techrot Obsolyte, Scaldra Eradicator, and stand-ins for Update 45's Fornax Drowners and Sump Dazannah (a Battalyst and an Anarch Libritor with the new factions' assumed weaknesses, until the wiki has their units) |
| `--weights 1,2,1` / `--aggregate mean\|max` | (bruteforce) Weight per enemy of the set; `max` minimises the worst ratio instead of the mean |
| `--faction-mods` | (search, bruteforce) Also search faction mods (Bane, Cleanse, Expel); off by default |
| `--faction grineer` | Shorthand for a benchmark enemy of that faction |
| `--mode "Incarnon Form"` | Use an alternative fire mode |
| `--stacks onKill=5` | Activate a conditional effect with N stacks |
| `--extra-status-types 2` | Status types other sources keep on the target; each build adds its own (default) |
| `--status-types 4` | Fix the total number of status types on the target instead |
| `--headshot` | Every hit is a weak-point hit |
| `--brief`, `--brief=answer` | One-line answer for agents (answer drops the context) |
| `--json` | Machine-readable output; use it only when you must parse a field |

## Drops and Baro Ki'Teer

The Drops tab is a reference beside the calculator, with two views:

- **Drop tables**: Digital Extremes' [official drop tables](https://www.warframe.com/droptables).
  Type an item to see every place it drops, best chance first, or a mission, relic, bounty or
  enemy to see what it drops. "Per kill or roll" is the figure to compare: for an enemy it is the
  chance that it rolls its table at all times the item's share of that table.
- **Baro Ki'Teer**: where he is now or when he arrives, with his stock while he is here (DE's
  world state, read live), then every item he still sells, with the chance that it is in his next
  visit, how many visits it has been away, and how long such items usually take to return. Select a row for
  its whole record. Time is counted in visits (one every two weeks, weekly during some events);
  TennoCon relay visits are left out, since everything is on offer there.

The forecast is an estimate and says so: replaying his last 60 visits, each predicted from the
earlier ones only, about 22% of its top picks were in the visit, against about 10% for ranking by
plain frequency. What carries it is the time away: a Primed mod returns within 5 visits about 2%
of the time per visit, and after 10 to 16 visits away about 20%. The method is in
`src/drops/baro.ts`, the endpoints in [docs/api.md](docs/api.md).

`npm run drops` refreshes both (`data/drops.json`, `data/baro.json`), the Prime history, and the
copy of the world state with its item names (`data/worldstate.json`, the fallback when the live
read fails; from a copy days old the tab estimates his next visit, as he usually comes every two
weeks; if DE cannot be reached, the old copy is kept with a warning);
`npm run update` runs it last. Links open a lookup directly: `?tab=drops&item=Serration`,
`?tab=drops&source=Axi%20A1%20Relic`, `?tab=drops&drops=baro&baro=Primed%20Continuity`.

## Primes

The Primes tab lists the Warframes without a Prime in the order they are expected to get one,
with an expected month, the weapons that came out in the Warframe's own update (the ones usually
primed with it), and the full release history. It is an estimate from that history, not an
announcement, and it shows how the rules behind it have done over the last 30 Primes:

- **Age.** The primed Warframe was the oldest one waiting 70% of the time, and always among the
  three oldest.
- **Rotation.** Prime Warframes come in a male/female rhythm: two and two for years, one and one in
  the latest releases. The forecast reads the rhythm off the last six releases and takes the oldest
  waiting Warframe of the sex whose turn it is; that rule named 80% of the last 30. A Warframe that
  is neither male nor female goes by age and does not use up a turn.
- **Pace.** Expected dates step from the latest Prime by the middle gap of the last twelve
  releases (about 98 days), with a window from the shortest and longest of those gaps.
- **Weapons.** 79% of releases primed at least one weapon from the Warframe's own update. The wiki
  data does not mark signature weapons, so the tab lists every unprimed weapon from that update.

All of it is computed from the wiki's release data (`tools/fetch-primes.ts`, `src/drops/primes.ts`,
`data/primes.json`, refreshed by `npm run drops`). For another reading of the same history see
[jWFlab's Prime release order](https://jwflab.com/en/warframe-prime-order/).

## A build from a screenshot

On the Build tab, copy a screenshot of the in-game Upgrades screen and click **Paste
screenshot** under the Mods board (the browser asks once to let the page read the clipboard), or
press Ctrl+V, drop the image onto the board, or choose a file. The slots fill at once: every mod
with its rank, the Exilus and the weapon arcane. When the board already holds a build, a small
prompt asks before replacing it. A card the reader is unsure of gets an amber outline and a
"check ▾" menu with the closest names; the toast offers Undo for a few seconds.

- Choose the weapon first: the names are matched against the mods that weapon takes (Exilus
  mods only for the Exilus slot), and the screenshot's weapon title is not read.
- It runs in the browser (a Web Worker), with no OCR library and nothing uploaded: the cyan bars
  under the cards locate them, their dots give the rank, and each name is compared with every
  candidate drawn in the game's font (`src/web/build-vision.js`, `build-glyphs.js`,
  `build-read.js`).
- English UI only. Riven cards, the arcane's rank (taken as the maximum) and the stat panel are
  not read.

The letter shapes in `src/web/build-import/glyphs.json` come from `tools/build-glyphs.ts`, which
learns them from labelled screenshots and the frames of the creator-builds comparison:

```sh
node tools/build-glyphs.ts --labels labels.json [--creator creator-builds]
```

`labels.json` maps each screenshot's path to ten names: the eight slots (top row, then bottom
row; `null` for an empty slot), the Exilus and the arcane. The screenshots used so far are not in
the repo; `tests/build-read-local.test.ts` reads them when they are present in
`tests/fixtures/build-import-local/` and skips otherwise. `tests/build-read.test.ts` checks the
reader on screens drawn from the committed glyphs.

## Where things come from, and what a weapon costs

- Point at a mod on the Build tab: its preview says where it comes from, as its best drop
  (highest chance per kill or roll, with the number of places), Baro Ki'Teer's forecast for what
  only he sells, or that neither source lists it (vendors, syndicates, quests and events are not in
  DE's drop tables: about 680 of 1,545 mods).
- Under a weapon's description, "Build it" unfolds its Foundry recipe from DE's Public Export:
  credits, build time, rush price, and each ingredient with where it drops. A weapon that is not
  built in the Foundry (a Kuva or Tenet weapon, a starter weapon) has no such line.
- `npm run warframes:check` compares the snapshot's Warframes (health, shield, armour, energy,
  sprint speed, ability names) with DE's Public Export and exits 1 on any difference; on
  2026-12-04 all 122 agreed.

## Keeping the data fresh

`npm run sync` is built to run weekly and to be cheap when nothing changed:

```sh
npm run sync-check   # report whether any upstream moved (touches nothing)
npm run sync         # fetch, rebuild, run invariants + coverage, sample the calibration
```

Change detection is per source: the WFCD export is checked through the GitHub API (last
commit on `data/json`), and every wiki page through `If-Modified-Since`, which the wiki
answers with a 304. A run where nothing moved downloads only page headers and does not
rebuild. Each run appends to [docs/sync-log.md](docs/sync-log.md) with what changed and how
the calibration moved, so a regression is traceable to a week.

Weekly timer:

```ini
# ~/.config/systemd/user/wfcalc-sync.service
[Service]
Type=oneshot
WorkingDirectory=%h/work/wfcalc
ExecStart=/usr/bin/node tools/sync.ts
```
```ini
# ~/.config/systemd/user/wfcalc-sync.timer
[Timer]
OnCalendar=weekly
Persistent=true
[Install]
WantedBy=timers.target
```

Or, with cron: `17 4 * * 1 cd ~/work/wfcalc && npm run sync >> sync.log 2>&1`.

### Drift detection

`npm run drift` joins our weapon data against a public mirror of the same game export, by Lotus
path, and compares the base stats as ratios (the export stores fire rate in ticks per minute, so
a flat comparison is meaningless). A field whose ratio is stable across weapons is a unit
difference; a weapon that deviates from that median got stale.

It is a signal, not a verdict: some raw fields sit at their default (Acceltra's
`criticalHitDamageMultiplier` is 2 in the export while the game and the mirror's engine use 2.8),
so crit/status divergences need arbitration. Magazine size and reload have no such defaults and
are the reliable class — that is how the Fulmin family's factor-of-10 error turned up.
`npm run sync` runs it on every update.

### Why not use the external database as the primary source?

Because it is a *mirror of the same game export*, keyed by the same Lotus paths, and its value
here is different: it is the oracle. It renders the live game, so when our export and the mirror
disagree (Acceltra's status chance, Fulmin's magazine) the export is the stale one. So:

| Source | Role |
|---|---|
| WFCD `warframe-items` | primary data — structured, git-versioned, diffable |
| WARFRAME Wiki raw modules | primary data — mod list, formulas, sets, abilities |
| External public build database (API + static mirror) | verifier — calibration and drift; provenance in `docs/data-notes.md` |

Using it as the primary source would mean adopting a webpack chunk with its own schema as the
foundation, and losing the per-commit diffability of a git repository. Making it the verifier
gets the accuracy benefit without the coupling. The learned id map is rebuilt on every sync.

## Data

Everything comes from two upstreams, rebuilt into `data/snapshot.json` (1.7 MB):

- **WARFRAME Wiki** (`wiki.warframe.com`): the authoritative mod list with in-game
  upgrade axes (`Module:Mods/data`), the damage-type modifier matrix
  (`Module:DamageTypes/data`), and the formulas (`Damage/Calculation`, `Armor`,
  `Enemy_Level_Scaling`, `Riven_Mods`).
- **WFCD/warframe-items** (game export): per-rank mod numbers, weapon stat blocks,
  enemy health pools, arcanes.
- **DE Public Export** (`origin.warframe.com/PublicExport`, the game's official data API):
  weapon stat blocks, checked and applied by `npm run public-export`. Corrections in
  `data/weapon-overrides.json` win over it, and riven dispositions are kept from WFCD because
  the export now carries a placeholder (1.2) for every weapon. It lands on patch day, days
  before WFCD and the wiki, so the rebuild also takes from it: per-rank mod and arcane stats
  where they differ from WFCD's, mods and arcanes WFCD lacks, riven base values (its riven
  cards), and a short list of new weapons neither WFCD nor the wiki has yet (`EXPORT_ONLY` in
  `tools/public-export.ts`).

`wfcalc update` refreshes all three. Raw files land in `data/raw/`, the digest in
`data/snapshot.json`. Nothing talks to the network at calculation time.

## What it does model

- Arsenal damage formula: base damage, physical (IPS) mods, elemental mods and their
  **combination order**, multishot, crit chance/damage, status chance.
- Faction damage mods and **Roar**, applied multiplicatively against the matching faction.
- Weapon arcanes (Primary Merciless, Melee Exposure, Cascadia Flare...) with their stacks.
  Values are read from each rank's own text (Merciless's +30% Reload Speed exists only at max
  rank). On-status arcanes (Cascadia Flare, Primary Blight, Conjunction Voltage, Secondary Shiver...)
  only count when the build procs that status, unless you set their stacks with `--source-stacks`.
  Rules from the wiki for the arcanes the card text does not cover: Secondary Enervate (average
  crit over its reset cycle; projectile pellets are one hit each, hitscan and shotgun-sidearm
  pellets one per shot, at most 30 a second), Melee Doughty, Melee Duplicate, Melee Careen,
  Melee Retaliation, Melee Animosity / Assimilation (heavy attacks), Primary Plated Round,
  Primary Bulwark, Primary Overcharge, Primary Crux, Secondary Outburst, Secondary Kinship,
  Secondary Fortifier (Overguard), Cascadia Empowered (flat damage per proc), Cascadia Accuracy.
  Stack-type inputs (shields, armour, max Energy, ally buffs) are the arcane's stacks.
- **Warframe arcanes that buff one weapon class** (Arcane Fury: melee, Arcane Velocity: pistols)
  do nothing on other weapons. Arcane Awakening, Primary Charger, Tempo, Velocity, Hot Shot and
  Crepuscular (+3x final crit damage) are modelled.
- **Kuva/Tenet/Coda bonus element** (51 weapons): one of Impact, Heat, Cold, Electricity, Toxin,
  Magnetic, Radiation, switchable like an Elemental Vice does in game. It is innate base damage:
  last in the elemental combination, raising elemental mods and status ticks with it. Not picked:
  60% Heat, the in-game maximum.
- **Warframe arcanes**: Arcane Avenger (flat crit chance), Arcane Acceleration, Arcane Rage,
  Molt Augmented (which feeds Ability Strength and therefore every buff).
- **Helminth awareness**: a buff from another frame is flagged when it is not subsumable, and counted
  at its lower Helminth value when it is (Roar, Eclipse and Warcry 30%, Nourish 45%).
- **Crit spread**: expected crits per shot and the chance of at least one, which matters
  for shotguns where the average hides a wide range.
- **Warframe buffs**: Roar, Eclipse, Vex Armor, Xata's Whisper, Toxic Lash, Nourish, the
  elemental augments (Shock Trooper, Freeze Force, Fireball Frenzy, Smite Infusion,
  Venom Dose), Warcry (melee only), Sonar and Resupply — scaled by Ability Strength.
- Conditional mods (on-kill, aiming, weak-point) with stacks.
- Enemy level scaling (the current two-curve smoothstep for health/shields, the
  single armor curve, the 200–2700 armor clamp).
- Damage 3.0 faction health classes (Grineer, Corpus, Kuva Grineer, Orokin, ...) with the
  wiki's ±50% table, armor damage reduction, Toxin shield bypass.
- **Rivens** with real values: wiki base table × the weapon's own disposition × the
  bonus/malus weights × an optional roll.
- **Incarnon evolutions**: per-weapon perk trees scraped from the wiki, with the parsed
  stat bonuses applied (flat base damage included). Variants (Prime/Wraith/Vandal...)
  inherit the tree of their base weapon, which is how the game works. The five melee
  forms (Ack & Brunt, Ceramic Dagger, Hate, Okina, Okina Prime) use the wiki's Spectral
  attack as their profile, and drop melee damage bonuses as the game does.
- **AoE falloff**: the game's own `{start, end, reduction}` per attack, so a Bramma at
  4 m from the blast does what it does in game.
- **Melee combo**: the 2x-12x multiplier ladder, combo-scaling mods (Blood Rush,
  Weeping Wounds) and heavy attacks — normal attacks are deliberately *not* multiplied, except Whipclaw,
  Shattered Lash, Landslide Fists and Shadow Clones, whose ability combo multiplies every hit.
- **Damage over time** from status procs (Slash, Heat, Toxin, Electricity, Gas, Blast)
  including the faction double-dip, plus **Viral** and **Corrosive** stacks on the target.
- Forced procs (Hunter Munitions, Internal Bleeding) and Status Damage mods.
- Per-type damage breakdown, status proc distribution, shots to kill and time to kill,
  with status damage counted into the kill time.

## What it does not model yet

- Elemental Ward and Provoke do not buff weapon damage, so they are intentionally absent.
- **Damage attenuation** for bosses: `--attenuation archon` (MDPT 460k, MDPS 935k, 20% flat DR,
  50% status DR) or `--mdpt/--mdps` for a known custom value; Eidolons apply their
  health-relative caps automatically. Per hit it uses the wiki's hyperbolic formula
  (`damage × MDPI / (damage × multishot + MDPI)`); the per-second exponential smoothing is not
  modelled, so sustained TTK is still conservative.
- Umbral set bonuses, Archon Shards and Helminth invigorations for Ability Strength.
- **Stances**: stance damage multipliers are per-combo-hit execution, not a build
  property, and the wiki keeps them in prose. Out of scope by design.
- Punch-through multi-hits: punch-through changes how many *targets* one shot hits, not
  the damage a single target takes, so it does not enter a single-target TTK.
- Per-pellet status variance (damage uses expectations; crit spread is reported).
- Incarnon perks that are mechanics rather than stats (they are stored as text, not applied).
- 15 of the 74 weapons with an Incarnon form have no evolution table; with variant
  inheritance 59 are covered, and the remainder look like export noise.
- **2% of weapon-relevant mods** (9 of 596) still have a line the model does not use, mostly
  conditionals without a toggle (Strain Infection's crit damage per Cyst) and stance prose.
  They are reported as `unsupportedMods` and the result is flagged as a lower bound rather than
  silently wrong. `npm run coverage` prints the current state.

## How do we know it is right?

Testing every damage combination in game is impossible, so the model is checked in
layers. `npm run validate` is the machine-checkable part and exits non-zero on failure:

1. **Invariants over the whole dataset** (622 weapons, 479 enemies): damage is linear in
   base damage, adding a net-positive mod never lowers the average shot, enabling a
   conditional never lowers it either, armour DR hits exactly 1x at 0 armour and 0.1x at
   2700, shares sum to 1, enemy health never drops with level, armour never exceeds the
   2700 clamp, and no NaN or negative damage anywhere.
2. **Cross-path consistency**: the per-damage-type breakdown must add up to the same
   total the aggregate path computes.
3. **Golden values from the wiki**: the worked examples with explicit numbers
   (Serration's 18 -> 45, the five DoT tick examples, the armour curves, the combo
   ladder) are asserted to the decimal in `tests/`. The DoT ticks match the wiki's own
   arithmetic, e.g. `((40 x 1.55) + 1) x 0.5 x 3.25 x 1.55 = 158.68`.
4. **In-game calibration**: a short list of screenshots worth taking, in
   [docs/calibration.md](docs/calibration.md). Fifteen cases that each isolate one layer
   beat thousands of combinations, because the layers compose.

The validator has already earned its keep: it caught a charge weapon whose export
`fireRate` is 0 (Lanka), which made its DPS zero.

## Calibration against public builds

A public build database is reachable through its JSON API and static host. That is enough to
validate against real builds without making it a data source:

```sh
node tools/fetch-oracle-db.ts        # learn the external mod/item ids (no hardcoded hashes)
npm run calibrate:refresh               # fetch a local battery of public builds
node tools/calibrate.ts                 # compare the pinned battery, offline
node tools/calibrate.ts --build <id>    # one build's stat-by-stat detail
```

`tools/calibrate.ts` resolves every mod and arcane from the learned ids, computes the build with
wfcalc and diffs it against the external modifier block (`WEAPON_CRIT_CHANCE`,
`WEAPON_FIRE_ITERATIONS`, ...). The battery is **local and gitignored**
(`data/calibration-builds.json`); only the aggregate result is committed in
[docs/calibration-results.md](docs/calibration-results.md). `calibrate:refresh` is the only
network step.

Latest battery: **35/35** unique public builds, including **8 melee and 5 secondary** weapons.
`tests/calibration.test.ts` runs locally when the battery is present and skips in a fresh clone
or CI, because the battery is not shipped. `npm run audit` adds the *why*: mismatch rate per
weapon category, per field, and mods over-represented in failures. Its last sweep found every
failure concentrated in four weapons, one field each. The remaining mismatches are grouped by
signature; the open ones are listed in [docs/data-notes.md](docs/data-notes.md).

## Reviewing the UI without a desktop

Chromium is available on Arch Linux ARM (`pacman -S chromium`), so the layout can be
screenshotted headlessly instead of guessed at:

```sh
wfcalc serve --host 0.0.0.0 &
npm run shot                        # phone viewport, empty state
npm run shot -- --build haalvu      # with a realistic build loaded
npm run shot -- --width 1280 --height 900 --out /tmp/desktop.png
```

## Architecture

```mermaid
flowchart LR
  subgraph Offline[Data pipeline, tools/]
    W[Wiki Lua modules] & X[WFCD export] & E[DE Public Export] --> BD[build-data.ts]
  end
  BD --> S[(data/snapshot.json)]
  S --> EN[src/engine/<br>build, damage, simulate, search]
  EN --> API[src/api.ts<br>JSON API as a function]
  API --> CLI[src/cli.ts]
  API --> SRV[src/server.ts<br>local server + web UI]
  API --> PG[src/pages/<br>Web Worker on GitHub Pages]
  GPU[src/web/gpu-search.js<br>WebGPU pre-filter] -. best few thousand .-> EN
```

**Data is built, not fetched.** `tools/` downloads the upstream sources, parses the wiki's Lua data modules and normalises
everything into one `data/snapshot.json`. The engine reads only the snapshot, so a calculation never touches the network
and every result can be reproduced from a committed file.

**One engine, three front ends.** `src/api.ts` is the whole JSON API as a plain `(method, url, body) -> reply` function.
The CLI, the local Node server and the GitHub Pages build (where it runs in a Web Worker) all answer through it, so they
cannot drift apart.

**Two-stage search.** `search.ts` is a fast greedy fill with local search. `bruteforce.ts` enumerates every feasible mod
combination instead, in parallel across CPU cores, pruned by capacity, Forma and incompatible mods. With a GPU, a reduced
model written in WGSL (`src/web/gpu-search.js`, mirrored in JavaScript for tests and as the CPU fallback) scores every
combination first and keeps the best few thousand, which the exact engine then scores.

**No runtime dependencies.** Node.js runs the TypeScript sources directly through type stripping, and the web UI is
vanilla JavaScript without a build step; only the Pages site is assembled by `tools/build-pages.ts`.

## Development

```sh
npm run update     # refresh data
npm test           # engine and CLI contract tests
npm run test:affected  # only the tests your branch and uncommitted changes affect (against origin/main)
npm run eval       # pinned answers for the questions an agent gets
npm run check      # tsc --noEmit
npm run coverage   # how much of the mod dataset is understood
npm run validate   # invariants + cross-checks over the whole dataset
npm run calibrate  # local pinned build battery, offline (refresh first)
```

Layout:

```
tools/fetch.ts      download upstream sources into data/raw/
tools/parse-lua.ts  parser for the wiki's Lua data modules
tools/build-data.ts normalise everything into data/snapshot.json
src/mods/parse.ts   mod text -> typed effects (the long-tail part)
src/engine/         build resolution, buffs, enemy scaling, damage
tools/fetch-abilities.ts  ability/augment numbers from the wiki infoboxes
tools/fetch-incarnon.ts   Incarnon evolution trees per weapon
src/cli.ts          CLI
src/api.ts          the JSON API as a function, shared by the server and the Pages build
src/server.ts       local server: HTTP, static web UI, artwork cache
src/web/            the UI (vanilla JS, no build step)
tools/build-glyphs.ts  learns the letter shapes for reading Upgrades screenshots
src/pages/          GitHub Pages: API worker, fetch reroute, browser stand-ins for node: modules
tools/build-pages.ts  builds the static site into dist/
docs/formulas.md    every formula and where it comes from
docs/api.md         the JSON API, for scripts and the web UI
skills/wfcalc/      agent skill: the CLI operating manual
docs/agent.md       agent contract: fields, assumptions, failure modes
```

CI runs only the tests a change affects (`tools/affected-tests.ts`, #322): a test is affected by
every file it reaches through imports and the paths it names (a spawned CLI, a file it reads, the
folder the server serves). Engine changes always run the brute force and GPU tests, UI changes every
browser test. A file no test is known to cover, or a change to the packages, the workflow or the
test fixtures, runs everything, and so does a run started by hand (`gh workflow run tests`). A push
to main skips the tests when a green pull request run already tested the same files.

Formulas and their sources: [docs/formulas.md](docs/formulas.md).
JSON API: [docs/api.md](docs/api.md).
Contributors and beta review records: [CONTRIBUTORS.md](CONTRIBUTORS.md) and
[docs/reviews/](docs/reviews/README.md).

## Status and known limitations

Usable now for comparing ranged weapon builds, mods, rivens, Incarnon and abilities against a
concrete enemy. Calibration against 35 pinned public builds (seven arsenal stats each) matches
35/35 locally; the battery is not shipped. It does **not** model:

- **Ability statuses** are modelled for the abilities whose wiki page states them: Inferno's
  guaranteed Heat, Miasma's Viral, Shuriken's Bleed and others (below). The rest are not, nor are the
  ticks of Thermal Sunder's area (no number on the wiki) and Psychic Bolts' shield strip in weapon builds.
- **Overguard** is modelled for Eximus (`--eximus`, base 12), for Nox and Scaldra Dedicant, which always
  have it, and for a known amount (`--overguard N`; `0` switches it off, as breaking the Nox's helmet does;
  the riven searches and the web app have no such switch): wiki level scaling, Void +50%, no armour. Only direct damage is credited while it is
  up (status DoT and Magnetic's status amplification are not modelled).
- **Ability shields**: a cast now removes shields before health, using the shield type's damage
  modifiers (Toxin bypasses them as usual). Overguard, shield and health casts are counted
  separately, so the total is conservative by at most two casts.
- **Incarnon second hits** (`Incarnon Form AoE`, the melee Spectral explosion) are part of the
  shot at the blast centre; `--aoe-distance` applies their falloff. Direct-only multipliers
  (Condition Overload, Galvanized Aptitude) scale by the direct share, so the explosion is not
  inflated by them.
- **Ability multi-target**: `--targets N` reports one cast across N enemies at full damage;
  the projectiles of Shuriken, Null Star and Grasp of Lohk are shared out instead.
- **Torid chain**: the Incarnon beam chains to up to five nearby enemies at 75% per link;
  `--targets N` reports the group total (same target profile assumed). An AoE weapon adds the
  radial share for the extra targets at the same distance; a weapon with no chain or radial
  warns.
- **Ability statuses**: Inferno (Heat), Fireball (Heat), Thermal Sunder's Heat mode, Miasma
  (Viral), Shuriken and Aquablades (Bleed), Blaze Artillery (Heat), Null Star (Blast), Shock
  (Electricity), Avalanche (Cold) and Spores' Corrosive ramp (1.5 procs/s, 10 stacks, 80% strip;
  price the weapon with `--corrosive 10`). Inferno's direct hit is split into the wiki's 1,250
  Impact + 1,250 Heat. Use `--ability-mode heat` for Thermal Sunder's Hold cast,
  `helminth` and `helminth-heat` for it on another Warframe, `spores` for Miasma on enemies with Spores
  and `full-heat` for Inferno's ring with a full Immolation gauge.
- **Damage attenuation**: per-hit attenuation uses the wiki's hyperbolic formula for
  Archons/Eidolons and explicit `--mdpt/--mdps`; the per-second exponential smoothing is not
  modelled, and Liches/Sisters have no published cap values (pass your own). Eidolon
  joints/invulnerability phases and Lich ranks are also not modelled.
- **Ability distance falloff**: Discharge falls linearly to 50% at max range; use
  `--ability-distance N`. Rhino Stomp's first hit also weakens, by an amount the wiki does not give.
- **Enemy shield regeneration** and the status immunities of single enemies.
- Stance modifiers, companions, Archwing and Necramech.

`docs/plan.md` keeps the full list, the evidence for each gap, and the order to close them.

## Data sources and licensing

The **code** is licensed under the GNU General Public License v3.0 only: see [LICENSE](LICENSE).
You can use, study, share and sell it; if you distribute a modified version, it must stay under
the GPL and you must offer its source.

The **data** has its own terms and they are not all compatible with commercial use:

- [WFCD/warframe-items](https://github.com/WFCD/warframe-items): MIT. Weapon, mod, enemy and
  arcane numbers, and the game-export text.
- DE Public Export: Digital Extremes' public data files, fetched on demand; not redistributed
  beyond the numbers already in the snapshot.
- DE's [official drop tables](https://www.warframe.com/droptables): drop sources and rates, kept
  as published in `data/drops.json`.
- [wiki.warframe.com](https://wiki.warframe.com): **CC BY-NC-SA 3.0**. Mod descriptions, Incarnon
  evolution trees, ability numbers, Baro Ki'Teer's offering history (`data/baro.json`), the release history
  behind the Primes tab (`data/primes.json`) and the
  formulas quoted in `docs/formulas.md` are derived from it. NC means non-commercial: a paid product built on this snapshot needs permission or a
  data source without that restriction. If you redistribute the snapshot, keep the attribution
  and share-alike terms. The GitHub Pages site serves the snapshot, so it carries the
  attribution in its Settings tab.
- External public builds are queried for calibration only. The battery is local and gitignored;
  no build IDs, titles or pages are shipped.
- Warframe artwork, names and marks belong to Digital Extremes. No artwork is redistributed in
  this repository: the server fetches mod cards and images on demand and caches them locally
  (`data/cards/` and `data/img/`, both gitignored; card frames are CSS-only), and the GitHub
  Pages site links them from WFCD and the wiki instead of copying them. If you plan to charge for an app
  around this, read Digital Extremes' fan content and EULA terms first.

Not legal advice, but the practical reading: GPLv3 does not stop you from monetising. The wiki's
non-commercial data licence and Digital Extremes' IP are the parts to clear before selling.
