# JSON API

`wfcalc serve` exposes a small HTTP API on `http://127.0.0.1:7777` (loopback only by
default). It is meant for the web UI and for programs that speak HTTP; **an AI agent should use
the CLI**, which is cheaper per question (`--brief`, `--brief=answer`, `wfcalc batch`) and has
no schema round-trip. Same inputs and engine either way.

In every request body, `null`, `""` and a missing field mean "not set". Yes/no fields take `true`/`false`, also
as text or `1`/`0`. A number that is not one, or a value outside a field's fixed list, is refused with 400
`invalid_argument` and the field's name.

## `GET /api/weapons`

```json
[{ "name": "Stahlta", "category": "primary", "type": "Rifle", "masteryRank": 10, "fireModes": ["Alt-Fire"] }]
```

`fireModes`: the attacks besides the arsenal profile that `bestMode` tries (empty for melee and
one-attack weapons).

## `GET /api/enemies`

```json
[{ "name": "Bombard", "faction": "grineer", "healthClass": "Grineer", "health": 300, "shield": 0, "armor": 500 }]
```

`faction` picks the level curves, weak points and faction damage mods; `healthClass` picks the
damage-type multipliers. Sub-factions share the parent's `faction` (Kuva Grineer: `grineer`;
Update 45's Fornax Drowners: `sentient`, Sump Dazannah: `anarchs`). A stand-in for a faction
with no unit data yet also has `proxyOf`, the real enemy whose stats it borrows; `/api/calc`
against one carries a warning saying so.

## `GET /api/mods?weapon=Kuva%20Bramma`

Mods that fit the weapon, with max rank, polarity and description.

```json
[{ "name": "Serration", "maxRank": 10, "polarity": "madurai", "description": "+165% Damage",
   "partial": false, "baseDrain": 4, "rarity": "Uncommon", "set": null }]
```

`partial: true` means the calculator only understood part of the mod's effects; the
damage result is a lower bound.

## `GET /api/incarnons?weapon=Torid`

```json
[{ "tier": "EVO2", "name": "Final Fusillade",
   "effects": [{ "target": "baseDamage", "value": 51, "flat": true }],
   "text": ["Increase Base Damage by +51."] }]
```

## `GET /api/buffs`

```json
[{ "id": "roar", "ability": "Roar", "frame": "Rhino", "augments": false }]
```

## `GET /api/arcanes?weapon=Torid`

Weapon arcanes whose slot fits the weapon, with max rank and description.

## `GET /api/abilities`

Every damage-dealing or armour-stripping ability in the snapshot, for pickers and agents that
need to know what `stripFrom` accepts.

```json
[{ "ability": "Miasma", "frame": "Saryn", "damageType": "viral", "baseDamage": 150,
   "perSecond": true, "durationSeconds": 6, "radius": 20, "armorStrip": null },
 { "ability": "Avalanche", "frame": "Frost", "damageType": "cold", "baseDamage": 1500,
   "perSecond": false, "durationSeconds": 8, "radius": 15,
   "armorStrip": { "mode": "percent", "value": 60 } }]
```

## `GET /api/ability?name=Miasma&strength=200&enemy=Bombard&level=150`

One damage-dealing ability, resolved through the same target maths weapons use: faction
health-class modifier (Damage 3.0), armour reduction and a minimum of 1 per damage type.

```json
{
  "frame": "Saryn", "ability": "Miasma", "mode": null, "damageType": "viral",
  "baseDamage": 150, "strength": 200, "scaledDamage": 300,
  "perSecond": true, "durationSeconds": 6, "totalDamage": 1800,
  "armorStrip": null, "shieldStrip": null,
  "target": { "enemy": "Bombard", "level": 150, "healthMultiplier": 1,
              "armorReduction": 0.9, "perCast": 180, "directPerCast": 180,
              "statusPerCast": 0, "viralStacks": 1, "corrosiveStacks": 0, "corrosiveArmorMultiplier": 1,
              "targets": 1, "totalPerCast": 180,
              "statusProcs": [{ "type": "viral", "stacks": 1, "damageType": "viral", "total": 0 }],
              "shield": 0, "shieldPerCast": 0, "bypassesShield": false,
              "overguard": 0, "overguardPerCast": 0, "castsToKill": 659 },
  "notes": ["Ability damage is flat: it does not crit, use multi..."]
}
```

