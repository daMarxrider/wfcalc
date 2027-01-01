# Continuation plan

Handover document: a new session should be able to start here with no other context.

Last updated: 2026-10-20.

---

## 1. Verified state

| | |
|---|---|
| Tests | **155 pass, 0 fail** (`npm test`, ~10 s); `npm run eval` 14/14 |
| Invariants | `node tools/validate.ts` → PASS, 0 violations |
| Calibration | **35/35** public builds, local battery (not shipped); `node tools/calibrate.ts` offline after `calibrate:refresh` |
| Types | `npm run check` clean |
| Snapshot | 622 weapons, 1550 mods, 479 enemies, 23 damage/strip abilities, 19 buffs, 74 weapons with an Incarnon form (5 melee) |
| Coverage | 98% of weapon-relevant mods fully modelled (587/596); 9 unknown lines |
| Search speed | ~55 ms and ~550-780 builds evaluated per search; `--budget` never binds. Speed is **not** the current bottleneck |

Run these five before starting anything and confirm they are still green. Calibration needs a local battery: run `npm run calibrate:refresh` first on a fresh clone.

```sh
npm test
npm run eval
node tools/validate.ts
node tools/calibrate.ts
npm run check
```

---

## 2. Method (what has worked)

One change at a time, in this order:

1. **Plan**: read the code and the **real data** before touching anything. Never assume: every time
   an assumption was made (that `Aerial Ace` was an Archwing mod, that a shared link loaded
   empty, that `pools.amount` was the scaled armour, that the wiki called the melee Incarnon
   attack "Incarnon Form") the assumption was wrong.
2. **Implement**: a small change, with the *why* in a comment rather than a cryptic commit.
3. **Test**: a unit test of the new behaviour *and* a check with real data (`wfcalc …` against a
   concrete weapon/enemy), not just "it compiles".
4. **If it fails, fix it there**: do not accumulate. If a test shows the model is wrong
   (Incarnon perks, multiplicative strips), fix the model, not the test.
5. **Measure before/after** when the change is about speed or looks, and put the number in the
   commit message.
6. **Commit** with: what was wrong, what was done, and what evidence backs it.

Rules that have prevented repeated mistakes:

- A test that **pins the right number** is worth more than three that check it does not crash.
  Examples: the 22% of armour left after Terrify + Corrosive Projection, `pools/totalDps ==
  timeToKill` (health alone when there is no Overguard/shield), and brute force against the
  Incarnon search's choice.
- If the result looks absurd, **it is a bug**: "a level 150 Bombard dies to one cast" and "2361
  dps kills in 271 s" were both true and both wrong.
- Everything the engine does not model is said in the answer (`warnings`, `notes`,
  `partialMods`), never glossed over.

---

## 3. Environment traps (these have cost hours)

- **The dev server dies between turns.** If the browser shows a blank page or `chrome-error://`,
  check `curl -m 5` before suspecting the code. Start it with `./tools/dev-server.sh 7801` and
  verify in the same command.
- **Never `pkill -f <pattern>`**: the pattern matches the shell's own command line and kills it
  (exit code 143). Use the PID, or `pkill -x chromium`.
- **`fuser -k` does not work here** (it cannot read `/proc/net/tcp` under proot): it kills
  nothing and the new server dies with `EADDRINUSE` while the old one keeps serving stale data.
  That is why `dev-server.sh` kills with `pgrep -f "server.ts --port N"`, and even then the
  match can hit the invoking shell: prefer `pgrep` + `ps` + `kill <pid>`.
- **`/tmp` is wiped** between sessions: keep scratch files in a home directory (for example
  `~/scratch/`), not in `/tmp`.
- **`agent-browser`** is useful for `eval`, `drag`, `hover` and `screenshot`, but its daemon
  sometimes fails (`Resource temporarily unavailable`), stays on `about:blank`, and **cannot
  drop onto covered slots**. When it fails, use synthetic events (`new DragEvent`) or a small
  CDP script.
- CLI tests used to hang for 96 s because the child inherited `stdin`:
  `stdio: ['ignore','pipe','pipe']`.

---

## 4. Backlog, by value

### A. Done in this cycle (kept here for the evidence)

| # | What | Evidence |
|---|---|---|
| A1 | **Melee Incarnon forms were missing**: the wiki does not call the transformed melee attack "Incarnon Form" but "Spectral Axe/Dagger/Blade". All 5 (Ack & Brunt, Ceramic Dagger, Hate, Okina, Okina Prime) now carry a profile. | `snapshot.weapons[*].incarnonForm` count for melee: 0 → 5; `tests/incarnon.test.ts` pins the wiki numbers |
| A1b | **Spectral hits ignore melee damage bonuses** (Pressure Point, Arcane Fury, riven damage, stance, combo multiplier) but take Condition Overload. Found while checking A1. | Ceramic Dagger + Pressure Point: 770 → 350 per hit; CO with 3 status types: 350 × 3.4 = 1190 |
| A1c | **Condition Overload never applied**: `conditionStacks` returned early when an effect had no condition, so a mod whose only gate is `perStatusType` added nothing. | `tests/engine.test.ts` pins 1 status → +80%, 3 → +240% |
| A2 | **`sync` did not watch the weapon modules** and, worse, called the fetchers without `--force`, so a detected change rebuilt from stale files. Source lists now live in `tools/sources.ts` (shared by `fetch` and `sync`); categories are compared by a hash because the API sends no `Last-Modified`. | `sync --check` went from "category changed" on every run to "up to date" in 2 s; a forced run rebuilt the snapshot and calibrated 60/60 |
| A3 | **HTTP API lacked `search` and `ability`**, and the build construction was duplicated. `POST /api/search`, `GET /api/ability`, `GET /api/abilities`; shared `buildFromJson` in `src/request.ts`. | `tests/server.test.ts`; documented in `docs/api.md` |
| A4 | **UI had no strip, abilities or build finder**. New Find and Abilities tabs; Build gained Corrosive Projections, direct strip %, Shattering Impact and "strip from ability". Strip resolution moved to `src/engine/strip.ts`, shared by CLI and server. | Screenshots; Bombard 150: 2700 → 0 armour, 644 s → 64 s TTK; a found build loads with its 4 Forma and 57/60 capacity |
| A5 | **Agent contract**: the CLI is the interface, not MCP. `--brief` one-line output for calc/search/ability/compare, `--brief=answer` for repeated calls, JSON only when parsing, expected failures exit 2 with no stack trace (JSON `{error:{code,message,suggestions}}` under `--json`), and `skills/wfcalc/SKILL.md` + `docs/agent.md` as the operating manual. | `tests/cli.test.ts` pins the brief shape and the error contract; the skill ships in the repo |
| A6 | **`wfcalc batch`**: JSONL of calc/ability records priced in one process, one line per record, `--json` as compact rounded JSONL. Bad records do not abort the batch; exit 1. The JSON->Build mapping moved to `src/request.ts`, shared with the server. | `tests/cli.test.ts`; `tools/agent-eval.ts` case "batch" |
| A7 | **Agent eval**: `npm run eval` pins ten real questions (best build, strip, melee Incarnon, CO, ability, errors, partial mods, batch) and fails if an answer or the brief size regresses. Runs in CI. | `tools/agent-eval.ts`, 10/10 |
| A35 | **The Ceramic Dagger fires two spectral daggers** (plan A1-L1): the wiki's Incarnon Genesis page says the heavy attack sends "a flurry of 2 spectral daggers", and the melee attack table has no multishot to carry it, so the form was a x2 lower bound. The form now carries multishot 2 through a per-weapon override, which also doubles the status rolls and the explosions. | `calc` with the form: 700 per dagger → **1,400 per attack**; CO with 3 status types 1,540 per dagger → 3,080; `tests/incarnon.test.ts` pins the count and that Hate, Ack & Brunt and Okina stay at 1 |
| A34 | **The answer shows what a pull does to the target** (beta review): `damage/shot` was the arsenal number, before armour and modifiers, and nothing in the answer said so. `calc` now prints `vs target X to health · Y to shields · Z to overguard (per pull, crit avg, after armour)`, the brief carries `shot X to health`, and the JSON adds `damagePerShotHealth/Shield/Overguard` (already on the API target object). | Soma Prime + Serration vs Bombard 150: 31.8 raw → **6.18 per pull on health**; `tests/cli.test.ts` pins both |
| A33 | **The board exists at boot** (beta review): the slots used to appear one at a time as mods were added, so a fresh page showed a single "+ add mod" button and a placeholder that read like a selected weapon. Now all 8 + Exilus (+ stance on melee) slots render empty from the first paint, dropping cannot fail for lack of a target, "drop outside" clears the slot instead of shrinking the grid, and the weapon field says "search a weapon…". | Screenshot of the empty board at 420 px; `agent-browser` checks: 9 slots for Soma Prime, 10 (with stance) for Nikana Prime, remove keeps the board |
| A32 | **A duplicate mod is rejected** (beta review): `--mod Serration --mod Serration` used to take 14 capacity and raise the DPS from 152.6 to 234.5, which the game cannot do. `resolveBuild` throws an `InputError('duplicate_mod')`; the CLI exits 2 with the usual JSON error, the API answers 400, and the UI refuses the second copy (clicking an equipped mod flashes its slot) and de-dupes an old shared link. | `tests/cli.test.ts` and `tests/server.test.ts`; browser checks: the second click adds nothing and the slot flashes |
| A31 | **13 enemies had no faction** (beta review): WFCD puts the weapon class in `type` ("Rifle", "Shotgun") for Lancer, Trooper, Crewman and Corrupted Lancer, so `FACTION_NAMES` returned null and they fell back to the neutral health curve: a level 80 Lancer read **9,635 hp instead of 24,791**. Faction now falls back to the `uniqueName` path. Same commit adds `healthClass` (Kuva Grineer, Corpus Amalgam, ...) for Damage 3.0. | `data/snapshot.json` has 0 enemies with a null faction; `tests/engine.test.ts` and the review's level-80 example agree with the wiki curves |
| A30 | **Damage 3.0 faction table** (beta review): Update 36 replaced health/armour types with faction health classes ("deprecated as of U36" in the module we already download). The engine was still using the Damage 2.0 matrix, so every element recommendation was wrong: against Grineer, Radiation was +75% and Corrosive nothing, the exact opposite of the current table. Modifiers are now parsed from `Types` (Grineer: Impact/Corrosive +50), every pool of an enemy takes its faction's table, and the obsolete `--armor-model` switch is gone. | Bombard 150: Radiation build 154 s → 497 s, Corrosive 548 s → 464 s; best Soma Prime build changes from the Viral one (11.94 s) to a Slash/status one (30.2 s); eval and in-game tests re-pinned |
| A29 | **CSS-only card frames (UI cleanup)**: removed the `/frame/` route, `FRAME_UPSTREAM`/`FRAME_ROOT` and the `data/frames` cache. Mod cards use a rarity-coloured border, rails and glow in CSS, so the UI no longer fetches frame art from a third party. | Desktop screenshot checked with a full Haalvu build; no `/frame/` requests, no broken cards |
| A28 | **Riven base values were near zero (found in the full refresh)**: the wiki's Riven_Mods table changed shape and the parser was reading the wrong cells, so every riven read like +0.02%. The refreshed table gives +165% Damage base; a real-snapshot test pins the order of magnitude. | Soma Prime riven `damage,multishot`: +179.7% / +98.0% (was ~+0.02%); `tests/riven.test.ts` uses the real snapshot |
| A27 | **Ability distance falloff (C2d)**: Discharge falls linearly to 50% at 20 m; `--ability-distance N` applies the factor to the components and reports it in the brief/JSON. | Discharge 0 m 82.76 per cast vs 20 m 41.38 (x0.50); tests pin the factor and the brief |
| A26 | **Spores Corrosive ramp (C1d)**: Spores applies ~1.5 Corrosive procs/s, caps at 10 stacks and reports 80% armour strip; its own damage uses the average strip over the window, and the note tells the agent to price the weapon with `--corrosive 10`. | Spores per cast 43.1 on a Bombard, `corrosiveStacks: 10`, `corrosiveArmorMultiplier: 0.2`; tests pin the stack count, strip and note |
| A25 | **AoE groups (C2c)**: `--targets N` on a weapon with a radial mode gives the primary the whole profile and each extra only the radial share at the same distance; `aoeDistance` is used for both. No chain or radial warns. | Kuva Bramma 5 targets: factor ~4.27 (81.7% radial), 69.4 → 296.4 dps; tests pin the factor and the warning |
| A24 | **Status types from the build (F7)**: `--status-types auto` counts the damage types the resolved build applies (Tau + Viral = 2), re-resolves `calc` once and iterates `search` until the count is self-consistent. The assumption is printed. | Haalvu + Galvanized Aptitude: 1 type 1,414 dps vs 2 inferred 2,043; search assumptions say `statusTypes inferred: 2`; tests pin both |
| A23 | **Thermal Sunder Heat mode (C1c)**: `--ability-mode heat` selects the Hold cast: 1,500 Heat at max rank with a guaranteed Heat proc, instead of the Cold base mode. | Heat mode 1,500 total + 562.9 status on a Bombard; Cold mode stays 6,000 over its duration; tests pin both |
| A22 | **Per-hit attenuation formula (B2b, first half)**: the wiki's Hemocyte/Archon formula `damage × MDPI / (damage × multishot + MDPI)` replaces the hard per-instance min, including the multishot term. | 1M hit on a 1M dummy: 1s → 3.97s under Archon (was 2.72s with a hard cap); a 2-pellet 500k case pins the multishot denominator |
| A21 | **Torid chain (C2b)**: the Incarnon beam chains to up to five nearby enemies at 75% per link; `--targets N` reports `multiTargetDps`/`multiTargetFactor` for the group, assuming the same target profile. Other weapons warn that multi-target is not modelled. | Torid form with 6 targets: factor 3.288, 53.2 → 174.8 dps; engine and CLI tests pin the factor and the warning |
| A20 | **Melee and secondary calibration (D3)**: the pinned battery already contained 8 melee and 5 secondary builds; the report now breaks the 35/35 down by category and `tests/calibration.test.ts` checks that slice offline with the same mode selection as the tool. | Report: primary 20/20 · melee 8/8 · secondary 5/5 · archgun 1/1 · sentinel 1/1; the test fails if any melee/secondary stat drifts |
| A19 | **Inferno split and Fireball Heat (C1b, first half)**: abilities can carry `damageComponents`; Inferno is 1,250 Impact + 1,250 Heat (its Heat proc now seeds from the Heat half), Fireball is 800 direct + 300 area Heat with a guaranteed Heat proc. | Inferno direct 1,562.5 on a Bombard (was 1,500 as one Impact block); Fireball 1,100 total + 112.9 status; components exposed in the ability JSON; tests pin both |
| A18 | **Tie-break without unmodelled drawbacks (F4)**: when a mod with a negative accuracy effect ties on damage, the search swaps it for an equal alternative that fits (Serration over Heavy Caliber). Real DPS is never traded; remaining penalties are named in the notes. | Haalvu meta search now returns Serration, not Heavy Caliber, at the same 896,105 dps; a search test pins it |
| A17 | **Conditional mods are named (F3)**: search builds carry `conditionalMods`, the brief says `conditional Galvanized Chamber, ...`, and the human output says which flag activates them. | A search with `--must "Galvanized Chamber"` lists it as conditional; tests pin the field and the brief |
| A16 | **Incarnon second hits and ability targets (C2, first half)**: the form's AoE/explosion is merged into the shot at the blast centre, with its own falloff under `--aoe-distance`; direct-only multipliers (Condition Overload, Galvanized Aptitude) are scaled by the direct share so they do not inflate the radial hit. Abilities accept `--targets N` (all at full damage inside the radius). | Braton form 50 → 100 total, 95 at 3 m; Ceramic Dagger + CO 3 statuses = direct 1,190 + explosion 350 = 1,540; Miasma 5 targets = 1,575 per cast; tests pin all three |
| A15 | **Mod coverage (D1)**: utility lines were being counted as unknown, so Bow had 2/6 partial mods and Melee 6/122. Parenthetical qualifiers, secondary-weapon buffs, range, Tennokai, block/damage-taken, slam pull and Shattering Impact's armour chip are now out of scope, not unknown; Split Flights' multishot is fully applied. | Bow 2/6 → **0/6**, Melee 6/122 → **1/122** (Strain Infection), weapon-relevant unknown lines 16 → 9 (98% fully modelled); `tests/coverage.test.ts` pins it |
| A14 | **Pinned calibration (D2)**: `tools/calibrate.ts` reads a local battery (`data/calibration-builds.json`, 35 public builds with weapon, mods, arcanes and the oracle block) instead of sampling a new set on every run. `calibrate:refresh` fetches and rewrites it; only builds whose weapon and mods resolve are kept, and the list API's page bug is deduplicated. The battery is **gitignored and not shipped**, so CI skips calibration and the tests skip when it is absent. | Two consecutive local runs produce the same report hash; 35/35; a fresh clone runs tests without it |
| A13 | **Shields in ability `castsToKill` (C3)**: a cast now removes shields first, with the shield type's damage modifiers and no armour; Toxin bypasses them. `castsToKill` sums Overguard, shield and health casts, and the target exposes `shield`, `shieldPerCast` and `bypassesShield`. | Avalanche at 200% vs a level 150 Corpus Tech: 22,668 shields at 3,000/cast = 8 casts, plus 50 for health = 58 (was 50); the test recomputes the phases independently |
| A12 | **Ability statuses (C1)**: Inferno's guaranteed Heat, Miasma's Viral (one stack, doubling health damage) and Shuriken's guaranteed Bleed are resolved against the target and folded into `perCast`/`castsToKill`. Targets expose `statusPerCast`, `statusProcs` and `viralStacks`; `--viral N` seeds existing stacks. | Miasma 150/s x 6 = 900 → 315 per cast after its own Viral and Bombard armour (was 157); Shuriken's Bleed is 1,577.1 True per proc; Inferno's Heat proc is 469 on a Bombard. Tests pin all three |
| A11 | **Damage attenuation (B2, caps)**: `--attenuation archon` applies MDPT 460,000, MDPS 935,000, 20% flat DR and 50% status DR; Eidolons get 200%/100% of max health automatically; `--mdpt/--mdps/--flat-dr/--status-dr` cover a known custom boss. Caps apply per instance and per second before the phase model; TTK is conservative because the exponential smoothing is not modelled. | Synthetic 1M hit on a 1M dummy: 1s → 3.97s under Archon with the later per-hit formula (2.72s with the earlier hard cap); Eidolon 5M hit on 1M health: 0.2s → 1s |
| A10 | **Overguard (B1)**: Eximus targets get the wiki's level-scaled Overguard (base 12, q = level - 1, curves blended 45-50) or an explicit `--overguard N`; it is a separate layer before shields/health, neutral to all types except Void (+50%), no armour, for weapons **and** ability casts. | Bombard 150 Eximus: 281,865 Overguard; Soma Prime + Serration 776s → 1,229s; Avalanche at 200% needs 94 casts to break it plus 180 for health = 274; tests pin the formula, the Void multiplier, the TTK and the ability casts |
| A9 | **Search efficacy (F1/F2/F5/F6)**: `search --arcane auto` tries every arcane whose slot fits and keeps the best (an explicit arcane still wins; a conditional arcane only wins if its condition is active); `calc` reports `capacityUsed/capacity`, `formaNeeded`, `fits` and the equipped arcane in text, brief and JSON; `--mod "A,B"` is the same as repeated `--mod`; Psychic Bolts is now a strip ability (80% at 100% strength, capped at 125%). | Haalvu auto: no arcane without stacks, Primary Merciless with `onKill=12`; calc Haalvu + Serration/Chamber = 15/60, 0F; Psychic Bolts at 125% = 100% strip; tests pin all four |
| A8 | **The text report showed the wrong armour**: with `--armor-strip 100` it printed the enemy's own pool (2,700) while the damage used 0. Found while pricing a Haalvu build for Nyx. Now prints `armor 0 (base 2,700)`. | Test pins the stripped line; brief/JSON were already correct |