Parameters: `name` (required), `strength` (percent, default 100), `enemy`, `level`,
`eximus` (`1`/`true`), `overguard`
(an explicit amount), `viral` (Viral stacks already on the target; Miasma also applies its
own), `targets` (enemies hit by one cast, all at full damage; they share the projectiles of Shuriken,
Null Star and Grasp of Lohk), `mode` (Thermal Sunder's `heat`, `helminth` and `helminth-heat`, Miasma's
`spores`, Inferno's `full-heat`), `distance` (Discharge's falloff, Rhino Stomp's first hit), `mutation`
(Nidus's stacks, for Virulence), `shards` (`emerald:abilityDamage:tau,violet:abilityDamage`) and
`targetStatus` (`corrosive`, `electricity`, `radiation`: what the target has before the cast, for those
shards). `totalDamage` is every hit and tick of one cast on one target, `scaledDamage` the first hit or
second; the `notes` say what is counted. `shieldStrip` is the share of the shields Psychic Bolts removes.
 `target.castsToKill` includes the casts needed to break Overguard;
`target.overguard` and `target.overguardPerCast` are reported separately. `perCast` is damage
to health: direct plus the guaranteed statuses (`statusPerCast`); `statusProcs` lists them and
`viralStacks` the Viral stacks in effect. `shield`/`shieldPerCast` are the shield phase (Toxin
sets `bypassesShield`), and `castsToKill` is the sum of the Overguard, shield and health
phases. An unknown name is a 404 with
`{ "error": "..." }`.

## `POST /api/search`

Finds the best eight-slot build for a target. Same options as the CLI's `wfcalc search`.

```json
{
  "weapon": "Soma Prime",
  "objective": "dps",
  "enemy": "Bombard",
  "level": 150,
  "capacity": 60,
  "maxForma": 2,
  "mustInclude": ["Serration"],
  "exclude": ["Heavy Caliber"],
  "limit": 3,
  "budget": 12000,
  "chooseIncarnon": false,
  "chooseArcane": false,
  "eximus": false,
  "overguard": null,
  "attenuation": "archon",
  "base": { "arcanes": [{ "name": "Primary Merciless" }], "conditions": { "onKill": 12 } }
}
```

- `objective`: `ttk` (default) minimises time to kill; `dps` maximises damage on the target; `kpm` maximises kills per minute against a stream of these targets, the next one shot as soon as the last dies (reloads between kills count). `group` minimises the time to clear 5 enemies in range of each other, with Electricity, Gas and Blast spreading to the others.
- `objective: "mission"` ("Mission sim (in-game)") ranks builds by the 100 m x 100 m room (docs/formulas.md, Room): the player starts in the centre (and stays there with `missionMove: off`, or walks, dashes or teleports to the targets, see `missionMove`), `missionCount` enemies stand on seeded spots, the nearest one is shot first, for 60 s. `group` and the other objectives keep ranking the weapon alone and are unchanged.
  - `missionCount` (default 50, whole number 1 to 500); `missionRespawn` (seconds until a killed enemy is replaced, default 3; `null` = no respawns, then builds are ranked by the mean over the layouts of their clear rate, `count x 60 / clear time`); `missionSeed` (whole number 0 or more, default 1); `missionMove` (`auto` default, `on` or `off`: whether the player walks, dashes or teleports to the targets, with the build's warframe sprint speed and movement abilities; `auto` moves with melee and short-reach weapons and stands with guns; anything else is refused; `hit.mission` and the mission rows then carry `moving`, `moved`, `travelSeconds` and `casts`, see docs/formulas.md, Room movement). The defaults come from #271 (community spawn cap of about 30 to 50 live enemies, respawn delay still to be timed in the game). The score is the mean of 8 layouts (seeds `missionSeed` to `missionSeed + 7`). Values must be numbers: bad ones (a boolean, a list, a count of 0 or 501) are refused with 400 `invalid_argument` before any scoring, whatever the objective. Accepted by `/api/search`, `/api/bruteforce`, `/api/part-search` and `/api/calc`; the GPU routes (`/api/bruteforce/gpu-model`, `gpu-finish`) and the riven picker refuse `mission` (400 `invalid_argument`).
  - The fights are priced over at least 10 kills in a row (`kills` below 10 is raised to 10 for the mission, in `/api/calc` and `calc` too, where only the room is priced over the 10 kills and every other number of the reply keeps the `kills` asked for: one kill would start every fight of the room from a fresh magazine).
  - Rows of search, brute force and part search then carry `mission: { killsPerMinute, kills, clearTime, cleared, spreadKills, outOfReach }` (means over the layouts; `clearTime` is null unless every layout cleared the room) and `missionScore` (what the builds are ranked by: the rate with a 1e-4 idle nudge; a layout without a kill counts as its progress on the first one, 0 when nobody is in reach). A build without a kill in any layout has a score below every build with one, its progress on the first kill over twice the number of layouts, and its `mission` then has `noKill`, a line saying so with how far it got, and `progress`, the share of the first kill dealt (0 to under 1, mean over the layouts). `missionScore` is null only when the build damages nobody in any layout (out of reach, or no damage). `/api/bruteforce` leaves such builds out; when that leaves none, `noScore` (also in `notes`) says why. Rows of the other objectives have neither field. `killsPerMinute` of the row stays the single-target rate against a stream of these targets.
  - `/api/calc` with any of the three fields adds `target.mission`: the room's full result (`killsPerMinute`, `kills`, `clearTime`, `cleared`, `spreadKills`, `outOfReach`, `score`, `count`, `respawn`, `seed`, `layouts`, ..., and `noKill` for a room without a kill). Without them there is no `target.mission` and no room is run.
  - Not on the GPU yet: the pre-filter's single-target proxy can miss the mission's winner (part F, #267). The CPU brute force is exact; its default budget is long for the mission (1 to 9 ms per evaluation), so size it with `maxEvaluations` or `pool`.
- `kills` (default 10, at most 100): the time to kill is the mean over a run of this many identical targets shot one after the other. The magazine and the reload carry over from one kill to the next, statuses start fresh on each. One kill alone jumps by a whole reload whenever it lands at a magazine's end (the reload cliff); over a run that is a tenth of it. `1` gives the single kill. Applies to `/api/calc`, `/api/search`, `/api/bruteforce`, `/api/part-search` and `/api/riven-picker`; `timeToKill`, `shotsToKill` and `killsPerMinute` are then per kill over the run.
- `mustInclude` / `exclude` are mod names; a comma-separated string is also accepted.
- `maxForma: null` means "as many as needed" (that is the default when omitted).
- `chooseIncarnon` lets the search pick evolution perks; it is off by default.
- `bestMode` (default false): with no `base.mode`, search once per attack (`fireModes` of
  `GET /api/weapons`) and keep the best; the result's `mode` names the winner (`null`: the arsenal
  profile) and its first note lists what was tried. `/api/bruteforce` (single enemy; an all-rounder
  keeps one attack) and `/api/riven-picker` take it too. Off by default: per-attack charge times and
  burst delays are not modelled, so charged and burst modes can score too high.
- `chooseArcane` (or `"arcane": "auto"`) tries every arcane whose slot fits and keeps the best
  build. An explicit arcane in `base.arcanes` wins over `auto`.
- `eximus` adds the wiki's level-scaled Overguard to the target; `overguard` sets an explicit
  amount instead. Nox and Scaldra Dedicant always have Overguard; `"overguard": 0` switches it off (left out or `null` keeps it). The search scores the time to remove it plus shields and health.
- `attenuation` applies the same boss caps as `/api/calc`; the result echoes the resolved
  profile in `attenuation` and its assumptions.
- `base` fixes everything the search does not choose (arcanes, buffs, frame, riven, debuffs,
  the armour strip, conditions, mode, combo). The top level is accepted as well, so the
  `/api/calc` body shape works when `base` is omitted.

Response (abridged):

```json
{
  "weapon": "Soma Prime", "objective": "dps", "enemy": "Bombard", "level": 150,
  "capacity": 60, "evaluated": 787, "elapsedMs": 56, "overguard": 0, "attenuation": null,
  "builds": [{
    "mods": [{ "name": "Split Chamber", "rank": 5, "drain": 5, "polarity": "madurai" }],
    "capacityUsed": 60, "capacity": 60, "formaNeeded": 2,
    "burstDps": 20000, "sustainedDps": 15000, "totalDps": 17000,
    "timeToKill": 6.9, "shotsToKill": 12,
    "arcanes": [{ "name": "Primary Merciless", "rank": 5 }],
    "conditionalMods": ["Galvanized Chamber", "Galvanized Aptitude"],
    "incarnon": ["EVO2:0"], "incarnonNames": ["EVO2 Final Fusillade"]
  }],
  "assumptions": ["Melee combo assumed at 12x (220 hits)"],
  "notes": []
}
```

## `GET /api/modular` and `GET /api/weapon?name=...`

Modular part names per kind, in weapon-name order. Combinations are weapons named
`"Balla / Kroostra / Vargeet Jai II"`; they are not in `/api/weapons` (about 3,300), so
`/api/weapon` answers for one of them (same fields, plus `modular: { kind, parts }`).

```json
{ "zaw": [["Balla", "..."], ["Jayap", "..."], ["Ekwana II Jai", "..."]],
  "kitgun-primary": [...], "kitgun-secondary": [...], "amp": [["Cantic Prism", "..."], [...], ["Clapkra Brace", "..."]] }
```

## `POST /api/part-search`

Best part combination of a modular kind. Same body as `/api/search` without `weapon`, plus `kind`
(`zaw`, `kitgun-primary`, `kitgun-secondary`, `amp`), `parts` (allowed parts per position, the ones
the player owns; `null` or missing = all) and `top` (combinations searched in full, default 5).
Every combination is scored with the mods its first part's best combination wants; the best `top`
get a search of their own (`chooseArcane` included). Amps: the scaffold is picked by its alt-fire.

```json
{ "kind": "zaw", "objective": "ttk", "enemy": "Bombard", "level": 150, "combinations": 1760, "elapsedMs": 4400,
  "results": [{ "weapon": "Plague Keewar / Peye / Ekwana II Jai", "parts": ["Plague Keewar", "Peye", "Ekwana II Jai"],
                "build": { "...": "a /api/search build" } }] }
```

## `POST /api/bruteforce`

Exhaustive build search: every feasible mod combination, scored against one target. Same body as
`/api/search` for the target and build inputs (`enemy`, `level`, `eximus`, `overguard`,
`attenuation`, `capacity`, `maxForma`, `exclude`, and `base` or top-level buffs, Incarnon,
arcanes, riven), plus:

| Field | Meaning |
|---|---|
| `steelPath` | `true`: target health and shields x2.5 (`level` is the actual enemy level) |
| `requireStatus` | damage types every build must carry, e.g. `["blast"]`; others are dropped |
| `fixed` | Mods always equipped: `["Serration", {"name": "Hunter Munitions", "rank": 3}]` |
| `maxEvaluations` | Combination budget that sizes the shortlist (default 2,000,000); builds that beat every plain seed may add mods past it |
| `pool` | A shortlist of this many candidate mods (never fewer than the seed builds' mods); nothing is added past it |
| `limit` | Builds to return (default 5) |
| `factionMods` | `true`: also search faction mods (Bane, Cleanse, Expel). Off by default; `/api/search` takes it too |
| `enemies` | All-rounder: one build for several enemies, names or `{ "enemy", "level", "steelPath", "weight", "best" }` (level and Steel Path default to the body's). Each enemy's score is divided by the best any build reaches there, found first by a single-enemy brute force per enemy unless `best` (`{ "ranking", "final" }`, from a single-enemy answer's `best`) is given |
| `allRounder` | `true` without `enemies`: the default set, see `GET /api/bruteforce/all-rounder` |
| `weights` / `aggregate` | One weight per enemy (default 1); `"mean"` (default) or `"max"`: minimise the weighted mean or the worst of the ratios |
| `chooseArcane` | With `enemies`: each enemy's own brute force also chooses the arcanes (its best is then the best with any arcanes); the arcane sets that won on most enemies (at most 3) get one all-rounder brute force each, and the best of those is returned |
| `riven` / `rivenRuns` / `rivenRounds` | `"search"`: choose the riven with the mods (#367). The plain brute force runs first and its builds stay in the race (never worse); every riven effect group the weapon can roll (+2, +2 -1, +3 and +3 -1 at perfect rolls, rank 8; see docs/formulas.md section 9) is scored in its winner, and two shortlists of `rivenRuns` (default 8, at most 64; a riven with a base element counts twice, first and last in the elemental order) each get a brute force with that riven fixed, each with an equal share of `maxEvaluations`: the best +3 -1 rivens with the negative at its largest roll, then the best of every layout with the negative at its better roll (a riven in both runs once). When a round finds a better build, the next one scores every riven in that build and runs the best that have not run yet, at most `rivenRounds` rounds (default 2, at most 10). A run leaves out builds that cannot enter the best `limit` of the runs before it. The answer adds `rivenSearch` (`groups`, `preScoreMs`, `runs`: each riven's `stats`, `malus` (absent without a negative), `layout` (`"+2 -1"`), `values` (every stat as its card prints it, to use as a build's `riven.values`), `lines`, `equivalent`, `examples`, `score`: null when no build of the run could enter, `round`), and a build with a searched riven carries `rivenPick` |
| `rivenExclude` / `rivenExcludeMalus` | Riven stat ids no riven may carry as a positive / as its negative (#351 point 5), e.g. `["status-duration"]`; `/api/riven-picker` takes them too, and its `picks` have the same `layout` and `values`. An unknown id is 400 `invalid_argument`; the answer's assumptions name the stats left out |

```json
{"weapon": "Soma Prime", "enemy": "Heavy Gunner", "level": 200, "steelPath": true,
 "fixed": ["Serration"], "buffs": ["roar"], "abilityStrength": 150}
```

The answer carries `builds` (best first, each mod flagged `fixed` or not), `exhaustive` (true when
every candidate mod was enumerated, false when a shortlist was), `candidates`, `leftOut`,
`combinations`, `evaluated`, `givenUp` (of `evaluated`: builds dropped part-way through their run of kills, proven too slow
to be kept; varies a little with thread timing), `plannedCombinations` (the tree's size; it can exceed `budget`), `budget`
(`maxEvaluations`, null with `allCombinations` or `pool`), `workers`, and the scaled target (`health`, `shield`, `armor`).
A single-enemy answer also carries `best` (`{ ranking, final }`): what an all-rounder measures that
enemy by. An all-rounder answer carries `set` (`aggregate`, and per enemy its level, weight, pools
and `best`), and each build `enemies` (time to kill and `ratio`, best over this build: 1 is as good
as the best build there) and `aggregateRatio`; the build's own fields are the first enemy's.

`GET /api/bruteforce/all-rounder` lists the default set. The GPU path (`/api/bruteforce/gpu-model`,
then `/api/bruteforce/gpu-finish` with the GPU's shortlist) runs once per enemy; the Find tab then
sends the union of the shortlists with each enemy's `best` to `gpu-finish` for the whole set.
Its `gpu.margin` (`setMargin`, `src/web/gpu-search.js`) says how far the shortlists reach: from 1.001 on, no build outside
them can be the set's best by the reduced model, and the result's note says so.
The finish request may be up to 24 MB (every other route: 1 MB).
`steelPath` is also accepted by `/api/calc` and `/api/search`.

## `POST /api/calc`

```json
{
  "weapon": "Kuva Bramma",
  "arcanes": [{ "name": "Primary Merciless", "rank": 5 }],
  "buffs": ["roar", "toxic-lash"],
  "abilityStrength": 284,
  "frameMods": [{ "name": "Intensify" }],
  "frame": "Rhino",
  "warframeArcanes": ["Arcane Avenger"],
  "riven": { "stats": ["damage", "multishot"], "malus": "zoom", "roll": 1.05, "rank": 8 },
  "debuffs": { "viralStacks": 10, "corrosiveStacks": 4 },
  "incarnon": ["EVO2:0", "EVO4:1"],
  "comboHits": 220,
  "aoeDistance": 4,
  "corrosiveProjections": 2,
  "armorStripPercent": 30,
  "stripFrom": "Avalanche",
  "shatteringImpactHits": 20,
  "elementBonus": { "type": "heat", "value": 0.6 },
  "heavyAttack": false,
  "targets": 1,
  "eximus": false,
  "overguard": null,
  "attenuation": "archon",
  "mods": [{ "name": "Serration" }, { "name": "Vital Sense", "rank": 3 }],
  "enemy": "Bombard",
  "level": 150,
  "mode": "Alt-Fire",
  "headshot": false,
  "conditions": { "onKill": 5, "aiming": true, "statusTypes": 3 }
}
```

- `mods`: order matters — it is the slot order the game uses for elemental combination.
- `rank` is optional; omitted means max rank.
- `mode` is optional; omitted means the arsenal stat block. An attack includes the explosions it
  sets off (Stahlta's `Alt-Fire` is its projectile plus `Alt-Fire AoE`); a part name alone still
  resolves to that part.
- `arcanes`: weapon arcanes; the slot must match the weapon category.
- `buffs`: registry ids from `GET /api/buffs`; `abilityStrength` is a percentage (100 = unmodded).
- Exalted weapons (Exalted Blade, Regulators, Artemis Bow...; `exalted` in `GET /api/weapons` names
  the frame and its augments) scale with `abilityStrength`. The frame's augments go in `augments`
  (`[{ "name": "Chromatic Blade", "rank": 3 }]`), not `frameMods`, which replace `abilityStrength` with
  their own total. `chromaticElement` (`heat`, `cold`, `electricity`, `toxin`; default `heat`) is
  Chromatic Blade's element. They take the arcanes of their type (wiki `Exalted_Weapon`, Update 38.5) but no
  riven. Refused with a warning, as in the game: Akimbo Slip Shot on all of them, Melee Crescendo on Whipclaw,
  Shattered Lash and Landslide Fists, Melee Animosity on those three and Shadow Clones. The Arquebex has no arcane slot.
- `riven` is resolved against the weapon's own disposition; `roll` (0.9-1.1) and `rank` (0-8) are optional.
- `incarnon` picks evolution tiers (`"EVO2:0"` = first option of tier EVO2, or `"EVO2:Name"`; see
  `GET /api/incarnons`). Perks also work untransformed; add `"form"` to switch to the transformed
  profile (alone: the form with no perks). `form` (`"normal"` or `"incarnon"`) does the same as on the
  search endpoints and overrides `"form"` in `incarnon`; without it the `incarnon` list decides.
- `elementBonus` is the Kuva/Tenet bonus (`value` as a fraction or a percentage).
- `conditions.covenantDamage` feeds Harrow's Covenant (damage prevented).
- `resupplyElement` is the element of Resupply's extra hit (the `resupply` buff): `heat` (default), `cold`, `electricity`,
  `toxin`, `blast`, `radiation`, `gas`, `magnetic`, `viral` or `corrosive`.
- `eximus` adds the level-scaled Eximus Overguard; `overguard` sets an explicit amount instead, `0` also switches off what a Nox or Scaldra Dedicant always has.
- `targets` reports a group: abilities hit N enemies at full damage; Torid's Incarnon chains to
  N targets in total (75% per link); an AoE weapon gives the extras only the radial share. A
  weapon with neither warns.
- `attenuation` applies boss caps (`"archon"`, `"eidolon"`, `"none"`) or a custom object
  `{ "id": "custom", "mdpi": 460000, "mdps": 935000, "flatDr": 0.2, "statusDr": 0.5 }`.
  `mdpt`/`mdps`/`flatDr`/`statusDr` at the top level (`flatDr`/`statusDr` in percent) change the
  named profile, or make a custom one on their own. Eidolons apply theirs automatically.
- `aoeDistance` (metres) applies the weapon's own AoE falloff; omitted means blast centre.
- `comboHits` drives the melee combo multiplier; `heavyAttack` fires a heavy attack: the weapon's heavy attack damage (wiki HeavyAttack) x the combo multiplier, at the wind-up rate (docs/formulas.md, section 7).
- `frame` is optional: it validates Helminth availability of the requested buffs and gives another frame's Roar, Eclipse,
  Warcry and Nourish their lower Helminth value (without `frame`: the full value and a warning). When it names a
  known Warframe the response also carries `frameStats` (see below); an unknown name adds a warning.
  `frameStats`: sprint speed in m/s (7.5 x the frame's Sprint Speed stat x (1 + the Sprint Speed bonuses of
  `frameMods`, the weapon's mods and `warframeArcanes`)), acceleration, Ability Range/Duration/Efficiency as
  multipliers (1 with none; Efficiency is not capped) and `energyMax` (rank 30 energy x (1 + Energy Max
  bonuses)). PvP-only (Conclave) mods and Archwing/Necramech mods are not counted. None of it changes the
  weapon numbers.
- `warframeArcanes` apply to the weapon and to Ability Strength (Molt Augmented).
- `debuffs` are status stacks kept up on the target: Viral amplifies health damage, Corrosive strips armour.
- `corrosiveProjections` (0-4, 18% each), `armorStripPercent` (0-100), `stripFrom` (an ability
  name from `GET /api/abilities`) and `shatteringImpactHits` (6 base armour each) are resolved
  server-side into `debuffs.armorStrip` / `armorStripFlat` / `armorStripBaseFlat`. Percentage
  strips add up: Terrify at 60% plus one Corrosive Projection leaves 22% of the armour, not 33%.
  They count from the full armour; Polarize's points come off on top.
  `stripFrom` uses `abilityStrength` for its scaling.
- `conditions` toggles conditional mods: `onKill` (stacks; over a run of `kills` above 1, the stacks
  the first kill starts with: the run earns more, see formulas.md section 16), `onMeleeKill`, `onWeakPointHit`,
  `onWeakPointKill`, `onReload`, `aiming`, `sliding` (or aim gliding), `holstered`, `enemyLifted` (Enduring Affliction),
  `wallLatched` (Proton Snap), `statusTypes` (count).

Response (abridged; `frameStats` appears only when `frame` names a known Warframe):

```json
{
  "weapon": { "name": "Kuva Bramma", "type": "Bow", "modClasses": ["Rifle", "Bow"],
              "mode": null, "modes": ["Charged Shot", "Cluster Bomb Contact"] },
  "damage": { "impact": 495.55, "blast": 7117.37 },
  "projectileTotal": 7612.92,
  "averageShotDamage": 32791.1,
  "damagePerShotHealth": 612.4, "damagePerShotShield": 0, "damagePerShotOverguard": 32791.1,
  "critChance": 0.35, "critMultiplier": 4.62, "statusChance": 0.21,
  "multishot": 1.9, "fireRate": 0.667,
  "burstDps": 21860.8, "sustainedDps": 15614.8,
  "capacityUsed": 59, "capacity": 60, "formaNeeded": 3, "fits": true,
  "frameStats": { "frame": "Rhino", "sprintSpeed": 0.95, "metersPerSecond": 7.125, "acceleration": 12,
                  "abilityRange": 1, "abilityDuration": 1, "abilityEfficiency": 1,
                  "energyMax": 150, "warnings": [] },
  "arcanes": [{ "name": "Primary Merciless", "rank": 5 }],
  "elements": [{ "type": "blast", "share": 0.935 }],
  "overguard": 0, "overguardDps": 0, "attenuation": null,
  "multiTargetDps": null, "multiTargetFactor": 1, "groupTimeToKill": null,
  "capacityUsed": 59, "capacity": 60, "formaNeeded": 3, "fits": true, "arcanes": [],
  "target": {
    "name": "Bombard", "level": 150, "health": 118480.2, "armor": 2700,
    "breakdown": [{ "type": "blast", "raw": 7117.37, "healthMultiplier": 0.1,
                    "toHealth": 711.74, "procShare": 0.935 }],
    "shotsToKill": 27.4, "timeToKill": 57.51,
    "dot": [{ "type": "slash", "procsPerSecond": 0.13, "tickDamage": 952, "ticks": 6, "dps": 760 }],
    "totalDps": 6360,
    "critVariance": { "pellets": 22, "expectedCrits": 3.96, "atLeastOneCrit": 0.987 }
  },
  "warnings": [],
  "unsupportedMods": [],
  "modsThatDoNotFit": [],
  "inactiveConditions": ["..."]
}
```

A mod the weapon cannot take (a rifle mod on a shotgun) is left out of every number, gets a
warning and is listed in `modsThatDoNotFit`; `fits` is then `false` whatever the capacity.

Errors come back as `{ "error": "...", "suggestions": ["..."] }`. An unknown weapon, enemy or
ability is a 404. A request that cannot describe a legal build is a 400 with a stable `code`:
`duplicate_mod` (the same mod twice — the game equips one copy) or `unknown_weapon`.

## `GET /api/drops`, `/api/drops/search?q=`, `/api/drops/item?name=`, `/api/drops/source?name=`

DE's official drop tables (`https://www.warframe.com/droptables`, fetched by `npm run drops` into
`data/drops.json`). `/api/drops` says which edition is loaded.

- `search`: items and sources (missions, relics, bounties, enemies) whose name contains every word
  of `q`, names starting with it first, at most 30: `[{ "name": "Sedna/Hydron (Defense)", "kind": "source" }]`.
- `item`: every place the item drops, best chance first. `name` is the whole name, in any case.
- `source`: what a mission, relic, bounty or enemy drops, in the page's order.

```json
{ "name": "serration", "total": 90, "updated": "22 October, 2026",
  "drops": [{ "item": "Serration", "source": "Mercury/Suisei (Spy)", "section": "missionRewards", "sectionLabel": "Mission",
              "detail": "Rotation C", "rarity": "Rare", "chance": 8.6, "tableChance": null, "effectiveChance": 8.6 }] }
```

- `detail` is the rotation, bounty stage or relic refinement.
- `chance` is the item's share of its table, in percent. An enemy first has to roll that table:
  `tableChance` (null elsewhere), and `effectiveChance = tableChance x chance`, capped at 100.
- `/api/drops/best?name=`: where to get one item, in short. `{ "name", "source" }` with `source` either
  `{ "kind": "drop", "source", "detail", "sectionLabel", "chance", "places" }` (its best line and the
  number of lines), `{ "kind": "baro", "chance", "medianWait", "visitsAway", "ducats", "credits" }` for
  what only Baro Ki'Teer sells, or `null` for what neither lists (vendors, syndicates, quests, events).
- At most 300 lines are sent; `total` is the full count. An unknown name is a 404 with `code: "unknown_drop"`.
- Where enemies spawn (#302, `data/enemy-spawns.json`): a `source` lookup of an enemy adds `spawns`, either
  `{ "picks": [place], "area": [place] }` or `null` (no source places this enemy: "spawn locations unknown").
  A place is `{ "planet", "node", "missionType", "faction", "levelRange": [min, max], "source" }`; `source` is the
  node's mission table in the drop tables (`Mercury/Elion (Capture)`, for the next `source` lookup) or `null`.
  `picks` are the wiki editors' hand-picked nodes, `area` the nodes of the planets and faction the wiki gives the
  enemy. Both are approximate: no source lists exact spawns. An `item` lookup adds `hints`, by enemy name, each
  `{ "kind": "picks" | "area", "places": [at most 3 names], "total" }` or `null` for an enemy without locations.

## `GET /api/baro` and `GET /api/baro/backtest`

Baro Ki'Teer's offering history (the wiki's `Module:Baro/data`, fetched into `data/baro.json`) and
a forecast of his next visit. TennoCon relay visits are left out: everything is on offer there.
Time is counted in visits (every two weeks, weekly during some events).

```json
{ "visits": 319, "firstVisit": "2014-12-12", "lastVisit": "2026-11-27", "nextVisit": "2026-12-11",
  "forecast": [{ "name": "Primed Cryo Rounds", "type": "Primed Mod (Rifle)", "group": "primed", "chance": 0.14,
                 "visitsAway": 6, "medianWait": 5, "longWait": 9, "seasonal": false }],
  "history": [{ "name": "Primed Continuity", "appearances": 33, "firstOffered": "2014-12-12", "lastOffered": "2026-11-27",
                "visitsAway": 0, "gaps": [5, 20, 13], "medianGap": 11, "longestGap": 20, "share": 0.103 }] }
```

- `forecast`: every item still sold, most likely first. `chance` is for the next visit; half of
  such items are back within `medianWait` visits, four in five within `longWait`. The method is in
  `src/drops/baro.ts`: the return rate of the item's group at this many visits away, over the last
  78 visits, times how the item itself has done against its group.
- `history`: each item's record; `gaps` are the visits between one offering and the next.
- `backtest` replays the last 60 visits, each forecast from earlier visits only: `hitRate` is the
  share of the forecast's top picks that were in the visit (about 0.22), `frequencyHitRate` the same
  for ranking by plain frequency (about 0.10), `calibration` the predicted chance against what happened.

## `GET /api/recipe?weapon=Soma%20Prime`

What the weapon costs to build in the Foundry, from DE's Public Export (`data/recipes.json`,
fetched by `npm run drops`). `recipe` is `null` for a weapon that is not built there (bought,
awarded, a Kuva or Tenet weapon).

```json
{ "weapon": "Soma Prime",
  "recipe": { "credits": 15000, "seconds": 43200, "rushPlatinum": 50, "makes": 1,
    "ingredients": [{ "name": "Soma Prime Barrel", "count": 1,
                      "source": { "kind": "drop", "source": "Lith M2 Relic", "detail": "Intact", "sectionLabel": "Relic", "chance": 25.33, "places": 12 } }] } }
```

`source` is what `/api/drops/best` gives for the ingredient: its best drop, Baro, or `null`.

## `GET /api/worldstate`

What Baro Ki'Teer and Varzia (Prime Resurgence) offer right now, from DE's world state. The local
server reads <https://api.warframe.com/cdn/worldState.php>; the GitHub Pages build reads WFCD's
<https://api.warframestat.us/pc/voidTrader> and `/pc/vaultTrader`, since DE's file has no CORS
header. Read at most once a minute. If the read fails, the answer comes from `data/worldstate.json`
(`npm run drops`; the Pages build refreshes it) with `live: false` and the reason in `error`.

```json
{ "source": "https://api.warframe.com/cdn/worldState.php", "fetchedAt": "2026-12-09T15:37:00.185Z",
  "live": true, "error": null, "now": 1796830620043,
  "baro": { "state": "coming", "until": 1796997600000, "activation": 1796997600000, "expiry": 1797170400000,
            "location": "Larunda Relay (Mercury)", "items": null, "projected": false },
  "resurgence": { "state": "here", "until": 1799349600000, "activation": 1795719600000, "expiry": 1799349600000,
                  "location": "Maroo's Bazaar (Mars)", "projected": false,
                  "items": [{ "name": "Sevagoth Prime", "primePrice": 3, "regularPrice": 0 }] } }
```

- Times are epoch milliseconds. `state` is `coming`, `here` or `gone`, worked out for `now`;
  `until` is when it changes (`null` once gone).
- `items`: Baro's in ducats (`primePrice`) and credits (`regularPrice`), Varzia's rotation in
  Regal Aya and Aya. `null` while the world state lists none: Baro before he arrives.
- `projected`: the copy is older than Baro's visit in it, so the dates are an estimate, stepped on
  by his usual two weeks (sometimes it is one or three, and the UTC hour moves with US daylight
  saving); his stock and relay (`location: null`) are unknown. A Prime Resurgence rotation that
  ended in the copy is `gone`.
- Baro is picked from DE's `VoidTraders` by name, so a second visit (TennoCon) cannot replace him.
  A reply with an unreadable date is treated as a failed read.
- Names come from DE's Public Export; one it lacks is spelled out from its internal path
  ("Sevagoth Hydroid Prime Dual Pack").

## `GET /api/primes`

Prime release history and forecast, from the wiki's Warframe, weapon and version modules
(`data/primes.json`, fetched by `npm run drops`).

```json
{ "pace": { "days": 97.5, "shortest": 70, "longest": 119 },
  "backtest": { "releases": 30, "oldest": 0.7, "topTwo": 0.87, "topThree": 1, "worstRank": 3, "rotation": 0.8,
                "rhythm": "alternating", "due": "Male", "releasedWith": 0.79, "releasedWithReleases": 29 },
  "forecast": [{ "frame": "Kullervo", "sex": "Male", "released": "2023-06-21", "position": 1, "ageRank": 1,
                 "expected": "2026-12-30", "earliest": "2026-12-02", "latest": "2027-01-20",
                 "releasedWith": [{ "name": "Rauta", "kind": "Primary" }] }],
  "history": [{ "frame": "Citrine", "sex": "Female", "released": "2023-02-15", "primed": "2026-09-23", "version": "44.0",
                "relics": "available", "waitDays": 1316, "rank": 1,
                "with": [{ "name": "Corufell", "kind": "Melee", "signature": true }] }],
  "standalone": [{ "name": "Gotva", "kind": "Primary", "prime": { "version": "33.6.6", "date": "2023-08-25" } }] }
```

- `forecast`: the Warframes without a Prime in the order they are expected. The order follows the
  male/female rhythm of the latest releases (`backtest.rhythm`: `alternating`, `pairs` or `none`):
  the oldest waiting frame of the sex due goes next; `ageRank` is its place by age alone. Dates step
  from the latest Prime by `pace.days`; `earliest` and `latest` use the shortest and longest recent gap.
- `releasedWith`: gear from the frame's own update that has no Prime yet. Such gear is what usually
  gets primed with the frame (`backtest.releasedWith`); the wiki data does not mark signature weapons.
- `backtest`, over the last 30 Primes: how often the primed frame was the oldest waiting (`oldest`),
  among the oldest two or three, and how often the rotation rule named it (`rotation`).
- `history[].rank`: where the frame stood among the frames waiting at its release, oldest first.
  `relics` is `available`, `vaulted`, or `never` (Excalibur Prime: Founders only).
- `standalone`: Prime weapons whose update primed no Warframe.

## Agent recipes

"Is my build good against high-level Grineer?"

```sh
curl -s localhost:7777/api/calc -H 'content-type: application/json' -d '{
  "weapon":"Lex Prime",
  "mods":[{"name":"Hornet Strike"},{"name":"Primed Pistol Gambit"},{"name":"Primed Target Cracker"}],
  "enemy":"Bombard","level":200}' | jq '{dps:.sustainedDps, ttk:.target.timeToKill, warns:.warnings}'
```

"Which elemental combo is best for this weapon?"

```sh
for combo in "Hellfire,Cryo Rounds" "Infected Clip,Stormbringer" "Hellfire,Infected Clip"; do
  jq -n --arg c "$combo" '{weapon:"Ignis Wraith", mods:[{name:"Serration"}] + ($c|split(",")|map({name:.})),
                            enemy:"Corrupted Bombard", level:160}' |
  curl -s localhost:7777/api/calc -H 'content-type: application/json' -d @- |
  jq -r --arg c "$combo" '"\($c): \(.target.timeToKill)s"'
done
```

"Find me mods that fit this weapon and mention multishot":

```sh
curl -s 'localhost:7777/api/mods?weapon=Kuva%20Bramma' | jq -r '.[] | select(.description|test("Multishot")) | "\(.name)  \(.description|split("\n")[0])"'
```