Known loose ends from A1:

- ~~Ceramic Dagger fires **2 spectral daggers** per heavy attack~~ — fixed in A35.
- Flat EVO2 base damage: Okina's page says the spectral daggers *do* use it, Ceramic Dagger and
  Hate say they do not. The engine keeps flat Incarnon base damage on all three.

### B. Modelling that makes endgame answers false

| # | Gap | Why it matters |
|---|---|---|
| B2c | **Attenuation beyond the per-hit formula**: per-second exponential smoothing (lambda = 2/3), Lich/Sister cap values, Eidolon joints/invulnerability and Lich ranks | The per-hit formula is in; sustained TTK and real boss phases are still approximate, and the remaining inputs are not published |

### C. Pending modelling, by value

| # | Gap | State |
|---|---|---|
| B2c | Attenuation beyond the per-hit formula (see B) | Data-blocked |
| A1-L2 | **Flat EVO2 base damage**: Okina's page says the spectral daggers use it, Ceramic Dagger and Hate say they do not; the engine keeps it on all three | Needs one in-game reading to settle |

**A1-L2** is the only modelling item left that is not blocked; **B2c** stays data-blocked.

### D. Coverage and confidence

D1–D3 are done: 98% of weapon-relevant mods, a pinned offline battery and melee/secondary coverage.
In-game captures beyond Soma Prime remain a nice-to-have, not a gap.

The only remaining modelling item is **B2c**, deliberately not implemented because its inputs
are not published:

- the wiki gives the exponential decay constant (λ = 2/3) but not the equation that uses it, so
  the per-second cap is applied as a hard rate and the warning says TTK is conservative;
- `Adversary System` says Lich/Sister caps are proportional to max health but publishes no
  ratios, so `--mdpt/--mdps` is the supported way to use a known value;
- Eidolon joints/invulnerability phases and Lich ranks are fight mechanics, not arsenal data.

Closing B2c would mean inventing numbers; revisit only if a source appears.

Everything else is done: B1 (Overguard), B2's per-hit formula, C1's ability statuses and damage
split, C2's Incarnon second hits, ability targets, Torid chain and AoE groups, C3's shield phase,
D1–D3 (coverage, local pinned calibration, melee/secondary), the search friction F1–F7 and the
agent contract. Overguard's remaining gaps are deliberate: status DoT and Magnetic's
amplification are not credited to it.

### G. After the beta (not modelling debt)

- **Card artwork policy**: `/card/` and `/img/` still fetch wiki/WFCD art at runtime. Decide
  whether to keep the cache, use placeholders or ship original art (frames are already CSS-only).
- **In-game captures** for a melee combo and a secondary alt-fire; the external battery covers
  the arsenal stats, but a direct reading is the strongest check.
- **Beta feedback triage**: wrong numbers first, then friction; the issue template asks for the
  command, version and output.
- **B2c** only if a published equation or Lich/Sister table appears.

### H. Beta review: UI work deferred (2026-10-20)

The review's UI findings that are not done are parked here on purpose: engine and CLI contract
first. Nothing here is forgotten; U1 and U2 are what a player sees, and they should land
together with U3.

| # | Item | Where / why it is open |
|---|---|---|
| U1 | **Rank control**: two unlabelled sliders control the same value (the slot's `input.rank` and the card's `.mcard-rank`). Replace with a labelled numeric box: drag to change, click to type, ±1 buttons, clamped to 0..maxRank. | `renderSlots()` and `modCardMarkup()` in `src/web/app.js` |
| U2 | **Visible breakdown** in the web UI: raw → class modifier → armour DR → effective per type → crit/multishot → burst/sustained → TTK, with the unmodded value next to the modified one. The engine already returns `raw`, `healthMultiplier` and `toHealth` per type; the UI prints the table without the steps. | `renderResults()`; the CLI half (effective per shot) is A34 |
| U3 | **The target's health class, not the pool names**: the target chips still say "Alloy Armor + Cloned Flesh", which no longer mean anything. Show `healthClass` (Grineer, Orokin, ...) and let the player pick the faction. | `result.target` / `pools` chips in the UI |
| U4 | **Slot cards hide the mod's stats** when the mod has artwork: `.mod-desc` is skipped when `info.card` is set, so only the headline number shows. The reviewer called this out as "Sierra shows no stats" (no mod by that name exists in the snapshot; likely Serration or a typo). | `renderSlots()` |
| U5 | **Abilities and Compare**: the reviewer would drop both. We keep them, frozen: no new abilities or comparison features until the weapon core is settled. | Decided, no action |

Still open from the review outside the UI:

- **One in-game capture** to confirm Damage 3.0 with a live number: Soma Prime + Serration +
  Stormbringer vs a level 150 Bombard should show **18** on a crit (Damage 2.0 said 19). The
  beta tester can do this; it is the only way to turn the wiki table into evidence.
- **"Sierra"**: no such mod in WFCD or the wiki snapshot. Ask for the exact name before
  treating it as a data gap; see U4 for the real behaviour behind the complaint.

### I. Candidate features from the beta review (not committed)

The reviewer's own list of what a calculator like this should do. None of these is planned
yet: each needs its own plan, data source and tests, and the weapon core comes first. Written
down so the "what next" question has a starting point.

| Candidate | What it needs |
|---|---|
| **Heat inherit** | Track the heat proc seed from the source weapon and every later heat proc inheriting it; needs the proc-snapshot rules from the wiki |
| **Xata's Whisper explosive interaction** | The Void hit on Blast detonations; the extra hit on the weapon's own hits is modelled |
| **Nova's Molecular Prime (4th)** | The "unattributed damage" mechanic, which is a separate pipeline from weapon damage |
| **Riven tiers and re-roll combinations** | Tier grading (A–F) and the distribution of stat combinations per roll; the calculator takes manual riven stats today |

### E. Out of scope, decided

Stance slot is not searched; conditional mods are off by default (`--stacks`); rivens take manual
stats with no weights or rerolls; companions, Archwing and Necramech are not supported.

### F. Search friction found in real use (2026-10-19)

Measured: a search is ~55 ms for 550-780 builds and `--budget` does not bind. The issue is not
CPU; it is what the search does and does not consider, and what the answer fails to say.

| # | Friction | Evidence / why it matters |
|---|---|---|
| F1 | **Arcanes are outside the search and invisible in the output.** `search` optimises mods only; the arcane is a manual `--arcane`, and neither the brief nor the search assumptions echo it. | Haalvu, same mods, Bombard 150: **325k dps without an arcane vs 896k with Primary Merciless at 12 stacks**. A "best build" answer can silently omit a 3x multiplier. Fix: `--arcane auto` (try the arcanes whose slot fits) + report the chosen arcane in `assumptions`. |
| F2 | **`calc` does not report capacity or Forma.** Only `search` does; the UI computes it client-side. | Judging an existing build without knowing whether it fits (59/60, 3F) is half an answer. Export the search's capacity calculation and print `capacityUsed/capacity`, `formaNeeded` and `fits` in `calc` text/JSON. |
| F3 | **Conditional mods are not identified.** Search says `Conditions: onKill=12, statusTypes=2` but not that Galvanized Chamber/Aptitude are the mods whose value depends on it. | The agent cannot tell the player what has to be true, and `--stacks` enables several effects at once. Add a per-build `conditionalMods` list (and `inactiveConditions` already exists in `calc`). |
| F4 | **Tie-break ignores unmodelled drawbacks.** Heavy Caliber (+165% damage, -55% accuracy) ties with Serration because accuracy is not priced, and the search can pick either. | The Haalvu answer initially came out with Heavy Caliber. Prefer mods with fewer unsupported lines, or add `--prefer`/`--exclude` to the recommendation. |
| F5 | **`--mod` does not accept a comma list.** `search --must "A,B"` splits, `calc --mod "A,B"` treats it as one name. | We hit it twice in one session. No mod name in the snapshot contains a comma, so splitting is safe. |
| F6 | **Nyx's Psychic Bolts is not a strip ability in the data.** The curated strip list has Avalanche, Terrify, Seeking Shuriken and Polarize only. | The user had to pass `--armor-strip 100`; `--strip-from "Psychic Bolts"` fails. Add the known 100% strips (Psychic Bolts, Fusion Strike...) to the curated list. |
| F7 | **`--status-types` is a global manual assumption.** Galvanized Aptitude's damage scales with it; the build itself applies Viral + Tau (2), but the caller must know and pass it. | A self-consistent search could infer the status types from the build's own damage profile (and known external procs) instead of a flag. Careful: this is circular with the optimiser, so measure before changing. |

F1–F7 are **done** (A9, A17, A18, A24).


---

## 5. Code map

```
src/engine/build.ts     resolves weapon + mods + buffs -> modified stats
src/engine/damage.ts    damage by type, armour, TTK, DoT, totalDps against the target
src/engine/enemy.ts     level scaling (health, shield, armour, Overguard), armour model
src/engine/dot.ts       status ticks, effectiveArmor (the strip lives here)
src/engine/buffs.ts     19 warframe buffs applied to the weapon
src/engine/ability.ts   ability damage, own ticks, strip
src/engine/strip.ts     squad/weapon/ability armour strip -> one additive debuff
src/engine/search.ts    build search (greedy + local search + Incarnon)
src/engine/riven.ts     rivens
src/request.ts          JSON request -> Build (HTTP API and batch share it)
src/mods/parse.ts       mod effect parser (97% of the relevant lines)
src/data.ts             snapshot loading, modsForWeapon
src/cli.ts              every command, all with --json
src/server.ts           web + JSON API
tools/sources.ts        the single list of upstream sources (fetch + sync share it)
tools/build-data.ts     WFCD + wiki -> data/snapshot.json
tools/fetch*.ts         downloads (fetch, abilities, damage abilities, Incarnon, sets)
tools/sync.ts           change detection, refresh, validate, calibrate, log
tools/calibrate.ts      public build oracle on a local battery
data/calibration-builds.json  local, gitignored battery (calibrate:refresh)
tools/agent-eval.ts     pinned agent questions (npm run eval, CI)
skills/wfcalc/          agent operating manual (SKILL.md)
docs/agent.md           contract for an agent
```

Useful commands: `wfcalc abilities`, `wfcalc ability <name> --strength N --enemy X --level N`,
`wfcalc search <weapon> [--strip-from Avalanche --strength 200]`, `wfcalc calc <weapon> --mod ...
[--cp N] [--shattering-impact N] [--armor-strip N]`, `wfcalc incarnon <weapon>`.

---

## 6. How to resume

```sh
cd wfcalc
git log --oneline | head -5      # the top commit
npm test                          # 155 tests
npm run eval                      # 10 pinned agent cases
node tools/validate.ts            # 0 violations
node tools/calibrate.ts           # 35/35 local battery, after calibrate:refresh
./tools/dev-server.sh 7801        # only if the web UI is needed
```

Then pick the first item of section B, plan it by reading the code and the real data, and follow
the method in section 2.
