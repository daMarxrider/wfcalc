# Formulas and where they come from

Every formula here is implemented in `src/engine/` and tested in `tests/engine.test.ts`
against values quoted from the wiki. Sources are the official wiki pages downloaded
by `npm run update` into `data/raw/`.

## 1. Arsenal damage (`Damage/Calculation`)

```
total = base × [1 + Σ elemental bonuses + Σ share_i × physical bonus_i]
              × (1 + Σ damage bonuses)
              × multishot
```

Per damage type:

```
physical type  = base_i × (1 + ips_bonus_i) × (1 + damage_bonus)
element        = (innate_i + base_total × element_bonus) × (1 + damage_bonus)
```

Consequences worth remembering:

- **Multishot and reload time belong to the attack**, not the weapon (#463; wiki `Module:Weapons/data`, `Multishot` and
  `Reload` of each attack): Kuva Zarr's Barrage fires 10, its cannon 1; Kuva Hek's alternate fire 28, its normal attack 7.
  An attack the wiki gives none keeps the weapon's. Cluster bombs (Kuva Bramma, Zarr, Kuva Zarr, Kulstar, Phantasma) are
  not added to the shot that scatters them; the result says so.
- **Dark Split-Sword** is the heavy blade (wiki: its form without a stance); "Dark Split-Sword (Dual Swords)" is an entry of its own.
- **Some explosions go off once a shot** whatever the multishot (#477; `traits.ts` `ignoresMultishot`), each by its own wiki
  page: Opticor, Opticor Vandal, Trumna, Trumna Prime and Mausolon's primary fire. With their explosion in the profile (the
  named attack) a pellet holds `explosion / multishot bonus` of it, so all pellets together deal it once: Opticor Vandal's
  Charged Shot with Split Chamber is 400 x 1.9 + 200 = 960, not 1,140. The direct share of a pellet (Condition Overload, headshots)
  grows by that. shortcut: its status rolls are shared out with the pellets, so they come out a little too many. The explosion on
  its own (section on the mission room) keeps its one hit. The limits of the brute force do not cover these attacks; the GPU does.
- **Archguns are calculated for the ground** (heavy weapon), not for Archwing: damage, reload, multishot, falloff and
  explosion radius come from the wiki's "(Atmosphere)" rows (`tools/lib/archgun-ground.ts`, #470). Imperator Vandal: 100
  damage and a 2 s reload, in space 50 and 4.15 s. Corvas still has its space stats: the patch notes and the wiki disagree.
- Damage mods (Serration +165%) multiply **everything**, including elements and IPS bonuses.
- Elemental mods add a share of the **unmodded total**, then get multiplied by the
  damage bonus. Verified by test: 100 base + Serration + Hellfire → 90 heat × 2.65.
- Physical (IPS) mods only boost their own type's share.

### Elemental combination order

Elements combine in mod-slot order (top-left to bottom-right), following the wiki
(`Damage → Elemental Damage Combinations`):

- an element takes the position of the **first** mod that carries it; later mods of the same
  element (Hellfire after Thermite Rounds) add to that position;
- the weapon's **innate** elements go **last**, in Heat > Cold > Electricity > Toxin order
  (this also decides a Kuva/Tenet weapon with two innate elements), unless a mod already
  placed that element, in which case the innate damage joins it there;
- consecutive elements of the hierarchy pair up: 1st + 2nd, 3rd + 4th.

| Pair | Result | | Pair | Result |
|---|---|---|---|---|
| Heat + Cold | Blast | | Cold + Toxin | Viral |
| Electricity + Toxin | Corrosive | | Cold + Electricity | Magnetic |
| Heat + Toxin | Gas | | Heat + Electricity | Radiation |

### Tau combinations (Update 45, `build.ts` `pairTau`)

Patch notes 45.0 ("Tau Damage Expansion"): a mod's Tau (Sensate mods) and a mod's Impact,
Puncture or Slash combine. Only the physical **mod's** share moves; the weapon's base physical
damage stays physical, and a weapon without that base type gets nothing from the mod, so nothing
pairs. The weapon's own Tau stays Tau.

```
combined = base_physical × physical_mod_bonus × damage_bonus + base_total × tau_mod_bonus × damage_bonus
```

| Pair | Result | Status (no kill-speed effect, modelled as a status type with no stack) |
|---|---|---|
| Impact mod + Tau mod | Bind | kills pull enemies in (room clear, #182) |
| Puncture mod + Tau mod | Marrow | redirects damage the player takes (#183) |
| Slash mod + Tau mod | Rend | health / energy orbs (#184); no Slash bleed |

Assumptions until checked in the Simulacrum (#181):

- Tau pairs once, with the physical type of the first physical mod in slot order whose type the
  weapon has as base damage (a mod adds nothing of a type the weapon lacks, so it cannot pair).
  Later mods of that type merge into it, other physical mods stay physical, like an element pairs
  with one other. The brute force tries each such mod type first.
- A mod with two physical types (Rending Strike: +Slash, +Puncture) pairs with its first listed
  type, Slash; its Puncture stays Puncture. Open: the game may pair the Puncture too, or pick by
  amount.
- A riven's physical stat counts as a mod. The riven sits after the mods unless its slot is set,
  so it only pairs when no mod adds physical damage (or it is in the first slot). In a later slot
  (`rivenSlot` 1 or more, API only) it leads when no physical mod sits before it. The exact pass
  follows the slot order; the GPU pre-filter does not know it, so it offers both leads and may
  rank such a build higher than the exact pass, never lower.
- With a lead but nothing left to move (a negative riven stat ate the type), the mod Tau still
  becomes the combined type.
- A riven's negative physical stat lowers the type, and no more than is left moves.
- Tau never combines with elements.
- Bind, Marrow and Rend are neutral to every faction (the wiki's `Module:DamageTypes` has them
  commented out); a Tau entry in the modifier table is read like any other type.

### Crit (`Damage/Calculation → Average Shot`)

```
modded crit chance   = base × (1 + Σ bonuses)
modded crit damage   = base × (1 + Σ bonuses)
average multiplier   = 1 + crit_chance × (crit_damage − 1)
```

The base crit damage (plus effects that add to the base, Incarnon perks) is stored in 32/4095
steps before mods (wiki `Critical Hit`): `round(base × 4095/32) × 32/4095` in float32, so 2.2 is
2.2037. Crit tiers (orange/red) are only relevant on a per-hit basis; the expected-value
formula above is what every calculator shows as "average damage".

### Floors

Negative bonuses are real: a rifle riven's negative stat reaches -148.5% Critical Chance, -163.4%
Damage (a pistol's: -217.4%), -89.1% Multishot (a shotgun's or pistol's: -118.5%) and -59.4% Fire
Rate, doubled on bows (wiki `Riven Mods`, the table of each weapon class). So after the sums:

- critical chance stops at 0 (wiki `Critical Hit`, tier table: "x ≤ 0%: No hit can crit");
- the critical multiplier stops at 0, not at 1: a rifle riven's negative Critical Damage reaches
  -118.8%. Under 1x a critical hit deals less than a plain one (wiki `Critical Hit`: the tier formula
  `1 + tier × (multiplier − 1)` states no minimum), and from 0 down it deals nothing (wiki `Riven
  Mods/Patch History`, Update 25.0.4: enemies "properly take 0 Damage from a negative Critical
  Multiplier weapon"). The floor applies to each tier on its own: at 150% crit chance and 0.4x, half
  the hits are tier 1 (0.4x) and half tier 2 (1 + 2 × −0.6 = −0.2, so 0x), 0.2x on average. Not
  measured in game;
- fire rate stops at 0.05 shots a second (wiki `Fire Rate`: "cannot drop below 0.05 rounds per second");
- multishot stops at 1 (wiki `Multishot`: "When affected by a Multishot curse, Multishot can no
  longer go below 1"). The same sentence names beam weapons among those a curse still affects; the
  engine reads that as no floor of 1 for a held beam, which is an interpretation, not a wiki statement,
  and not measured in game (#129);
- the damage bonus bucket stops at 0: at -100% or worse the hit deals nothing, and the GPU pre-filter
  scores such a build 0. Wiki `Riven Mods/Patch History`: Update 19.5.4 "Fixed negative Damage Rivens
  healing enemies", and 25.0.4 has enemies "properly take 0 Damage from a negative Critical Multiplier
  weapon, the same way regular enemies do". Zero is read from the second note; not measured in game;
- each physical type stops at 0: a rifle riven's -Impact (-178% at the top roll on Soma Prime) leaves
  Impact at 0 rather than subtracting from Puncture and Slash. Same reasoning as the damage bucket,
  but no wiki note covers a single type: assumed, not measured in game. The GPU proxy and shader
  clamp the same way;
- status chance stops at 0. The wiki states no floor, and the real data never needs one: a riven's
  worst is -89.1% and no mod lowers status chance. The 0 only keeps proc counts from turning negative;
- reload speed has no floor: the wiki's `time / (1 + bonus)` has no answer at -100%, and the worst real
  sum is -97.5% (a rifle riven's -49.5%, Tainted Mag, Maximum Capacity);
- status duration counts as -90% at worst (0.6 s, one tick). A riven reaches -99.0%; the wiki's
  section on negative duration is flagged outdated, so what the game does below -90% is not confirmed;
- a magazine holds at least one round.

### Mod ranks

Mods have `maxRank + 1` equal steps, so rank `r` of a `maxRank` mod is
`value × (r + 1) / (maxRank + 1)`: Serration R0 = +15%, R9 = +150%, R10 = +165%
(the wiki quotes the R9 example: `18 × (1 + 1.5) = 45`).

### Per-status-type damage (`Condition Overload`, `Galvanized Aptitude` / `Savvy` / `Shot`, Incarnon perks)

Weapon-dependent (wiki: Condition Overload (Mechanic)). Most attacks are **Adding**: the bonus
joins the Serration bucket and skips final multipliers such as Eclipse:

```
total = base × (1 + damage mods) × final multipliers + base × per-status bonus     (Adding)
total = base × (1 + damage mods) × (1 + per-status bonus) × final multipliers       (Multiplying)
```

The attacks the wiki lists as Multiplying (Hema, Tenet Envoy, Latron/Paris/Kunai Incarnon
form, Cedo alt-fire...) are in `src/engine/overload.ts`. Overframe multiplies on every weapon
(Haalvu: 393.5); the wiki lists the Haalvu as Adding, which gives 284.6.

It scales direct hits only (wiki: "never worked on AoE"). On a weapon whose arsenal block is
direct hit + explosion (Kuva Zarr, Kuva Bramma, Tenet Envoy) the bonus is scaled by the direct
hit's share of base damage, which is exact because every later step is linear. Adding bonuses
reach status ticks through the base-damage bucket; Multiplying ones do not (the wiki is silent).

**Evolution damage** ("Increase Base Damage by +60") is left out of an Adding bonus and inside a Multiplying one (the page's Math
section; Dual Toxocyst's page: "this bonus does not apply to the 60 bonus damage provided by this evolution"). Dual Toxocyst's form
with Carnage Reign, Hornet Strike and +306% from two statuses: `75 x (1 + 2.2 + 3.06) + 60 x (1 + 2.2) = 661.5`. Kunai's form
multiplies: `(40 + 80) x 3.2 x (1 + bonus)`.

**Shares** (the page's column "CO Damage Bonus Relative To Base Damage", `SHARES` in `overload.ts`): the bonus counts for 20% on Tenet
Agendus' Energy Disk, 25% on Edun's throw, 33% on Argo & Vel's glaive, 200% on Innodem's daggers, 20% and 10% on Arum Spinosa's
and 40% and 20% on Quassus Prime's heavy attacks. Except for Edun and Innodem the melee combo multiplies the attack and not the bonus.

**Status types** are the build's own, plus the number the user gives (`extraStatusTypes`), plus one for Microwave, the hidden status of
Nukor and Kuva Nukor, taken as always there.

Not modelled: charged shots and launcher clusters (#454); Stropha's heavy shot (25%) and the spectral rapiers of the Destrezas (200%),
attacks the data does not have; Zenistar's disc, where the table (1040%) and the weapon's own page ("does not affect the disc's
damage") disagree. Lifted, Knockdown and Glue count as status types in the game and not here: add them to `extraStatusTypes`.

### The first shot of a magazine, slam attacks (`Primed Chamber`, `Seismic Wave`, `Nira's Set`)

Primed Chamber and Charged Chamber add to each other and multiply everything else, status ticks too (wiki: "applied
multiplicatively after all other modifiers from mods and abilities"): Vectis with Serration and Primed Chamber deals
`225 × 2.65 × 2 = 1192.5`. A shot averages `1 / magazine` of the bonus. The Incarnon form gets nothing (patch 43.5).

Seismic Wave (+200%) and Nira's Set (+150% a piece) add to each other in the same place, on a slam only: Nikana Prime's slam
`396 × 3 = 1188`. Slams inside a stance combo and Jat Kusar's heavy attack explosion, which the game raises too, are not modelled.

### Faction damage

`Bane of Grineer` and friends are a separate multiplier bucket
(`x1.3 Damage to Grineer` → ×1.3 against Grineer only), multiplicative with damage
mods, not additive to them.

## 2. Enemy scaling (`Enemy_Level_Scaling`, `Armor`)

Each stat is two endpoint curves blended with a smoothstep, evaluated in binary32:

```
f1(q) = 1 + C1 · q^E1
f2(q) = 1 + C2 · q^E2              q = level − base level
t = clamp((q − L) / (U − L), 0, 1) L = 70, U = 80
s = t² · (3 − 2t)
multiplier = f1 + (f2 − f1) · s
```

| Stat | Curve |
|---|---|
| Grineer/Scaldra health | `1 + 0.015q^2.12` → `1 + 10.7332q^0.72` |
| Corpus health | `1 + 0.015q^2.12` → `1 + 13.4165q^0.55` |
| Infested health | `1 + 0.0225q^2.12` → `1 + 16.0998q^0.72` |
| Corrupted/Orokin/Anarch health | `1 + 0.015q^2.1` → `1 + 10.7332q^0.685` |
| Murmur/Sentient/Neutral health | `1 + 0.015q^2` → `1 + 10.7332q^0.5` |
| Techrot health | `1 + 0.02q^2.12` → `1 + 15.0998q^0.7` |
| Corpus shields | `1 + 0.02q^1.76` → `1 + 2q^0.76` |
| Techrot shields | `1 + 0.02q^1.76` → `1 + 3.5q^0.76` |
| Corrupted/Anarch shields | `1 + 0.02q^1.75` → `1 + 2q^0.75` |
| Grineer/Sentient shields | `1 + 0.02q^1.75` → `1 + 1.6q^0.75` |
| Armor (all factions) | `1 + 0.005q^1.75` → `1 + 0.4q^0.75` |

Level-scaled armor is clamped to **200..2700**. Every enemy's base level is taken as
1 unless the dataset says otherwise (that is the case for all normal enemies).

**Eximus** (`--eximus`): besides Overguard, the base health and shields are raised before the
faction curve, with `x` the current level and `step(x)` = 1 (x≤15), `1+0.025(x−15)` (≤25),
`1.25+0.125(x−25)` (≤35), `2.5+(2/15)(x−35)` (≤50), `4.5+0.03(x−50)` (≤100), `6` above:

```
health = max(base × 1.1, k × (base + 900) × step(x))   k = 0.25 with shields or armour, else 0.375
shield = max(base × 1.1, base × step(x))
```

**Steel Path** (`--steel-path`, wiki `The_Steel_Path`): health and shields ×2.5 after level
scaling. Armour is unchanged (Update 36 removed the armour multiplier; only the Simulacrum
and Undercroft still apply it). The mode also adds +100 to a node's level; `--level` is the
enemy's *actual* level, so for a star-chart node at level L pass `--level L+100`.
Some bosses also have a flat bonus to their base health there, added before the Eximus increase,
the level scaling and the ×2.5 (order: the wiki's enemy infobox script): Juggernaut 900 + 1,800,
Juggernaut Behemoth 1,500 + 3,000, Legacyte 7,500 + 7,500, The Fragmented 50,000 + 150,000.

**Boss health and shields** are Update 40's (patch notes 40.0.0; `tools/lib/boss-stats.ts`), since
WFCD still has older ones. For the Acolytes the patch notes say 5,500 / 2,500 and the wiki's rows
2,500 / 1,500: the patch notes are used, not checked in game. Lephantis is its body (3,000; each head 900).

**Permanent Overguard** (wiki `Overguard` and the units' pages, #482): Nox (base 5) and Scaldra Dedicant (base 22, as an
Eximus 24) have it without being Eximus units, scaled like the Eximus amount: a level 150 Nox has 117,444. As an Eximus
a Nox has the usual 12. In the game, breaking the Nox's helmet or the Dedicant's ampule removes it; `--overguard 0`
(API: `overguard: 0`) does that here. Thrax Centurion and Legatus, Dax Malleus and Kuva Trokarian also have it but are
not in the data, and for the Corpus Cestra, Sniper, Supra and Trencher Targets the wiki names no value: they have none here.

**Corrected units** (`tools/lib/unit-stats.ts`, same source): the four Shield Lancers have 40 health since Update 36 and
Nox 500 armour. All Amalgams, the Machinist and the Vapos units are Corpus Amalgams and grow as Corpus; the Vapos Aquila
and Condor dropships are plain Corpus.

## 3. Armor damage reduction (`Armor`)

```
armor ≤ 2700:  DR = 0.9 · sqrt(armor / 2700)
armor > 2700:  DR = armor / (armor + 300)
```

Armored enemies still take a minimum of 1 damage per damage type per hit.

## 4. Damage type modifiers (`Module:DamageTypes/data`)

**Damage 3.0** (Update 36.0, 2024-06-18) replaced the Damage 2.0 health/armour types with
**faction health classes**. The wiki says it plainly on `Damage`:

> With the removal of Resistances/Vulnerabilities being tied to Health Type, they will now be
> Faction-specific.

and `Module:DamageTypes/data` marks the old matrix as
`--- Depreciated health/armor types as of U36; keeping to preserve links and template calls`.

So there is one modifier table per class, and every pool of an enemy takes the same one:

| class | +50% | −50% |
|---|---|---|
| Grineer | Impact, Corrosive | — |
| Kuva Grineer | Impact, Corrosive | Heat |
| Corpus | Puncture, Magnetic | — |
| Corpus Amalgam | Electricity, Magnetic | Blast |
| Orokin | Puncture, Viral | Radiation |
| Infested | Slash, Heat | — |
| Infested Deimos | Blast, Gas | Viral |
| Sentient | Cold, Radiation | Corrosive |
| Narmer | Slash, Toxin | Magnetic |
| Zariman | Void | — |
| The Murmur | Electricity, Radiation | Viral |
| Scaldra | Impact, Corrosive | Gas |
| Techrot | Gas, Magnetic | Cold |
| Anarchs | Impact, Electricity | Radiation |
| Fornax Drowners (assumed) | Cold, Electricity | Toxin |
| Sump Dazannah (assumed) | Impact, Tau | Radiation |
| Overguard | Void | — |

Update 45's sub-factions (#191) are named on the wiki's faction pages, but its table had no
values for them on 2026-12-10, so the ±50 above is assumed (`tools/lib/new-factions.ts`) and
drops out as soon as the wiki names them. They keep the parent's faction key (`sentient`,
`anarchs`): level curves (assumed, the wiki does not say) and weak points are the parent's, and
the Sentient faction bonuses (Kinbound's x1.33, riven "Damage to Sentient") apply to the Drowners.
No faction mod targets Anarchs, so none applies to Sump Dazannah. Until either faction has units,
the all-rounder set uses stand-ins with a sibling's stats (`proxyOf`; results against them carry a warning).

The snapshot stores them as `modifiers[damage_type][health_class]`, and each enemy carries
the `healthClass` its faction maps to (`Grineer`, `Kuva Grineer`, `Corpus`, ... `Object`).

```
health hit  = damage × (1 + class_modifier) × (1 − DR)
shield hit  = damage × (1 + class_modifier)       (armor does not apply)
overguard   = damage × (1 + Overguard_modifier)   (only Void, +50%)
```

Consequences:

- The old "does the armour modifier scale the armour?" question **no longer exists**: there
  are no armour types, so `armorDamageReduction(armor)` only turns armour into DR and the
  class modifier is a plain multiplier. `--armor-model` was removed with the Damage 2.0 table.
- Element choice changed with it. Against a level 150 Bombard (Grineer) Corrosive is +50%
  and Radiation is neutral; under the old Alloy Armor table it was the other way round.
  The pinned agent eval and the tests were updated to the new table on 2026-10-20.
- Shields use the faction class too: Corpus is +50% Magnetic, which is the simplified
  replacement for "Magnetic +75% vs Shield".
- The in-game captures in [verified-in-game.md](verified-in-game.md) that pinned the
  Damage 2.0 numbers predate Update 36 and are kept only as history.

## 5. Warframe buffs and arcanes

Buff numbers come from each ability's wiki infobox (`tools/fetch-abilities.ts`), at max
rank. Ability Strength is a percentage (`--strength 284`), and every buff value is
`base × strength / 100`.

Buffs are classified by **how they enter the damage formula**, which the wikitext
describes in prose and therefore lives in a curated registry (`src/engine/buffs.ts`):

| Kind | Meaning | Examples |
|---|---|---|
| `damage` | Shares the damage-mod bucket with Serration | Vex Armor +275% |
| `multiplier` | Its own final multiplier; status ticks inherit it (wiki: Eclipse, Damage over Time) | Eclipse +200% |
| `faction` | Faction damage bonus, multiplicative with everything, applied against the target's faction | Roar +50% |
| `element` | Adds a damage type worth N% of base damage, which combines with nothing | Nourish +75% Viral, the elemental augments +100% |
| `extraHit` | A second hit on every hit, worth N% of it, with a status of its element | Toxic Lash 30% Toxin (melee 60%), Xata's Whisper 26% Void, Resupply 25% (sniper rifles 50%) |
| `speed` | Fire rate / attack speed | Warcry +50% (melee only), Haste Mote +30% fire rate and +20% melee attack speed |
| `weakPoint` | Replaces the weak-point multiplier (default ×2) | Sonar ×5 |
| `maduraiPhysical` | Physical damage worth 30% of the whole base damage (elements included), added after physical mods and split over the physical types by their modded weight (wiki `Focus/Madurai`) | Phoenix Talons (`--buff phoenix-talons`) |

Notes:

- Roar is documented as "considered Faction Damage Bonus, additive with other sources of
  Faction Damage, multiplicative with other types of bonus of damage", so it lands in the
  same bucket as Bane of Grineer and is applied *after* armour.
- **Helminth values** (wiki: the "Helminth" section of each ability's page). On a Warframe that does not
  own the ability (Prime and Umbra variants count as the owner) the max-rank value is lower:

  | Ability | Own Warframe | Through the Helminth | Wiki |
  |---|---|---|---|
  | Roar | 50% | 30% | https://wiki.warframe.com/w/Roar |
  | Eclipse | 200% | 30% | https://wiki.warframe.com/w/Eclipse |
  | Warcry | 50% | 30% | https://wiki.warframe.com/w/Warcry |
  | Nourish | 75% | 45% | https://wiki.warframe.com/w/Nourish |

  Example: Eclipse at 200% Ability Strength is ×5 on Mirage and ×1.6 on Volt. Xata's Whisper, Shock
  Trooper (Shock) and Smite Infusion (Smite) are not reduced (https://wiki.warframe.com/w/Helminth
  lists what is altered). With no Warframe chosen the full value counts and a warning says so.
- **Nourish** adds +75% Viral, "additive with existing elemental and IPS mods"; the 250 in its infobox is
  the damage of the explosion when the Warframe is hit.
- **Warcry** raises melee attack speed only, and **Haste Mote** (https://wiki.warframe.com/w/Reservoirs)
  "melee Attack Speed by 20% and Fire Rate by 30%".
- **Resupply** (#450; wiki: Resupply, Extra Hit) adds an extra hit to every hit of a primary or secondary weapon: 25% x Ability
  Strength of the whole hit (sniper rifles 50%), in the element that the caster picked (`resupplyElement`, default Heat).
  ```
  extra hit = hit (elements, crit and body part included) x share x (1 + faction bonus)
  its tick  = (extra hit x (1 + faction bonus) + 1) x C x (1 + element bonus) x status damage x (1 + faction bonus)
  ```
  It always applies its status, changes neither the weapon's elements nor its status shares, and does not work on archguns,
  battery weapons and Incarnon forms. Shortcuts: it is always up, although a reload ends it, and a hit that kills has one too.
- **Toxic Lash** and **Xata's Whisper** (#449; wiki: Extra Hit and their own pages) are extra hits with the same formula, on every weapon.
  100 damage, +90% Cold and Toxic Lash are 100 + 90 Cold and a hit of 57 Toxin, not Viral. Toxic Lash always applies its Toxin status.
  Xata's Whisper rolls its Void status with the weapon's status chance, and it is "the only extra hit that does not have a forced 1x weakpoint
  multiplier": a headshot counts in the hit and once more in the extra hit. Shortcut: that second time without weak point mods, as the wiki
  does not say (#486). Not built: the Void hit on Blast detonations. Several extra hits can be up at once, and none triggers another.
- **Shock Trooper, Freeze Force, Fireball Frenzy, Smite Infusion, Venom Dose** "do not combine with other elements" and are additive with elemental
  mods, so they raise the ticks of their element too. They do not work on exalted weapons, and Shock Trooper not on archguns. **Arcane
  Thermodynamic**'s Cold and Heat combine with nothing either, also not with each other, but do work on exalted weapons.
- **Void Strike** "does not work on Archguns" (https://wiki.warframe.com/w/Focus/Madurai).
- Accelerant is gone: Immolation replaced it in Update 26 (https://wiki.warframe.com/w/Accelerant).
- Sonar's ×5 is a replacement, not a multiplier on the base ×2 (which would be ×10).
- Elemental infusions add to base damage *after* damage mods, exactly like an elemental
  mod, so `Serration + Shock Trooper` scales the Electricity too.
- Weapon arcanes are parsed from the same text format as mods and obey their stack
  conditions (`--stacks onKill=5`). Arcane slots are enforced (a Melee arcane on a rifle
  gives a warning, not a silent wrong answer).
- **Magus Accelerant / Destruct** (Operator arcanes, #466): each Void Sling at the target makes it take +12/25/37/50/60/65% more
  Heat or Puncture damage by rank, from every source, for good and without a limit; the slings add up (x2.95 after three). It is
  a property of the target (wiki: Damage Vulnerability), so hits and ticks take it once, on every layer (`vulnerability` in dot.ts).
  Eidolons ignore it. On an amp they are arcanes, for every other weapon buffs (`magus-accelerant`, `magus-destruct`). One sling
  counts unless the stack picker or `--stacks voidSlings=3` says more, in stack mode "max" too, as there is no cap to go to.
  Assumed: it works on shields and Overguard as well; the wiki does not say. Warframe abilities (`wfcalc ability`) leave it out.
- An arcane the app knows no effect of gives a warning (`noEffectWarning`).
- **Shotgun Chipflip** (since 45.0.4, #467): +150% Critical Chance for 5 s after a weak point hit with `8 - rank` pellets, +150%
  Critical Damage for 5 s after a hit off the weak point, at every rank, in the sums of Blunderbuss and Ravage. The pellets
  count after multishot mods. Head hits have the first, body hits the second; one stack in the picker (`--source-stacks`)
  puts up both, for a player who mixes them. Shortcut: the average pellets of a shot have to reach the number.
- **Longbow Sharpshot**: `(1 + Serration) × (1 + 300%)`, up on every head hit; an adding Galvanized Aptitude stays outside.
- **Primary and Secondary Dexterity** stack from melee kills (`onMeleeKill`), so the gun's own kills in a run add nothing.
- **Melee Scourge** works up to and including 5x combo. **Akimbo Slip Shot** also fits the Dual Decurions.
- **Stack caps by rank** come from the rank's own card text: Arcane Ice Storm 10 to 20 stacks of 2%, Melee Exposure 240% at
  every rank (24 stacks of 10%, 4.8 of 50%, 4 of 60%).
- **Ability Strength from arcanes** (at the stacks in the conditions or the stack picker; none by itself, except Bellicose):
  Bellicose 6% per 250 Max Health up to 72%, in whole percents, from the frame's health with its mods unless the condition
  `maxHealth` gives it; Impetus 6% per status type from abilities (`onAbilityStatus`); Power Ramp 9% × 4 (`onAbilityCast`);
  Camisado 6% × 10 (`onMinionAttack`); Molt Vigor 45% (`onOperatorAbility`); Pax Bolt on a kitgun 30% (`onWeakPointKill`).
- **Pax Charge** (kitgun slot; DE: "Battery Recharge Delay is reduced by 12.5/25/37.5/50%",
  wiki `Pax_Charge`): every kitgun becomes a battery weapon.
  ```
  cycle pause = reload time / (1 + Pax + Σ reload speed) + modded magazine / recharge rate
  ```
  The recharge rate is the chamber's and mods do not change it. Primary/secondary rounds per second:
  Catchmoon 5/50, Gaze 50/50, Rattleguts 50/50, Sporelacer 5/25, Tombfinger 50/50, Vermisplicer
  50/25. Reload-triggered mods and arcanes (Pressurized Magazine, Arcane Awakening) never fire.
  The GPU pre-filter mirrors the refill (`rechargePerRound`).
- **Residual Malodor / Viremia** (DE: 20% chance on kitgun kill, 40 Cold / Toxin damage per
  second for 3/6/9/12 s): the zone sits at the kill spot, so it counts only in the group
  objective, where the other enemies stand together. Each kill adds to every neighbour
  `0.2 × 40 × min(zone seconds, kill time) × health modifier × (1 − armour DR) × Viral`
  through the group clear (section 14). Shortcut: a zone still up after the next kill and the
  two-zone cap are left out (conservative), and Malodor's Cold does not combine with the
  weapon's elements here. Residual Boils (80 Heat per hive explosion) and Residual Shock
  (200 Electricity per zap) deal no zone damage in the engine: no source says how often they hit.
- Not modelled: Pax Seeker (seeking projectiles on headshot kill; the wiki's per-chamber formula
  is a medium-confidence community note with integer multishot, doubled crit and no value for
  Sporelacer or Vermisplicer), Exodia Triumph and Valor (combo count chance: the engine takes
  the combo count as an input and has no build-up model).

## 6. Status damage over time (`Damage_over_Time`)

```
tick      = (seed × faction + 1) × C × (1 + element bonus) × status_damage_bonus × faction
total     = tick × ticks
dot_dps   = Σ procs × crit multiplier of the proc'ing hit × total
```

Heat and Gas stacks merge into one tick, so the `+1` counts once per tick while any stack is up
(`1 − e^−stacks` on random procs), not once per stack. Gas keeps at most 10 stacks, the oldest
replaced: past 10, Gas deals `10 × tick` a second.

- Crits: a tick inherits the crit multiplier of the hit that applied it (wiki `Damage_over_Time
  → DoT Damage Scaling`). Ordinary procs roll independently of crits and carry the average
  `1 + CC × (CD − 1)`; crit-gated forced procs (Hunter Munitions) carry the multiplier of a
  critical hit, `(average − (1 − p)) / p` with `p = min(CC, 1)`, so orange/red crits count.

- `seed`: the hit's modded base damage, every type summed, before physical and elemental mods
  (wiki `Damage/Calculation`: "Total modded damage calculations used for DoT ignores elemental
  and physical damage bonuses"). The type's own elemental mods multiply after the `+1`.
- `C`: 0.35 for Slash, 0.5 for Heat / Electricity / Toxin / Gas.
- Faction damage is applied **twice** (it is already inside the seed), as the wiki notes.
- `ticks`: one per second of the duration, `floor(6 × (1 + status duration))` for
  Slash/Heat/Toxin/Electricity/Gas (6 unmodded), 1 for Blast's detonation. Slash, Heat and Toxin
  tick at 1–6 s, Electricity and Gas at once, 0–5 s (wiki `Damage_over_Time`).
- Bleed is **True** damage: no armour DR, no health-class modifier. It still hits shields
  (U27.2); only Toxin skips them.
- `procs_per_second = fireRate × multishot × statusChance × damageShare`, plus forced
  procs such as Hunter Munitions (`+30% chance on crit` → crit-gated rate).

Verified by test against the wiki's worked example shape
(`(100 + 1) × 0.35` for a pure-Slash weapon).

### Target debuffs

| Effect | Rule |
|---|---|
| Viral (N stacks) | damage to health ×(1 + 100% first stack, +25% each further, cap 325%) |
| Corrosive (N stacks) | armour ×(1 − 26% first stack, −6% each further, cap 80%) |

These apply to direct hits and to DoT ticks alike.

## 7. Melee combo (`Melee_Combo`)

```
hits < 20        -> multiplier 1.0
hits >= 20       -> min(12, 2 + floor((hits - 20) / 20))     (2x at 20, 12x at 220)
```

The wiki is explicit: **the combo multiplier does not scale normal melee attacks**. It
scales heavy attacks (which spend the counter) and combo-scaling effects. The exception is the
pseudo-exalted "ability combo" of Whipclaw, Shattered Lash, Landslide Fists and Shadow Clones (wiki
`Whipclaw`, `Shattered_Lash`, `Landslide`, `Blade_Storm`): there the multiplier scales every hit (1.0x per
tier, up to 12x), and those four cannot heavy attack. Whipclaw, 150 damage at 100% Ability Strength, deals
1,800 at 220 hits. Their counter is never below the equipped mods' Initial Combo (Corrupt Charge +30,
Galvanized Reflex +20 per stack); on other melee weapons Initial Combo is not read, so include it in the
combo count. Combo-scaling effects:

- Blood Rush: `+40% critical chance × (multiplier − 1)` — at 12x that is +440%.
- Weeping Wounds: same shape for status chance.

Mods marked `scalesWithCombo` by the parser are multiplied by `(multiplier − 1)`.

### Heavy attacks (`Melee`, Heavy Attack Damage and Wind Up)

```
heavy base   = the weapon's HeavyAttack total (wiki Module:Weapons), in the normal attack's damage split
             = base damage x the class's heavy attack multiplier (Ack & Brunt: 745 = 5 x 149)
heavy damage = heavy base x (1 + damage mods + Killing Blow) x ... x combo multiplier
heavy rate   = 1 / (WindUp / (1 + Wind Up Speed) + 1 / modded attack speed)
```

`--heavy` (Build.heavyAttack) puts `heavy base x combo` in the weapon's profile before any mod,
so crits, status, DoT and the kill time all follow it (`useHeavyAttack` in build.ts). Killing
Blow's "Melee Damage on Heavy Attack" adds to Pressure Point (wiki: Killing Blow). Attack speed
does not shorten the wind-up, only the time between heavy attacks (wiki: Wind Up); Wind Up Speed
(Killing Blow, Melee Elementalist, Amalgam Organ Shatter) shortens the wind-up alone. The GPU
pre-filter mirrors the rate (`P.windUp`, the `heavyAttackSpeed` channel).

- A named mode (Heavy Slam Attack, a "First Heavy Attack" mode) and a glaive's charged throw take
  the combo multiplier alone: their base damage is already that attack's. Killing Blow does not
  touch a glaive's thrown hit, only the explosion (wiki: Killing Blow).
- True Steel's family ("x2 for Heavy Attacks") and a melee riven's Critical Chance count twice on
  a heavy attack (wiki: Melee, Interactions with Heavy Attacks): Ack & Brunt with True Steel goes
  from 44% to 68%.
- Incarnon flat base damage takes the combo multiplier but not the heavy attack multiplier (wiki:
  Melee): Ack & Brunt with Templar's Wrath (+150) at 12x is (745 + 150) x 12 = 10,740.
- A normal attack the wiki gives no HeavyAttack (glaives, Amanata, Arch-melee) keeps the normal
  attack x combo, with a warning.
- Gunblades (Redeemer, Redeemer Prime, Sarpa, Stropha, Vastilok) and Corufell fire their gun on a
  heavy attack (wiki: Gunblade, Corufell; Sarpa: 4x the 175 shot, 700). The snapshot's Ranged
  Attack modes lack the pellet counts that needs, so they keep the normal attack x combo with a
  warning; Corufell's projectile is its Charged Projectile mode.
- Data checks (`tools/lib/heavy-attacks.ts`): Hespar, Pride and Wrath carry the bugged 18x arsenal
  figure in the wiki module; wiki Hespar, Bugs, gives the real total, 1,680 = 6x, set in
  data/weapon-overrides.json (Pride and Wrath by the same rule). Every other weapon whose multiple
  differs by more than 2% from its class's most common one keeps the wiki value and warns: Argo &
  Vel, Tenet Agendus (4x) and Tak & Lug (12x) against Sword and Shield 5x, Cadus 6.54x (Staff 5x),
  Coda Caustacyst 5.47x (Scythe 6x), Hirudo, Coda Hirudo 6.5x and Korrudo 10.7x (Sparring 12x),
  Edun 4x (Polearm 6x), Keratinos 7x (Claws 5x), Prisma Machete 3.92x (Machete 6x), Thalys 2.67x
  (Heavy Scythe 6x), Wolf Sledge 4x (Hammer 6x). Exalted weapons have no class to compare.
- The per-weapon data and the Melee page's class table disagree for some classes: every Dagger and
  Dual Daggers has 2x in the wiki module and DE's export (page: 5x, two 250% hits), every Machete 6x
  (page: 5x), Dual Swords, Tonfa and Warfan 4x (page: 5x). The engine uses the per-weapon data, and
  the zaw defaults (Dagger 2x, Machete 6x) follow it, not the page.
- Zaws: the class default from #24 (Dagger 2x, Rapier 4.5x, Sword, Nikana and Staff 5x, Machete,
  Scythe, Polearm, Hammer and Heavy Blade 6x the total; wind-up per class), `ZAW_HEAVY` in modular.ts.
- shortcut: the swing after the wind-up takes one normal attack's time; there is no data on the
  heavy animation.
- shortcut: every heavy attack lands at the build's combo. Heavy attacks spend the combo; Initial
  Combo, Heavy Attack Efficiency and rebuilding the combo between heavies are not modelled.
- The wiki module and DE's Public Export `heavyAttackDamage` also disagree on a few weapons; the
  wiki is used (exalted: Desert Wind 3,750 vs 2,083, Shadow Claws 2,000 vs 960; Sun & Moon 1,140 vs
  3,420; Thalys 800 vs 5,400; Wolf Sledge 1,036 vs 1,554).

## 8. Incarnon evolutions

Each weapon's tree comes from its "X Incarnon Genesis" wiki page. Perk bullets are
parsed with the same number/target rules as mods, so percentage bonuses and flat base
damage both land correctly:

- `+60% Damage` → additive damage bonus.
- `Increase Base Damage by +51` → flat base damage, distributed over the weapon's damage
  composition and then multiplied by damage mods (verified: Torid 140 Toxin + Serration
  + 51 flat = 506.15 per projectile).

- `Increase Base Status Chance by +12%` → added to the weapon's own stat, before mods multiply it (`base`).
  Sybaris and Despair leave out the word "Base" and mean the same (Sybaris page, patch 37.0.4: "Increased base
  Status Chance").
- `+10% Critical Chance` with the note "Bonuses are added after mods as a flat value" (Phenmor, Laetum, Felarx,
  Onos) → added after mods, like Arcane Avenger (`op: "flat"`): Phenmor's 20% with Survivor's Edge and Point Strike
  is 20% x 2.5 + 10% = 60%.
- Spiteful Defilement → +1x after crit damage mods, while the target has fewer than 3 status types
  (`statusTypesBelow`): the build's own types count, as for Condition Overload. It has to be switched on.

Status chance is per projectile. A line "for Incarnon Form" is the form's own value and replaces the plain one
there, shared by the form's projectiles (Strun and Boar fire one: Strun Prime 46% + 136% = 182%). A bonus the notes
call "divided" is shared by the projectiles of each mode: Vasto's +10% is +1.67% for each of the form's 6, Felarx's
+10% is +2.5% for each of 4 pellets and all of it in the form. Boltor's and Lato's forms fire more than one
projectile too, but their pages say nothing about dividing, so they keep the full value.

The data build stops when a perk's text still holds a placeholder ("+Yx").

Perks whose text describes a mechanic (chaining beams, ammo pooling) are stored as text
and shown in the UI/CLI, but not applied.

Variants (Prime, Wrath, Vandal, Prisma, Mk1, Telos, Rakta, Synoid, Dex) inherit the tree
of their base weapon, because an Incarnon Genesis installs on the base weapon *and* its
variants. That is what turns 25 scraped trees into 54 usable ones.

## 9. Rivens (`Riven_Mods → Attributes`)

```
value = base × disposition × weight × roll
```

- `base` comes from the wiki base-value table, per weapon class (rifle / shotgun /
  pistol / archgun / melee). Bows, snipers and launchers use the rifle table.
- `disposition` is 1.2 for every weapon (the wiki's "default Riven Disposition constant of 1.2x"; per-weapon
  dispositions are retired).
- `weight`: 2 bonuses 0.99 · 3 bonuses 0.75 · 2+malus 1.2375/−0.495 · 3+malus 0.9375/−0.75.
- `roll`: 0.9–1.1, default 1.0 (average riven).
- Rank scales as `(rank + 1) / 9`, matching the 8-rank riven scale.

The wiki (`Riven Mods`, Attribute Value Formula, read 2026-12-22): values are "randomly chosen from a range
between 90% and 110% of the base value, multiplied by the default Riven Disposition constant of 1.2x, and then
multiplied by the following weighted bonus or malus values":

| Layout | Bonus | Malus | Rifle Multishot (base 90%) at its best roll | Rifle Zoom (base 59.994%) as the malus at its smallest roll |
|---|---|---|---|---|
| +2 | 0.99 | - | 117.6% | - |
| +2 -1 | 1.2375 | -0.495 | 147.0% | -32.1% |
| +3 | 0.75 | - | 89.1% | - |
| +3 -1 | 0.9375 | -0.75 | 111.4% | -48.6% |

**Perfect rivens** (the riven picker and `riven: "search"`, #351). Every riven of the four layouts is
enumerated, at most one spliced stat each. The positives are at roll 1.1. The negative is scored at 0.9 and at
1.1 and the better score counts: a stat that hurts ends up at its smallest, one that helps on this target
(less Impact for more Slash procs) at its largest. A negative whose effects never reach the score (the effect
key is empty: zoom, recoil, ammo, projectile speed, another faction) is harmless and shown at 0.9. No layout is
dropped on the claim that a bigger bonus is better: +2 and +3 are scored like the others. The riven search also runs
the best +3 -1 rivens with the negative at 1.1 whatever it does in the plain winner, because a negative that
hurts there can help in the build that forms around the riven (-Status Duration on Tigris Prime). When a round of runs
finds a better build, every riven is scored again in that build and the best new ones run, up to `rivenRounds`
rounds. The best roll of a
positive is taken to be 1.1; a magazine riven could do better at a roll inside the range (#351, 3.4), which is
not searched.

**Stats that do nothing here** (`idleStats`). Rivens whose stats do the same are scored once and are one row
(`equivalent` counts them). Besides zoom, recoil, ammo, projectile speed and punch through these do nothing, whatever the
build's mods are: weak point damage and crit chance with weak point hits off; Impact, Puncture or Slash on an attack
that has none of it (not on Coda Motovore, whose perk reads the bonuses); Magazine and Ammo Efficiency on an
Incarnon form; Magazine and Reload Speed on an attack without a magazine or a reload. A stat that is only useless in
the present build (Status Damage without a ticking status) is still scored: another mod can bring it to life.

**Which stats a riven can roll** (the picker and `riven: "search"`; wiki `Riven Mods`, read 2026-12-22). A riven
the player types in is not checked: it keeps every stat it says it has.

- Never negative, note 1 of the Base Values table: "Positive values only (i.e. these attributes will never be a
  negative trait)". It marks the four elements, Punch Through and Melee Damage (melee only: a gun's Damage can be
  negative), and the combo and initial combo stats, which the calculator does not model.
- Spliced: Orokin, Scaldra and Techrot damage are in the Spliced Traits table with the combined elements and Status
  Damage. "Note that spliced traits will always be positive"; at most one per riven. Corpus, Grineer and Infested
  damage are ordinary stats with a negative side.
- Physical damage, note 2: "Weapons with less than 25% of a physical damage type usually cannot roll that
  respective trait. For example, a Simulor Riven will never have +/- Slash Damage trait. Occasional exceptions
  exist." So the rule covers the positive and the negative, exactly 25% can roll, and "usually" means exceptions the
  page does not list. Such a riven is left out; one the player owns still works.

The page does not say which damage the 25% is measured on. We take the reading that leaves out less: a type is left
out only when it is under a quarter of the total damage (elements included) in **every** attack of the weapon **and
of its variants** (a riven fits the whole family): the arsenal stats, each fire mode, slam attacks and the Incarnon
form. Hek (15 / 65 / 20%) keeps Puncture only; Lex Prime (10 / 80 / 10%) keeps Impact for its form's 33%; Nikana
Prime (5 / 5 / 90%) keeps Impact for its slam. Of the 1,881 weapon and type pairs, the arsenal stats alone would keep
784, all attacks but slams 892, all attacks 1,005, and the variants bring it to 1,041.

## 10. AoE damage falloff

WFCD ships a `falloff: { start, end, reduction }` per attack. The arsenal stat block
counts the radial hit **at the centre of the blast**, so:

```
factor(d) = 1                                    d <= start
          = 1 - reduction × (d - start)/(end - start)   otherwise
          = 1 - reduction                        d >= end

total(d) = arsenal - radial + radial × factor(d)
```

Verified: Kuva Bramma at the centre 2718.9 per projectile, at 4 m 1754.6, at 9 m 717.9
(end 8.3 m, reduction 0.9 → the radial part keeps 10%).

## 11. Flat bonuses, crit spread and arcanes

- **Flat vs multiplicative**: mods scale the base stat (`crit × (1 + Σ)`) while a few
  effects are added to the final value. Arcane Avenger is flat: `30% base + 45% = 75%`,
  not `30% × 1.45 = 43.5%`.
- **Warframe arcanes** go through the same effect pipeline as mods, so their conditions
  (`on_damaged`, `on_critical_hit`, `onWeakPointHit`) use the same stack toggles.
- **Virtuos Forge, Surge, Spike and Trojan** (wiki `Virtuos_Forge`) convert 24 / 48 / 72 / 96% of an amp's
  Void damage by rank; the 98% shown in-game at max rank is wrong. Several share the damage, at most 98%
  together: `base × share / Σ shares × min(Σ shares, 98%)`. On 1,000 Void, Forge and Surge at max rank make
  980 Radiation and leave 20 Void; Forge at max rank with Trojan at rank 2 makes 560 Heat and 420 Viral.
- **Molt Augmented** grants Ability Strength, which is computed *before* buffs are
  resolved, so it raises Roar/Eclipse automatically.
- **Crit spread** (display only, the maths stays on expectations):

```
expected crits   = pellets × critChance
P(at least one)  = 1 - (1 - critChance)^pellets
```

- **Helminth**: the ability dataset carries a `Subsumable` flag; asking for a buff the
  chosen frame cannot have produces a warning instead of a silent wrong answer. The lower values of a
  transferred ability are in section 5.

## 12. Kuva and Tenet elemental bonus

Kuva and Tenet weapons carry a player-chosen element worth 25-60% of **base damage**.
It behaves exactly like innate damage: it is added before anything else, counts as part
of base damage for elemental mods, and joins the combination last (see the hierarchy above).

```
element_amount = base_total × bonus
```

Example (Kuva Bramma, 1026 base, 60% Heat): +615.6 Heat, which then combines with any
Cold mod into Blast — and that changes which element the build actually ends up with.

## 13. Harrow's Covenant (Retaliation)

```
bonus = (5% + 1.50% × damage_prevented/100) × strength     as FLAT crit chance, ×4 on weak-point hits
cap   = 50% on body shots, 200% on weak-point hits
```

Source: https://wiki.warframe.com/w/Covenant ("the combined critical chance percentage is multiplied by
4 on weak point hits"). 1,000 damage prevented is +20% on the body and +80% on a weak point.

Flat means it is added after mods: `10% base × (1 + Point Strike 150%) + 200%`. The
damage prevented is the player's input (`--covenant-damage`); the calculator cannot know it.

## 14. Time to kill

Computed as rates rather than shots so status damage counts: shields first (shield-capable
direct damage plus DoT ticks, Magnetic amplifying both), then health using direct damage plus
DoT DPS. Toxin bypasses
shields (except Treasurer and Hounds). Time comes from the sustained fire rate, which
accounts for the magazine and reload cycle.

**Ammo** (`Ammo → Ammo Efficiency`, `src/engine/ammo.ts`): a magazine lasts magazine / cost shots,
cost = 1 − Ammo Efficiency. Sources add up to the 75% cap; Energized Munitions multiplies on top;
a beam's own rounds per tick multiply too (`ammoCost` 0.5, wiki `Continuous Weapon`: "Consumes 0.5 ammo per tick of damage",
each weapon from the wiki's weapon data; Ignis, Ignis Wraith and Embolist stay at 1 until checked in game, #464);
the Incarnon form ignores it all. Infinite Ammo (and timed efficiency) buffs count by uptime from
their event spacing (a weak-point kill per kill time, a hit per pellet): refreshing ones
1 − (1 − chance)^(duration / interval), others duration / (duration + interval / chance), iterated
with the kill time. Sources: riven stat, Velox (40% with Protea), Magnus/Akmagnus Prime, Athodai
(Prime), Dual Toxocyst, Knell (Prime), Perigale (Prime), Brain Storm, Skull Shots, Zazvat-Kar,
Arcane Pistoleer, Akimbo Slip Shot, Primary Crux, Primary Compression, the Braton/Boltor/Bronco/
Dera/Felarx/Laetum/Lex/Lato/Vasto Incarnon evolutions. AX-52 (hip-fire). Picked buffs (max rank):
Void Fuel (Focus, +40%, `void-fuel`), Zid-An Haras (`zid-an-haras`: +48% on Warframe weapons after
Tauron Strike, +18% on amps), and, amps only, Vikla-Safor (`vikla-safor`: +30%, plus +30% Fire Rate)
and Astral Bond (`astral-bond`: +30%). Tektolyst Artifacts and companions have no slot in a build, so
they are buffs. Amps: their energy is the magazine, so Ammo Efficiency stretches the pool the same
way, under the same 75% cap (wiki: Update 44.1.3); Eternal Logistics adds +12.5%/rank after a Void
Sling (the `onVoidSling` condition). Eternal Onslaught counts for its share of shots (crit is per
shot): fire = magazine / cost / fire rate seconds, the last 25 / pool of them at or below 25 energy;
the buff holds through the delay and the refill back over 25 and ends 8 s later, so
max(0, 8 − refill × (1 − 25 / pool)) seconds carry into the next magazine. Share =
min(1, 25 / pool + carry / fire); 0 at cost 0 (the pool never drains). Not modelled: the relic
Reactant buff (a mission pickup with no duration on the wiki).

**Fight simulation** (default in calc, search, brute force, batch and the API; `--no-sim` turns
it off): `src/engine/simulate.ts` walks the fight in steps of 10 ms or finer on expected values. Shots follow
the magazine and reload; each shot adds expected procs (none while Overguard is up); every status
keeps its own stacks for its duration (Status Duration stretches it) and feeds back into damage:

A **run of kills** (`kills`, default 10) simulates that many identical targets in a row: each starts
with fresh statuses and the trigger where the last kill left it (pulls left in the magazine, or the
reload still to wait), and the time reported is the run's mean. A single kill that lands at the end
of a magazine pays a whole reload, a jump of up to ~12% (Soma Prime vs Bombard) that has nothing to
do with the build; in a run the reload is shared by the kills it serves. The ranking estimate
(`steadyStatus`) walks each kill from its own phase of the magazine cycle (`ResolvedBuild.startPhase`);
the GPU proxy takes the pulls the first kill needed, N times over, through the magazine cycle.

| Status | Effect | Duration, cap |
|---|---|---|
| Viral | +100%, then +25%/stack damage to health (to +325%) | 6 s, 10 |
| Corrosive | −26%, then −6%/stack armour (to −80%; Emerald shards allow more) | 8 s, 10 |
| Heat | refreshes all stacks; strip ramps 15/30/40/50% per 0.5 s, decays 50/40/30/15/0% per 1.5 s; ×(1 − strip) after Corrosive; ticks from 1 s | 6 s |
| Magnetic | +100%, then +25%/stack damage to shields and Overguard | 6 s, 10 |
| Cold | +0.1, then +0.05/stack critical multiplier (to +0.5), additive after mods | 6 s, 10 |
| Puncture | +5%/stack critical chance (to +25%), additive after mods | 10 s, 5 |
| Tau | +10%/stack status chance | 8 s, 10 |
| Bind, Marrow, Rend | none on kill speed: they take their share of the status rolls only | — |
| Blast | 30% of the hit's base damage, 1.5 s after the proc | — |
| Slash, Toxin, Electricity, Gas | one tick per second; Slash/Toxin from 1 s, Electricity/Gas at once; Gas at most 10 stacks | 6 s |

**Spread to a group** (`targets` > 1, simulation on; wiki: Electricity, Gas, Blast Damage): every
Electricity tick (3 m) and Gas tick (3-6 m) also hits each neighbour, and Blast stacks still pending
at the kill detonate at 300% instead of 30% (5 m). `SimulationResult.spreadDamage` is that health
damage per neighbour, counted from the first tick: a tick hits the neighbours while the target's
shields are still up too (#352; until then the spread started only once they were gone). Each kill leaves the others with a share c = spread / health gone, so enemy j
needs 1 - j c of a kill and `groupTimeToKill` = time to kill x sum of those. Neighbours are taken
as identical and in range; the Blast burst at 10 stacks is not modelled. Without the simulation
the steady estimate uses the Electricity and Gas dps over the kill plus 1.5 s of pending Blast.
Objective `group` (search, brute force, Find tab, CLI/API `--objective group`) ranks by
`groupTimeToKill` for 5 enemies (`GROUP_SIZE`); the GPU pre-filter still ranks by single-target
time to kill, and the exact pass on its shortlist re-ranks by group time.

A tick is seeded when it procs (crit, location, faction, status damage of that hit) and lands
through the target's state at that moment. Heat on expected values: a chain is alive with
probability `1 − e^−W` (W = expected procs in the window). Continuous weapons ramp from 20% (Phage
70%, Embolist 30%, Convectrix 60/80%, Ignis 35%, Tenet Cycron 30%) to full damage over 0.6 s and decay 0.8 s after stopping.
Fights longer than four times the steady-state estimate (two hours at most) keep that estimate.
Searches rank every build with a fast estimate of the same fight and simulate the best few
hundred for the final order. The estimate puts the target's state `t` seconds in from the pulls
fired by then (a magazine at the fire rate, then the reload): each stacking status holds the
procs of its last duration up to its cap (Viral, Corrosive, Puncture, Cold without the freeze,
Tau), Heat strips 15/30/40/50% at 0.5/1/1.5/2 s, and a DoT deals the share of its ticks that
procced inside its window (Slash, Toxin and Heat from 1 s, Blast 1.5 s late). The window of a
ticking DoT is its tick count, not its duration: a proc ticks once a second whatever its duration,
so Status Duration only adds whole ticks (wiki: Damage over Time). The kill falls where
`∫ dt / ttk(state at t)` reaches 1, summed over time steps (midpoint rule, with the pulls of each
step). The steps depend on the time alone, never on the build (#352): 0.05 s first, each 1.6×
the last, none longer than the fight so far nor than max(0.5 s, t / 8), and cut at 1, 1.5 and
1.75 s (the DoT delays and Blast) and, with a Heat chain only, at Heat's strip steps. The
stacking statuses are averaged over each step's pulls (the hits land only while the trigger
fires) in closed form, and a beam's DoT takes the ramp of the fire that seeded its procs, not of
the step's own fire. After 8 s × status duration + 1.5 s nothing changes; the steps go on to the
kill (at most 48), then the rest runs at the settled rate. On random builds of six weapon/target pairs it lands within 1.5–3.6% of the
simulation on average and ranks them with a Spearman correlation of 0.997–0.999 (the earlier
estimate, stacks at their cap from the first shot: 16–38% and 0.90–0.99).

### Which stats only ever help (#352)

The brute force's pruning (#351) needs to know which stats can only lower the steady time to kill.
Survey: each of 8 weapons (Soma Prime, Hek, Lex Prime, Nikana Prime, Ignis Wraith, Lanka, Kuva
Bramma, Acceltra) with its best 7-mod build and a one-stat riven raised from 0 to 300% in steps of
3, against Heavy Gunner, Corpus Tech, Ancient Healer and Corrupted Bombard (Steel Path, level 150),
each drop checked against the simulation.

- **One kill: more never hurts** for damage, multishot, crit chance, crit damage, status chance,
  fire rate, magazine and reload (left over: under 0.1%, the kill step's shrink tolerance and
  rounding). The estimate's own flaws that broke this are fixed: the DoT window counted the
  stretched duration instead of the ticks, the time grid moved with the stats, the settled skip
  started its last steps at a time that moved with Status Duration, a beam's DoT took the ramp of
  the step's own fire (Ignis Wraith, +144% Fire Rate 1.1% slower than +141%), and a shrunk kill step
  that fell just short added a step.
- **Real exceptions (the game does it too):**
  - Status Duration slows Heat's armour strip ramp (+100%: each step 1 s instead of 0.5 s; wiki:
    Heat Damage) and stretches Blast's 1.5 s fuse (wiki: Blast Damage). Kuva Bramma: up to 0.14%.
  - A new damage type takes a share of the status rolls (wiki: Status Effect, weights by damage
    share): a small Cold, Toxin or Electricity on Nikana Prime's Slash build costs up to 2.3% (the
    simulation 2.3% too) until it is big enough to pay for its own procs. Impact, Puncture, Slash
    and Viral do the same, and damage quantization moves the shares in steps.
- **A run of kills** (`kills` > 1, the default 10): each kill starts where the last left the
  magazine, and a kill that starts at a reload pays it (Soma Prime: 18.3 s against 15.8 s
  mid-magazine). Anything that changes the kill time moves those phases, so the run's mean is not
  monotone in fire rate, magazine or reload (up to 4.0% for Acceltra's fire rate and 6.4% for
  Lanka's magazine in the steady estimate; the simulation has the same kind of drops, at other
  steps). In the survey damage, multishot and crit damage never dropped, but nothing proves that
  either.

`tests/steady-monotone.test.ts` pins each fixed case.

**Which stats only ever help (#351).** None is proven, so the brute force prunes nothing on "more of
this stat is never worse". Measured on the steady estimate (Soma Prime, Hek, Tigris Prime, Nikana Prime,
Dread vs Bombard 150; 60 random six-mod builds per stat, weapon and objective, one stat raised by
1-60 points):

| Stat | Largest drop in score | Where |
|---|---|---|
| Damage | 7.6% (kpm), 2.5% (dps), none in ttk | Hek, Soma Prime |
| Multishot | 0.06% (kpm) | Hek |
| Critical Chance, Critical Damage | 2.3% (dps), 0.09% (dps) | Hek, Tigris Prime |
| Fire Rate | 6.6% (dps) | Dread |
| Magazine, Reload Speed | 2.3% (dps), 11.3% (dps) | Soma Prime |
| Status Chance | 1.4% (ttk) | Hek |
| Status Duration | 12.5% (kpm) | Soma Prime |
| Heat, Cold, Toxin, Electricity | 34% (ttk, Heat) | Nikana Prime; each weapon has a case |
| Impact, Slash | 6.5% (ttk), 16% (kpm) | Hek, Nikana Prime |

Two causes. A stat that kills faster moves the later kills of the run to another phase of the magazine
cycle, so a reload can land in one more of them. And a new or larger damage type takes status rolls from
the others. A stat with no drop in this sample is unproven, not proven.

What is proven is about time, not stats: a run of kills only gets longer. ttk scores at most
1.0001 × kills / seconds and kpm at most 60 × kills / seconds, so once the kills so far take longer than the
last build worth keeping allows, the rest of the run cannot matter (`src/engine/pruning.ts`).

dps works the same way: a run of n kills reports `pools × n / seconds`, where `pools` is everything one kill has
to take (overguard, shield, health), so a longer run is a lower dps. One case is different: a run with a target that
never dies reports the rate it hits at instead, and that can be high. A target never dies only when a layer takes no
damage at all, which could also start in the middle of a run when on-kill stacks fall. So an estimated dps run counts
as below the floor only if the build also kills with none of those stacks (`killsAtAnyStacks`); all on-kill values in
the data are positive, so what kills at none kills at any number. Otherwise the build is priced in full. A simulated
run is given up only after a kill, and its mean is taken over the kills it made, so it needs no such check.

An all-rounder set scores 1 / the combined ratio, each enemy's ratio being its best score / the build's. No ratio
is negative, so the enemies priced so far already limit the score, for the weighted mean and for the worst enemy
(`RatioBudget` in `src/engine/enemy-set.ts`). A build is given up once they alone use up what the last build worth
keeping allows, and each enemy's own run of kills gets the seconds that are left. On mission objectives, and
on one kill, only whole enemies are skipped. An enemy not priced yet counts with the least the leaf ceiling proves for it
(`src/engine/set-key.ts`), or with nothing: a build can beat an enemy's best, so its ratio there can be below 1. That also makes the order of the enemies free. The search starts with
the one whose ratio grows fastest per millisecond.

**A run that cannot be fast enough (#407).** Which stat helps does not matter here: this is about one
build and the statuses it causes itself. Before the first fight of a run of kills is priced, the fewest
trigger pulls the run can take are compared with the pulls the trigger fires in the seconds allowed
(`src/engine/run-bound.ts`, `pullCeiling` in `damage.ts`).

1. *The most a pull can deal.* The steady estimate prices every step from the same build at some number of
   Viral, Magnetic, Corrosive, Puncture, Cold, Tau and Heat stacks. Each only adds damage and has a cap: its
   own, and the procs of the most pulls that fit in its window. The hit with all of them at that cap is at
   least any step's hit. On-kill stacks count at their cap, if they change nothing but crit, multishot,
   status chance and the damage of all types alike.
   That is held against the build the run starts with and against the build without stacks, because a long fight
   loses them; nothing is claimed for Secondary Enervate when the stacks move the multishot (its
   crit chance can peak between two stack counts), nor for a Gas proc that only a crit causes.
2. *Ticks.* A proc is counted with all its ticks, on whichever layer they do most. Heat stacks tick until
   the kill, so a pull's Heat grows with the length of its fight.
3. *Layers.* A pull's hits land on one layer and its ticks perhaps on another. For any weights w, a pull is
   worth at most max(direct × w) + sum over the timing classes of max(dot × w) + T × max(heat × w) and a kill costs
   sum(pool × w), so their quotient is a minimum. The ticks count by timing class (Electricity and Gas tick at once,
   Slash and Toxin a second later, Blast lands once after its fuse): statuses of one class share their layers, two
   classes need not. Until 2026-12-24 all ticks shared one maximum, and a pull whose Electricity broke the shields and
   whose Slash then killed past the armour was worth more than "the most": a run of 6.75 s was "proven" to take
   10.02 s (tests/run-bound-layers.test.ts). Heat has a maximum of its own: a proc can tick on the shields first and its Heat on the
   health later, which one maximum over dot + heat × T does not cover.
   Toxin that bypasses the shields can kill while shields are left, so against such a build the shields
   weigh nothing (#418): the kill then costs only the Overguard and the health.
4. *The whole run.* The trigger never stops between kills, so the run fires pullsBy(seconds) pulls. With the
   weights fixed the minimum per kill is cost / (a + b × T), convex in the fight's length T, so the run's mean is
   at least the minimum at the mean length, seconds / kills (Jensen).
5. *Where a fight ends.* A fight ends once the pools left sum to 0.1% of their total. That is 0.1% of the summed
   pools, not of the weighted cost: with 15 times the health as Overguard it is 1.5% of the health. The minimum
   takes the most that can be left off the cost, layer by layer from the health back (`leftUndone`). A kill found
   as a root is off by up to a millionth of its step, so the run is credited with that little more than the pulls
   it fired (`creditedPulls`).

6. *The rest of a run.* The same holds after every kill: the kills left need their fewest pulls, and the seconds left
   fire at most what they would with a full magazine, the best point of the cycle to start from. A run is given up
   as soon as the rest cannot fit. The idea is early abandoning with a bound on the part not computed yet
   (Rakthanmanon et al. 2012, "Searching and mining trillions of time series subsequences", section 4.1.4).
7. *Best first.* The same minimum also orders the walk. The time at which the fewest pulls needed and the pulls
   fired meet is a proven minimum for the run's seconds (`fewestRunSeconds`). The walk collects up to 65,536 sets
   of mods (`BEST_FIRST_BLOCK` in `bruteforce.ts`), gives every slot order of each set its minimum (one hit, the
   one the ceiling costs), sorts the orders by it and prices them in that order (`priceBlock`). Orders already past
   what the floor allows when the block starts are counted and left out of the sort. A run longer than
   the floor allows scores below the floor (`secondsAllowed`), so once an order's minimum reaches what the floor
   allows, that order and every later one of the block are below the floor, and none of them is priced. An order
   also has to beat the best order of its own set; one whose minimum rules that out is not priced either. Orders
   nothing is proven for are priced after those.
   For time to kill and kills per minute a cheaper and lower minimum stands in front (`leaf-ceiling.ts`, #507), read
   from the sums of the mods' bonuses without resolving the build. An order that has it is
   sorted by it and priced by it; the exact minimum is only worked out for orders without one (#522).
   The order of pricing cannot change what is kept. An order is only dropped when its score is proven below the
   floor or below another order of its set. The floor is never above the score of the last build kept at the
   end. A set is in the list once, by its best order, and of equal orders by the first in the set's own sequence,
   whichever was priced first. Equal scores of different sets are ordered by the mods' names, not by arrival
   (`byScore`). So the block size, the number of shards and thread timing change how much is priced and never the
   result; `block: 0` is the walk in tree order, and `tests/best-first.test.ts` compares the two.
   The minimum is asked for runs of up to the seconds the floor allows when the block starts (16,384 s while
   there is no floor): a run proven longer than that needs no closer number, and the floor only rises.
   The idea is the optimal multi-step search of Seidl and Kriegel 1998 ("Optimal multi-step k-nearest neighbor
   search"): with a cheap lower bound and an expensive exact value, take the candidates in order of the bound and
   stop when the bound passes the k-th best exact value. Blocks keep the memory fixed (some 15 MB a thread); a
   tree larger than one block starts each later block with the floor of the blocks before it.
   An all-rounder set goes by the least part of its budget an order spends instead of by seconds (`set-key.ts`).
   Not used where there is no such minimum: without pruning, the mission objective, one kill, sets scored by dps, and
   searches without the status build-up. They walk in tree order.

8. *The riven picker's floor.* The picker (`riven-picker.ts`) gives a riven's runs up below its last row kept, like the
   walk. Three things raise that floor or save scoring, none of which changes a row that is read:
   - *Likely best first.* From 1,000 effect groups on, each stat is scored once on a riven of its own, a riven's
     guess is the sum of its stats' gains, and the groups are scored in that order (`likelyBestFirst`). The guess proves
     nothing and decides nothing but the order: a riven is only given up below the floor, and the floor is never
     above the last row kept.
   - *The shortlist's floor.* The riven search takes the best row of each set of positives until it has its number of
     sets, leaving out rivens that have run (`shortlist`). So it never reads a row below the best open row of the last
     of those sets, and the picker takes that as the floor (`BestSets`). It knows a set only by rows already scored,
     so its floor is at most the true one. The rows of a riven search therefore end earlier than the picker's own.
   - *Locked stats.* Beside a mod with "Fire Rate cannot be modified" (Cannonade) or "Multishot cannot be modified"
     (Acuity) that stat of a riven does nothing, so rivens that differ only in it are scored once per set of kept mods
     (`lockedScore`). Where the riven replaces the mod the stat counts and is scored. Such rivens stay rows of their
     own, because the brute force may drop the mod.

   Three further bounds from one fight of a run (the fight with the fewest pulls, the shortest fight, the fight from a
   full magazine) are proven, repaired or refuted in appendix B of `docs/performance_research.md`. Every
   steady run with a time limit uses the first two (`oneFightTooLong`): the brute force's walk, the quick search and
   the riven picker. `HitOptions.fightBounds: false` turns them off. The walk asks both with the
   numbers of the leaf ceiling first, before the build is resolved (`leaf-ceiling-fights.ts`; appendix C, section 22 there).
   For a group (`targets`) a build that spreads nothing clears in as many kills as there are enemies, so the
   limits of a resolved build are asked about the kills' share of the seconds (`group-share.ts`; appendix C, section 23 there).
   One that spreads by Electricity, Gas or Blast procs is also asked whether the clears left fit, each taking at least what its
   shortest kill and the most its pulls can spread allow (`fewestClearSeconds`; section 24 there).
   On-kill stacks may raise the fire rate of a trigger that never reloads, spools up or ramps up (Berserker Fury); the pulls
   are then counted at the caps' fire rate (section 25 there). Any other fire rate that changes with kills has no limit.

A crit multiplier under 1 (a riven with negative Critical Damage) is read as 1: a hit never falls when the multiplier
rises. Nothing is claimed for such a build in a run with on-kill stacks, for a bonus for not critting (more crits could
deal less), nor against an enemy with damage attenuation. `tests/run-bound.test.ts` checks the claim against real runs.
Until 2026-12-23 the 0.1% was taken off the weighted cost: a Stug against a level 5 Corrupted Heavy Gunner with
13,372 Overguard runs two kills in 127.622 s, and 127.639 s were "proven".

**A room that cannot be good enough (#492; full proof and its assumptions in docs/performance_research.md, appendix D).** Before the first fight of a
mission room is priced, the most the room can score is compared with the last build worth keeping (`src/engine/room-bound.ts`,
`mostSteadyRoom` in `damage.ts`, `roomBelow` in `pruning.ts`). The run bound above does not carry over: a room reads each fight off
the curve that began at the nearest phase of the magazine cycle, and when all kills of the run fit in one magazine no curve
has a reload in it. So the damage is added up instead.

1. *Damage taken.* Count every enemy's health as 1. A layout scores `K + p` (kills, and the share dealt of what the last target had
   left), which is at most the sum of all health taken off anyone, by shots or spread.
2. *One pull.* A share `x` of an enemy costs at least `x × c`, `c` being the cheapest of the Overguard, the Overguard and shields, or
   everything, per point of damage (Toxin past the shields: also Overguard and health alone), less the 0.1% a kill may leave.
   A pull is worth `v(T) = (a + b × T) / c` of an enemy, `a + b × T` as in the run bound, times the range falloff `f`.
3. *Between steps* the room reads a straight line. Its ends satisfy (2), so it does too, with `T` taken a longest step later and the
   pulls by a concave bound: `min(fire rate × T, sustained rate × (T + idle seconds of a cycle))`.
4. *Heat.* A fight takes at most 1 off its target, so `v` at the first length that could kill it whole is enough for every fight.
5. *Spread.* A pull's procs count whole on every spot in the radius: Electricity 3 m, Blast at 300% 5 m (at the fire rate where the
   room reads between two fights, and one pull more per fight where a Gas cloud can end a fight early), Gas the largest cloud: the
   target's ticks, the cloud left behind, and its merged +1. A chaining beam takes a fixed multiple of what its target lost.
6. *All fights.* `n` fights in 60 s have at most `min(fire rate × 60, sustained rate × (60 + n × idle))` pulls, spent on the best
   targets first, each until it is dead.
7. *How many enemies.* Assume at most `N` kills: if the sum over the first `count + N` spots is below `N`, no room passes `N`. The answer
   bounds `K`, so the sum is taken again with fewer fights and spots.
   A search only needs to know whether a room stays below the score to beat, so one `N` is tried, 1.5 times that score (32 to 512).
   If the room may reach it, nothing is said and the build is priced as before.

Nothing is claimed for swings, explosions, Melee Influence, Exodia Force, residual zones, overspheres, Secondary Irradiate, simulated
or plain rooms, a room without respawns that could be emptied, or where the run bound says nothing.

**A simulated run that cannot be fast enough.** The final order simulates every slot order of a kept build, and an
order far behind the build's best was still stepped until its seconds ran out (#414). The same count of pulls drops it
before its first step, with a ceiling read from the simulation itself (`KillSimulation.ceiling` in `simulate.ts`,
`stepsTooLong` in `damage.ts`). The simulation steps expected values and draws nothing at random, so this is a claim
about one fixed computation, with nothing averaged away.

1. *One step.* A step fires `p` pulls and deals `p × multishot × crit × faction × beam ramp × Σ landed × modifiers` on
   the layer that is up. Every factor that moves is read from the target's state: Viral, Magnetic, Corrosive and the
   Heat strip, Cold and Puncture (crit), Tau (status chance). Each is a capped sum of the procs of a window of steps.
   A window of `n` steps in a fight of at most `T` seconds holds at most the pulls a full magazine fires in
   `min(n × dt, T)` seconds, and the procs of a pull only grow with Tau and with the crit chance (a forced proc on a
   crit). The ceiling calls the class's own `rollProcs`, `directHit`, `armorNow` and `profileCrit` once, with every
   state at that most, the beam at full, no Overguard immunity, the target frozen where 10 Cold stacks can be reached
   and every Debilitate proc on 10 stacks. Each of them only grows with those states when a crit deals at least 1x and
   there is no bonus for not critting, so no step deals more per pull. The procs of Encumber, Scourge, Cryogenic, the
   Archon shards and Internal Bleeding are part of `rollProcs`, and Cascadia Empowered's damage per proc lands with the hit.
2. *Ticks.* A proc comes due once at each of its tick offsets, each time through the state of that step, and Blast
   lands once. A Heat tick is at most the summed seeds of every Heat proc of the fight so far, each second: a pull's
   Heat is at most its seed × the seconds of its fight.
3. *Damage no pull pays for.* While any Heat or Gas stack is up its merged tick adds one unit each second, whoever
   fired; and when the Overguard or the shields break, Magnetic deals 3% of that pool per stack. Both come off the
   cost of the kill, at the most they can be (10 Magnetic stacks, every second of the fight).
4. *Layers.* As for the estimate, with one difference. A step's damage is split over the layers by the share of the step
   each one lasts, and the ticks of one pull come due in different steps: its Electricity may tick on the shields and
   its Slash on the health. So each status counts on the layer where its ticks weigh most, a sum of maxima, not one
   maximum of sums. Toxin ticks pass the shields as Toxin hits do, and the shields then weigh nothing.
5. *The trigger.* `firing` is the magazine cycle that `pullsBy` counts, and it never stops between kills. A kill at
   `T` lies inside the step that kills, and the next fight starts from the trigger as the end of that step left it. So
   `d` kills that take `S` seconds were fired from a trigger that ran at most `S + d × dt` seconds from a full magazine.
6. *The run.* With the weights fixed, the pulls of a kill of length `T` are at least
   `(cost − free − perSecond × T) / (a + b × T)`, which is convex and falling in `T`, so `d` kills need at least `d` times
   the value at their mean length (Jensen). A simulated run is scored by the mean over the kills it finished, which
   may be fewer than asked for. The run is therefore dropped only if, for every `d` from 1 to `kills`, `d` kills in
   `d × allowed / kills` seconds need more pulls than the trigger fires in `d × (allowed / kills + dt)`: then the first
   `d` kills take more than their share of the seconds, whatever `d` the run ends at.
7. *A fight the simulation does not finish.* When the first fight outlasts the horizon, the hit reports the steady
   estimate instead. A run is only dropped when that estimate is slower than allowed as well.

Assumed, not proven: on-kill stacks the run earns (Galvanized mods, Merciless) count at their cap, checked at both
ends as for the estimate (the stacks change nothing but crit, multishot, status chance and the damage of all types
alike), and taken to grow evenly in between. Nothing is claimed when the build changes inside a fight in any other
way (arcanes that build up on procs, crits or hits; reload buffs), for Peacemaker, whose pulls and damage ramp with
the shots fired, nor for a crit multiplier under 1 or a bonus for not critting. `tests/simulated-run-bound.test.ts`
checks the claim against simulated runs; 3,725 random runs (random weapons, mods, arcanes, 16 enemies with armour,
shields, Overguard and bosses, levels 1 to 250, 2 to 20 kills) had no run dropped at the seconds it takes, and 68 of
them were dropped at 99% of those seconds: where statuses add little the minimum is nearly exact.

**A kill that repeats an earlier one.** The kills of a simulated run differ only in the stacks they start with and in the trigger: shots
left, seconds of a reload left, time since the last reload. A fight counts its time from 0, and a step reads the trigger only through the
seconds it fires (`Trigger.firing` in `simulate.ts`) and through on-reload buffs. So, by induction over the steps: with the same stacks,
no on-reload buffs, and the same seconds fired in every step, two fights are the same in everything but the trigger they leave behind.
`RunFights` replays the trigger alone and compares every step's seconds as floats, so rounding is covered too: a 10 ms step split by a
melee "reload" of 0 s fires a last bit more or less about once in 50 times, and that fight is stepped.

## 15. Hit location (`Enemy_Body_Parts`, `Critical_Hit → Critical Headshots`)

```
head  multiplier = (base + 1.5 × Σ weak point damage) × (1 + Σ headshot multiplier)
      base = 3.0 (1.5 for the Murmur and the Techrot), or a replacement such as Sonar's
      crit chance += base crit × Σ weak point critical chance
      head crits: 1 + tier × (2 × CD − 1)   → average 1 + CC × (2 × CD − 1)
body  multiplier = 1 + Σ bodyshot damage   (Meticulous Aim −45%)
```

Some shots have no headshot bonus (wiki, each weapon's page: "Has a headshot multiplier of 1x"; #475): Arca Plasmor, Tenet Arca
Plasmor, Alternox, Alternox Prime and the kitgun chambers Catchmoon and Sporelacer; the semi-auto shot of Fulmin and Fulmin
Prime; Nataruk's charged and perfect shot; Nunchasa's alternate fire; Stropha's shockwave (ranged and heavy attack); the
Incarnon forms of Lex, Paris and Dread and their variants (`PLAIN_HEADS`, traits.ts). For these
- the base is 1.0 against every faction, and crits are not doubled "even if the headshot multiplier is raised" (Critical Hit);
- Weak Point Damage does not count: such projectiles "will not gain increased damage from this mod" (Primary Acuity; the same
  on Sporelacer's page);
- headshot multipliers count (Primary Deadhead: "a 1.3x headshot multiplier"), and so do weak point critical chance and
  everything a headshot triggers.

Assumed: a marked weak point (Sonar) keeps its own multiplier with these shots; the wiki does not say.

Verified against the wiki's worked example: `(3 + 1.5 × (3.5 + 0.75)) × (1 + 0.3 + 0.4) = 15.9375`.
The multiplier and head crits carry into status ticks.

Radial damage gets no headshot bonus and triggers no headshot conditions (Update 32, wiki
`Area_of_Effect`):

- A radial attack aimed at the head is a body hit: an `AoE` mode (kitgun explosions, slams,
  launcher explosions), or with no mode named the weapon's first attack when that is radial
  (Talons, Glory, Stug, Balefire Charger).
- A direct hit with its explosion in one profile (the default of Ogris, Kuva Bramma, Kuva Zarr,
  Gaze...) is a headshot on its direct share `s` (share of base damage, the same one Condition
  Overload uses) and a body hit on the rest:
  ```
  location   = s × head + (1 − s) × body
  head share of the damage  w = s × head / location
  crit       = w × average crit (head chance, doubled tiers) + (1 − w) × average crit (body)
  ```
  Ogris (100 Blast rocket + 600 Blast explosion) at the head: 100 × 3 + 600 = 900, not 2,100.
- An Incarnon form with an explosion is split the same way, and its AoE modes fire the whole form, direct
  hit included (#477). Laetum's form (100 + 300) at the head: 600, not 1,200. With `aoeDistance` the explosion's
  share shrinks with its falloff.
  Not Burston and Burston Prime: their forms count as a headshot as a whole until the in-game check (#486).

The GPU pre-filter mirrors the split (`headShare`).

## 16. Conditional effects and stacks

Each effect's cap is the "Stacks up to Nx" of its text; DE's Public Export (`ExportUpgrades`,
`ExportRelicArcane`) is checked against the snapshot by `npm run public-export` (all 108
conditional effects agree). An effect without a cap does not stack and counts once. Modes:
`custom` reads the conditions (`--stacks onKill=12`), `none` turns every conditional effect off,
`max` puts each at its cap, with weak-point conditions only on head hits. In `custom` with head
hits, the weak-point *hit* triggers the player left unset (Dual Toxocyst's Frenzy, Arcane Rage,
Primary Crux, Headcracker) are on at their cap as well, since every shot triggers them; weak-point
*kill* triggers (Deadhead, Overdrive) still need their condition. `--source-stacks`
pins one source. Max-rank passives that DE repeats on their own line (Merciless' reload,
Deadhead's headshot multiplier) are unconditional.

**On-kill stacks over a run of kills (#357).** A run (`kills` above 1: the steady estimate and the
simulation) earns the stacks of the weapon's own mods and arcanes with a plain on-kill effect and a
duration (Galvanized Chamber, Aptitude, Shot, Savvy, Diffusion, Hell, Acceleration; Primary and
Secondary Merciless): kill 1 starts with `onKill` (the field, default 0), and each next kill starts
with what the last fight's timer left plus one, up to the cap. A kill resets the timer; when it runs
out one stack is lost and it starts again (wiki: Galvanized Chamber). The simulation re-resolves the
build at each stack change; the steady estimate prices each fight at its starting stacks, or at its
mean stacks when it outlasts the timer; the GPU pre-filter prices the whole run at each source's mean
stacks over it. A pinned count (`--source-stacks`), stack mode `none`, headshot/melee/ability kills
and Warframe sources keep their counted stacks, and a single kill fights with `onKill` as before.

## 17. Primary Compression (`Primary_Compression`)

While aiming the radius drops to 20%: `bonus = (0.5 + 0.1 × rank) × 0.8 × radius × effectiveness`,
radius after radius mods. Per-attack radius, effectiveness and whether the bonus multiplies or
adds to Serration come from the wiki's table (`npm run compression`). Kuva Bramma: +664%, or
+956.16% with Primed Firestorm, as the table lists. A row belongs to one attack (Morgha's shots 3 m, its mortar
12 m; Cedo's only row is its alternate fire): the one with the radius of the explosion the attack fired sets off. An attack
without a row gets no damage and no Ammo Efficiency (#566). Where the weapon data has no such radius, `COMPRESSED_ATTACKS` names the attacks.
Archguns take their "(Atmosphere)" row, as they are calculated for the ground (#470).

The rows marked "Bugged" (Shedu, Bubonico, Coda Bubonico, Trumna, Trumna Prime; #467) lost the damage bonus and keep the
Ammo Efficiency ("always granted based on radius lost"). Their radius is the one the table gave before. Assumed: with no
bonus the radius in the room does not shrink either; the page does not say.

## 18. Archon Shards (`Archon_Shard`)

Five slots, Tauforged ×1.5. Crimson: +25% Melee Critical Damage / Primary Status Chance /
Secondary Critical Chance, +10% Ability Strength (added only to a strength derived from frame
mods). Violet: Primary Electricity `+30% + 10% × (Crimson + Azure + Violet shards)`, joining the
elements like an innate one; +25% Melee Critical Damage, doubled over 500 Energy (condition
`energyOver500`). Topaz: +1% Secondary Critical Chance per Heat kill, 50 stacks (`onHeatKill`).
Emerald: Toxin status +30%; Corrosion cap +2 (+3 Tauforged), each extra stack −6% armour.
Violet, Topaz and Emerald (`abilityDamage`, the `ability` command only): +10% Ability Damage on an
enemy that already has Electricity, Radiation or Corrosion; shards add up whatever their colour, and
the sum multiplies Ability Strength.

## 19. Sniper rifles (`Sniper_Rifle`)

Each zoom level has its own scoped buff (wiki table, `npm run snipers`, `--zoom N|max`). Shot
Combo: `1.5 + 0.5 × floor(log3(combo / minimum combo))` once the combo reaches the minimum
(`--sniper-combo N`); it multiplies the shot and its status ticks.

## 20. Mod capacity (`Polarity`)

A matching slot halves the cost (rounded up), a slot of another polarity adds 25% (rounded up).
Matching mods take the weapon's polarised slots, the rest the unpolarised ones, and any overflow
sits mismatched; Forma goes where it saves the most drain.

## Calibration result (2026-10)

Validated against an independent calculator (Overframe) on a real Haalvu build:

| Stat | Overframe | wfcalc |
|---|---|---|
| Multishot | 1.80 | 1.80 |
| Critical chance | 75% | 75% |
| Critical damage | 5.5x | 5.5x |
| Status / projectile | 45.6% | 45.6% |
| Fire rate | 17.55 | 17.55 |
| Tau damage | 87.5 | 87.5 |
| Heat damage | 131.2 | 131.2 |
| Total (Aptitude active) | 393.5 | 393.5 |

That exercise found two real bugs: fire modes with an empty export damage dict resolving to
zero, and "Direct Damage" being merged into the base-damage bucket.

## Calibration

`npm run calibrate` compares public Overframe builds against wfcalc field by field using the
game's own modifier keys. Latest runs: **170/200** and **222/250** builds match.

`npm run audit` goes further: it looks for *causes* rather than counting symptoms (failure
rate per weapon category and per field, mods over-represented in failures). Its 250-build
sweep found that all 28 mismatches belong to four weapons — one field each — so the engine is
consistent across the other ~618.

Two cheap mechanics it surfaced, both now modelled: "(x2 for Bows)" doubling and the
Cannonade "Fire Rate cannot be modified" lock. Per-weapon data errors live in
`data/weapon-overrides.json`, each with the evidence that justifies it.

## Set Mod bonuses

Two shapes, both parsed from the set page:

- **amplify** (Umbral, Sacrificial): with 2+ pieces equipped, the set's own mods have their
  effect values scaled by the listed percentage. Verified: Sacrificial Steel 220% x 1.25 =
  275%, so a 0.24 crit weapon reaches 0.9 (matches the game).
- **table** (Vigilante, Gladiator): the value depends on the pieces equipped.
  Pieces on the Warframe count too: 3 of the 6 Gladiator mods (melee weapons only) and 2 of the
  6 Vigilante mods (primary weapons only).
  Gladiator adds `value x (multiplier - 1)` to the crit chance mods, like Blood Rush (wiki, Critical Hit:
  "stacking additively with other critical chance mods"): 25% base, 3 pieces and 12x combo give
  25% x (1 + 30% x 11) = 107.5%. Vigilante is a chance X that a critical hit lands one tier
  higher; a hit that does not crit stays one. Up to 100% crit chance the expectation is
  `1 + cc x (1 + X) x (cd - 1)`.

## Verification

Three layers, in `npm run validate` and `tests/`:

1. **Invariants** that any correct implementation satisfies, checked over all 622 weapons
   and 479 enemies: linearity in base damage, monotonicity, armour bounds, unit-sum
   shares, determinism, no NaN/negatives, breakdown sums.
2. **Golden values** quoted from the wiki, asserted to the decimal: Serration's
   `18 x (1 + 1.5) = 45`, armour `0.9 x sqrt(2700/2700) = 0.9`, the combo ladder, and the
   five DoT tick examples (`((40 x 1.55) + 1) x 0.5 x 3.25 x 1.55 = 158.68`).
3. **In-game calibration**: [calibration.md](calibration.md), fifteen isolating captures.

## Known approximations

- Buff uptime is not modelled: a buff is either on or off. "Fury at maximum" means the
  value assuming full ramp-up.

- Quantization (`1/32` of the modded base damage, wiki `Damage/Calculation`) is applied to each
  damage type after the elemental combination. Flat base damage (Incarnon perks) is added after
  it, so its share is not quantized. DoT ticks are not quantized in the game either.
- The DoT `+1` accumulator uses the seed before the elemental multiplier, which is what
  the wiki's worked examples do; treating it as a flat +1 would drift ~1%.
- Multishot and crit are treated as expectations, not per-pellet rolls.
- Fire rate is the trigger rate; charge weapons use the dataset's charge-inclusive rate.
- With no fire mode named, a charged weapon fires the charged shot whose damage the arsenal shows, with that shot's charge time,
  crit, status and guaranteed procs (`arsenalAttack`; the export gives the uncharged crit and status: Nataruk 20%, charged 50%, #455).
- Area-of-effect falloff and punch-through multi-hits are not modelled.

## 21. Weapon traits (`src/engine/traits.ts`, each weapon's wiki page)

Every weapon page was read (2026-10-28). Damage-relevant traits are written as effects, so stack
modes and conditions apply to them:

- **Guaranteed procs** per attack from the wiki's `ForcedProcs` (`tools/fetch-forced-procs.ts`,
  `snapshot.forcedProcs`): one proc of that type per hit, on top of the status rolls (Daikyu Impact,
  Epitaph Impact + Cold, Hystrix per quill...). The default profile is the first attack and its AoE,
  or the charged attack where that is what the arsenal shows (Nataruk: no Impact proc, #455).
- **Impact-triggered procs** (Internal Bleeding, Hemorrhage, Magnetic Welt): one roll per hit that
  landed an Impact proc, however many it landed (wiki `Internal Bleeding`: "Proccing impact more than
  once in a single instance of damage will not allow this mod to proc more than once, nor will it
  increase the chance"). With status chance `s = n + f` and Impact share `w`, a hit has one with
  `1 − (1 − w)^n × (1 − f × w)`; a guaranteed Impact proc makes that 1, and a second one (Kuva
  Chakkhurr's explosion) is a hit of its own. The engine's reading for the explosion, not a wiki statement.
- **Signature** bonuses with `--frame`: Alternox (Gyre) +20% multishot, Epitaph (Sevagoth) +20%
  headshot damage, Tekko (Atlas) +6% base status, Phantasma (Revenant) +4 magazine, Knell (Harrow)
  +1 magazine, Acceltra/Akarius sprint reload (doubled with Gauss).
- **Triggered**: Knell's Death Knell (+0.5x final crit multiplier, +20% final status, 3 stacks),
  Arca Scisco (+4% crit and status after mods, 5 stacks), Dual Toxocyst's Frenzy (x2.5 fire rate,
  +100% Toxin), Athodai's Overdrive (+100% fire rate), Buzlok's tracer (+50% crit), Evensong,
  Pyrana Prime's twin, Coda Bassocyst's Mercy buff, Tenet Spirex and Nagantaka reloads, Vesper 77
  and Ax-52 while aiming, and the melee ones (Ekhein, Sibear, Pride, Wrath, Lesion, Dual Viciss,
  Tonkkatt, Pennant, Dorrclave).
- **Innate**: Cernos Prime x1.5 headshots (its own multiplier), Kuva Chakkhurr +50% and Synapse
  +20% headshot damage, Daikyu Prime +250% weak-point crit chance, x1 headshots on some shots
  (section 15), Sarpa/Vastilok +25% physical, Cedo +60% damage and Galariak Prime +10% crit per status type,
  Coda Motovore (physical mods x6, strongest one picks +40% attack speed or +100% status),
  Venato Prime (every status hit also procs Tau).
- **Next shot**: Sagek Prime (a crit: 6% for 500% status next shot), Gotva Prime (a status: 15%
  for 300% crit next hit), as the expected share of shots.
- **Spool-up**: fire rate starts at a share of the listed one and rises per shot (Soma Prime 25%
  +30%/shot...); the shots lost count as dead time per magazine.
- **Combo**: Venka Prime 13x at 240 hits, Dex Nikana +1x every 11 hits up to 11x.

Not modelled: utility (pinning, stagger, movement or projectile speed, ammo maximum), alt-fire
charge mechanics, field and orb mechanics, reload mini-games, random buffs (Amanata), Vadarya
Prime's lightning, block charges, the Kohm family's pellet and ammo spool.

## 22. Modular weapons (`src/engine/modular.ts`, wiki `Module:Modular`)

**Zaw slams: class-default shortcut.** No source has slam or heavy slam values for zaws: the
wiki's `Module:Modular/data` has none, and DE's Public Export lists zaw strikes with zero damage.
Ordinary melee weapons of one class share one template, though (DE's export and the wiki's weapon
data agree for almost every weapon), and a zaw's class is its strike's type for the grip's hand
type. So a zaw gets the template of its class, in the same shape the wiki gives ordinary melee:

```
Slam Attack        2 × total damage, Impact (Polearm: Blast), forced Impact proc (Hammer: none),
                   falls linearly to 50% at the slam radius
Heavy Slam Attack  3 × total damage, Blast, falls linearly to 70% at the heavy slam radius
both               10% status chance, crit and attack speed of the normal attack
```

| Class | Slam / heavy slam radius |
|---|---|
| Dagger | 5 / 6 m |
| Machete | 8 / 9 m |
| Rapier, Nikana, Staff | 6 / 7 m |
| Sword, Polearm | 7 / 8 m |
| Scythe, Heavy Blade | 8 / 9 m |
| Hammer | 9 / 10 m |

As for ordinary melee, the direct slam hit (DE: 3x, heavy slam 3.5-5x) is not a mode: the wiki
data the engine reads lists only the radial hit. Heavy attacks are not a mode either: `--heavy`
uses the class's heavy attack multiple and wind-up (`ZAW_HEAVY`, section 7). Upgrade when an
in-game check of a zaw differs from its class.

**Zaw slides** use the strike's `Multi[hand type].Slide` from `Module:Modular/data` (2.14x to 3x).
These values date from January 2019 (the module's history), before the melee rework, and differ
from today's ordinary-weapon class values (DE and wiki: 1x for Sword, Staff and Rapier, 2x for the
other classes zaws use). Kept, since nothing zaw-specific confirms either; open question on #24.

**Amp rates.** A prism's own charge time and burst count in its rate as they do for a weapon:
`burst / (charge time + 1 / fire rate + burst x burst delay)`. Cantic fires 4.88 shots a second (3 a burst,
0.08 s apart, fire rate 2.67; the wiki's 14.64 energy a second at 3 a shot), Granmu 2.07, Exard 2.21, and the
Pencha scaffold 0.77 (0.8 s charge, fire rate 2).

## Room (mission sim engine, #261 part A)

`src/engine/room.ts` runs a build in a 100 m x 100 m room for 60 s: the player stands in the centre, `count` enemies (default 50) stand on seeded spots (mulberry32, spawn number k always at the same spot), the nearest one is shot first, and a killed enemy is replaced `respawn` seconds later (default 3 s, `null` = never) at the next new spot. The result is the mean of 8 layouts (seeds `seed` ... `seed + 7`). `HitOptions.mission` asks for it (`EnemyHit.mission`); only the `mission` objective reads it, and nothing changes without it. The defaults are the owner's (#271): the community puts the spawn cap at about 30 to 50 live enemies, and the only developer source (Brewer, "Managing Pacing in Procedural Levels in Warframe", Game AI Pro 2021) confirms a cap but gives no number; the respawn delay is unpublished, 3 s being the middle of a 2 to 5 s estimate until it is timed in the game.

**Packs (#378, owner decision).** The enemies stand in packs: spawn number k belongs to pack floor(k / `pack`) (default 6), the pack's first member draws its centre (a seeded spot in the room), and every member stands at a seeded spot uniform over the disc of `packRadius` m (default 6) around it, clamped to the room. Respawns fill new packs the same way, so spawn k is still always the same spot. 50 enemies then stand about 2 m from their nearest neighbour instead of about 7 m, so chains and explosions reach a second enemy as they do in the game. Brewer's chapter spawns one enemy at a time at a hidden point close to the players and gives no group size or spacing, so 6 within 6 m is an assumption; `missionPack` / `--mission-pack` and `missionPackRadius` / `--mission-pack-radius` change it, and `pack: 1` is the even spread of before. Measured on the 114 creator builds (Lancer 130, Steel Path, 50 enemies, same code with `pack: 1` against the default): kills per minute median x1.07 (0.98 to 1.94); builds whose kills spread (Blast, chains, Electricity) gain 40-90%, single-target builds stay within 1%. Torid's Incarnon builds rank 4th, 5th and 12th of 114 (10th, 12th and 16th spread evenly). The steady estimate's room score stays as close to the simulated one as spread evenly (tests/room-fight.test.ts, packed bands), except Ignis Wraith on the move, whose known fight-curve gap shows more (1.12 -> 1.19, 1.16 with the lingering Gas cloud of #389, tests/mission-move-band.test.ts).

- **Score**: kills per minute over the run. With respawns: whole kills plus the share dealt to the target in work, over 60 s. Without: `count x 60 / clearTime`, or the kills in 60 s when not cleared. The idle nudge multiplies a layout's rate by `1 + 1e-4 x idle seconds / 60`; it breaks ties when respawns limit the kills.
- **Layouts without a kill**: such a layout counts in the mean as the progress it made on its first kill, 0 when nobody is in reach. A build with a kill in any layout has a mean of at least 1 / layouts (one kill in one layout; a buff blend below that is raised to it). A build without a kill in any layout has a mean progress below 1 and scores it over `2 x layouts`, so less than half of that least: neither the nudge nor the mod tie-break (about 1e-5) can lift it over a build with a kill, and builds without a kill rank by how far they got. Its rows carry `noKill` ("doesn't finish a kill in 60 s: 43% of the first kill done"). Nothing dealt in any layout: no score (null), and a search without any score says whether nobody was in reach or the weapon does no damage.
- **All-rounder sets**: a build without a kill on some enemy gets 1e9 added to its aggregate ratio (`NO_KILL_RATIO`), so it stays finite and ranks behind every build that kills on all of them.
- **Re-rank**: the margin compares rates, not scores (`roomRateScale`), since an estimate just short of a kill and a simulation that makes it are close as rates only.
- **Fights are curves, not "kill time x health left"**: a target needing `x` enemies' worth of damage dies when a fresh fight has dealt `x`. `room-fight.ts` builds one curve per fight of the run of kills (the run's fights are priced from a fresh magazine for the first and from the cycle's phase after: with `kills` 1 every fight starts at phase 0, so the mission must be run with `kills` of 10 or more, as the brute force does) (steady estimate: a trace of `SteadyFight`; simulation: `SimulationOptions.trace`; plain hit: linear). The simulated/steady mission score of every build against Bombard 150, Corpus Tech 100, Crewman 150 and Crewman 80, at count 100 (instant respawn, none) and 300 (instant, 2 s): Hek plain 0.980-1.010, Hek Blast 0.938-1.049, Hek chain 0.902-1.043, Hek gas 0.994-1.027, Braton Prime Blast 0.906-1.007, Amprex 0.913-1.035 (the bands in `tests/room-fight.test.ts` are these, 0.02 wider). Measured, the linear rule is 28-43% off for Hek vs Bombard 100 at 50% and 25% health.
- **Range falloff** by the target's distance to the player (the fired non-AoE mode's `falloff`): damage, statuses included, scales by `f`, so a target at `left` health needs `x = left / f` enemies' worth, and it is a fight against pools scaled by `1 / f` (a 5x shield or Overguard is spent first and in full, which a fresh fight run on to 5 enemies' worth does not model: it priced a target at x = 1 up to 2.7x off). The room runs the kills against a few pool scales (1, then steps of at most 1.7x up to `1 / f` at its farthest spot, but at most 6 steps: past xMax of about 11 the cap wins and the steps are wider, Felarx (xMax 188) gets 7 knots 2.39x apart) and reads between them in log scale; the unscaled run is the one the hit makes anyway. Against a real fight with the damage and the status seed scaled by `f`: x = 1 is exact, x = 2 within 4% steady and up to 8% simulated (Hek plain vs Heavy Gunner Eximus 1.083), x = 5 within 0.5% for Hek (Felarx vs Heavy Gunner Eximus is 0.976 at x = 5). The 2-4% at x = 2 comes from `KnotCurve.timeFor`: a full-health target between two knots is read off the upper knot only, and the lower knot only gives its weight when it can hold the target. Shortcuts: status ticks scale with `f` (to check in game; the flat +1 of each tick does not), boss attenuation is not scaled, a damaged enemy is spread-damaged across all pools (so the spread is overstated against shields: damage over health is taken off a share of every pool, the spec's shortcut).
- **Gas** cloud (#389, wiki Damage/Gas Damage): 3 m + 0.3 m per stack up to 10 stacks, from the stacks on the target at that second of the fight (procs per second x the seconds so far, at most 6 s x Status Duration), so a neighbour takes the fight's Gas from the moment the cloud reaches it. The cloud outlives its host ("Gas will continue to tick damage on all enemies caught in the host's radius for its remaining duration", "for the average of the remaining Effect duration"): the stacks at the death keep ticking on the live enemies inside the radius for the mean of the ticks they have left (4.5 s after a 2 s fight, 2.5 s after 6 s or more). The killing pull's own Gas procs are not counted (the wiki does not say whether a proc on a dying enemy leaves a cloud), so a one-pull kill leaves none.
- **Burns** (`room-burn.ts`, #389): damage over time that outlives the target is paid second by second while the next target is walked to and shot: it shortens that fight, and an enemy that burns out dies (and respawns) at that second. Electricity arcs end with the enemy they come from, Gas clouds do not. Enemies that burn to death spread nothing.
- **Melee Influence** (`influence.ts`, #389, wiki Melee_Influence; missions only, the single-target and `group` scores leave it out):
  - *Trigger*: every Electricity proc of a direct strike or slam (natural, forced or added by an arcane; no throw, no glaive) has a 20% chance to start the buff, 3 s per rank + 3 (18 s at rank 5), which cannot be refreshed. The room keeps the share of runs in which it is up, starting at 0 and counting the lapse and the next trigger (`BuffClock`).
  - A build without a source of Electricity procs never starts it and scores as without the arcane. Data gap: the wiki lists slams with a *chance* of a forced Electricity proc (Obex, Ohma, Lacera, Galvacord, Lecta, Ninkondi) and Korumm's block combo; the weapon data has only the guaranteed ones.
  - *What spreads*: with the buff up, every strike that procs an element (Cold, Electricity, Heat, Toxin and the six combined ones; not physical, Void or Tau) deals that element's damage to each live enemy within 10 m + 2 m per rank (20 m) of the enemy struck (critical hits and Condition Overload on the target included, faction damage once more, no weak point), and puts the status on them (faction damage a third time). Skana example of the wiki: 158.4 Electricity and 211.2 a tick, tests/room-effects.test.ts.
  - *Statuses on the neighbours*: Heat and Toxin burn each of them; Electricity arcs from each of them to all within 3 m, itself included, until it dies; Gas makes a cloud around each; Blast pays its own stack. They are paid as burns: what has landed by the target's death at once, the rest over the seconds left.
  - *The killing strike spreads nothing* (wiki: "such one-shot kills can trigger the buff, but statuses proc'd from such kills while the buff is active do not spread"), so a build that kills in one strike gains nothing.
  - Left out: Viral, Corrosive, Magnetic, Cold and Radiation stacks on the neighbours (their next fight starts fresh), the bursts of their Blast stacks, status immunity.
- **Secondary Irradiate** (#389, wiki Secondary_Irradiate): each hit on a target with 10 Radiation stacks deals 80% + 20% per rank of the body hit, without per-status damage (wiki: "Galvanized Shot does not work on the spread hit"), to every live enemy within 4.5 m + 0.5 m per rank (180% within 7 m at rank 5); the share of hits on 10 stacks is P(N >= 10) for the stacks halfway through the fight. Left out: elemental mods counting 33% less, its own critical roll (the same on average) and its status (one per spread hit), line of sight, "only direct hits spread" (an explosion's share counts here), and the wiki's per-weapon factors for projectiles (Epitaph Prime 84%, Kuva Seer 260%).
- **Exodia Force** (#389, wiki Exodia_Force): "the radius appears from your warframe, not your weapon", with 100% falloff across its 6 m, so an enemy at `d` m from the player takes `1 - d / 6` of it, and neither critical hits nor Condition Overload count (wiki: "Not affected by most other melee mods such as Condition Overload"; the `group` score still counts both). Left out: its own scaling with the melee combo.
- Exodia Force, the residual zone, the overspheres and Secondary Irradiate are read at 5 points of the fight (`EXTRA_KNOTS` 4) and interpolated.
- **Reach**: `WeaponMode.range` (unset: unlimited). Melee and beam weapons say so in a warning until the weapon data has their reach.
- **Spread** (`SPREADS` in room-fight.ts): Electricity 3 m, Gas 3 m + 0.3 m per stack up to 10 stacks (5.7 m by the steps), Blast 5 m (no falloff), Exodia Force 6 m around the player, residual zone 9 m, Corecracker overspheres 30 m shared by the enemies in reach, Secondary Irradiate up to 7 m. Each source's damage is dealt to the live enemies inside its radius of the dying target, times the target's falloff. A spread kill counts, respawns, and spreads nothing.
- Not modelled: projectile speed moving the falloff distances. The radial hit is in "Room AoE" below; player movement in "Room movement".

### Room movement (#270, part I)

`missionMove` = `auto` (default) | `on` | `off` (CLI `--mission-move`). `off` is the standing room above, to the bit. `on` moves every weapon that has somewhere to go; `auto` moves with melee weapons and with weapons whose full damage ends within `SHORT_REACH` = 30 m (`min(reach, falloff start)`: a 30 m circle covers 28% of the room; Hek 10 m, Amprex 18 m, Ignis Wraith 27 m) and stands with guns. A weapon with unlimited reach and no range falloff never needs to move, whatever the setting.

- **The player has a position**, starting at the centre. The target is the nearest live enemy to where the player stands (ties: lower spawn number), in reach or not.
- **Per target at distance `d` beyond the engage distance `e = min(reach, falloff start)`**: stand (only if `d` is within the reach): the fight at `f(d)`; or move: `travelPlan(d, ..., stopWithin = e).seconds` plus the fight at full damage. The shorter total wins, a tie stands. A target within `e` is shot where the player stands.
- **Travel** is a straight line to the point `e` metres from the target; the player stays there after the kill. Nothing is fired while travelling; a trip of at least the reload time resets the magazine phase to 0 (as an idle wait does). Cooldowns carry from trip to trip: the plan's remaining cooldowns, less the fight time (`cooldownsAfter`), less any wait. A trip that ends after 60 s gives no progress on its target.
- **Estimate and simulation travel identically**: `travelPlan` reads no fight, so the travel times are the same in both. Only the stand-or-move choice compares two fight times; near a tie the two options kill at nearly the same time.
- **Stats**: sprint = 7.5 m/s x the frame's Sprint Speed x (1 + Sprint Speed bonuses) with 12 m/s^2 acceleration (Gauss 20), Ability Range, and the frame's movement abilities (`movement.ts`: Excalibur's Slash Dash, Kullervo's Wrathful Advance), from `ResolvedBuild.frameStats` (the Build tab's frame, frame mods and arcanes). Without a frame in the build: 7.5 m/s x 1.0, no abilities, and the warning `mission movement: the build has no warframe ...`.
- **Result**: `moved` (metres), `travelSeconds` and `casts` per ability (means over the layouts) in `hit.mission` and the mission rows; `moving` says whether the player moved at all. The CLI line gains `moved <m> m in <s> s, casts ...`.
- **Shortcuts**: energy is unlimited (#272); straight lines, no obstacles, line of sight or aiming limit; enemies stand still; no shooting while moving; no bullet jumps, slides or rolls (#274); no other abilities (#275); a dash's own damage is not counted (#273). The stand-or-move choice reads the fight curve at the phase it would start from; `auto`'s 30 m threshold is a judgement, not a game number. Known: Ignis Wraith (27 m reach, no falloff, so no stand-or-move choice) scores 1.119 simulated over steady with movement because the steady fight curve kills in 3.787 s against 3.423 s simulated (1.106); the standing room hides this because respawns limit its kills (ratio 1.041).

### Room swing (#396)

A swing of a melee weapon hits everyone in its arc, not only the target. `RoomSetup.swing` is present when the attack fired is a swing of the blade with a known reach (`swingOf`, `ResolvedBuild.followThrough`); without it the room is the one it always was.

**Rules, with their source** (https://wiki.warframe.com/w/Melee unless another page is named; its editors mark that page as "actively being worked on"):

- *Follow-through*: "Each melee weapon has a Follow Through statistic that tells what proportion of damage is dealt to successive targets in a single melee strike", "Proportion of weapon damage = FT^(n - 1), where n is the order of when an enemy is hit". The wiki's Skana (0.6): 100%, 60%, 36%.
- *What has none*: "Follow Through does not affect: (Heavy) Slam Attacks; Any attack that shoots projectiles or deals AoE (e.g. Glaive throws and explosions)". The page's attribute list also leaves out slide attacks. Heavy attacks are not among the exemptions, so they have it; a glaive's heavy attack is a throw and a gunblade's a shot, so those have none.
- *Reach*: "Melee attacks hit enemies within this distance." The hit box is an obround as long as the Range and as wide as twice the hidden Sweep Radius (0.25 m for most weapons).
- *Shape*: the stance legend (https://wiki.warframe.com/w/Gunblade) knows a sweep, "an arcing melee strike that hits an enemy with the edge of the blade", a thrust with the tip, and a 360/spin attack, "usually above 180°". No source gives the arc of a move in degrees.
- *Melee Influence* (https://wiki.warframe.com/w/Melee_Influence): the "spread radius extends from the position of the enemy hit", so each enemy hit is a centre of its own.

**Data**: `WeaponMode.followThrough`, the wiki module's `FollowThrough`, on the attacks whose reach is the weapon's `MeleeRange` (tools/lib/attack-facts.ts `followThroughOf`; `node tools/patch-weapon-reach.ts` writes both without a rebuild). 237 swings have one, 0.4 (hammers) to 1 (Kuva Ghoulsaw, the exalted claws and staff). None: slides, slams, throws, waves (Exalted Blade's 40 m) and Shadow Clones, whose 50 m is how far the clones go. No reach data, so no swing (#290): zaws, Dark Split-Sword, arch-melee, Shattered Lash, Whipclaw, Dabormu, Rain & Shine.

**Who is hit**: the live enemies within the reach of the player, in the half circle towards the target. The target is hit first and in full, then the others from the nearest to the player outwards (ties: the lower spawn number), each for `followThrough^k`. *Assumed*: the 180 degrees (one sweep; a thrust hits fewer, a spin more) and the order.

**Where the player stands**: at full reach from the nearest enemy a swing cannot touch a second one (that circle lies inside the one around the old position that was already empty). So on the way to a target with others near it the player may stop at 100%, 75%, 50% or 25% of the distance at which the swing first reaches it, whichever takes the most health per second, the longer walk included; what the target's own Electricity, Gas and Blast take from its neighbours anyway does not count (`Layout.closeIn`). With nobody else in the swing the player stops where it always did, so a lone enemy's room is unchanged to the bit. *Assumed*: the steps, and that the player plays this well.

**What each further enemy takes**, at its share `s`:

- *Damage*: `s` x what the fight dealt the target. A kill takes whole swings: when a swing is stronger than what the target had left, all of its direct damage counts for the others (`swingDealt`; the direct hit at the state of the fight, so the estimate and the simulation carry on the same).
- *Statuses*: a status carries the reduced hit (its ticks are a share of the hit that caused it, https://wiki.warframe.com/w/Damage/Slash_Damage) and its chance is unchanged; that follow-through carries over to the ticks is *assumed*, no page says it. What has ticked by the target's death is in the damage. The rest of the Slash, Heat, Toxin and Electricity on a survivor burns on (`Burns`, `landedShare`), Electricity on all within 3 m until that enemy dies, and each enemy hit has its own Gas cloud.
- *Spread*: the Electricity, Gas and Blast of each enemy hit reach its own neighbours as the target's do, at `s`.
- *Melee Influence*: every enemy hit can start the buff (its own 20% per Electricity proc), and with the buff up each spreads its strikes at `s` to the enemies within the radius of itself. The killing strike spreads nothing, for the target and for whoever the swing kills with it; an enemy that survives spreads that strike too.
- An Incarnon form with an explosion (Okina, Ceramic Dagger, Hate, Ack & Brunt): only the blade's part of the hit has follow-through, the explosion is paid as in "Room AoE". No weapon counts a slam in its swing.

Example (tests/room-swing.test.ts): follow-through 0.5, three enemies in the half circle, a 2 s fight each: when the first dies the second has lost 50% and the third 25%, so the second dies 1 s later.

**Not modelled**: what the neighbours' own statuses do to the target (so its kill time is the single-target one); debuff stacks on the others when their own turn comes; a neighbour that dies early does not move the next one up; extra kills do not add on-kill stacks; the combo counter rising with "the number of enemies hit" (https://wiki.warframe.com/w/Melee_Combo; combo is an input); stances (multipliers, lunges, several hits, forced procs); range mods (#281, the swing follows the reach once they are priced); the Sweep Radius and the enemies' size; Exodia Force, Irradiate and residual zones from the other enemies hit; and the exceptions Volnus (0.4 with a stance), Magistar's Crushing Verdict, Nami Solo's Lone Blade, Dorrclave's 10-kill bonus and Gauss with Redline, which raise or lower follow-through. The wiki leaves open whether dual weapons count per hand.

Measured (Lancer, 50 enemies, 480 rooms of 10 melee weapons x 4 elements x 4 levels x 3 counts): kills per minute median x1.09, at most x1.54, none lower.

### Room AoE (#264, part C; #411)

The aimed target is the blast centre. Every other live enemy within an explosion's radius takes the explosion's **own hit** (#411), once per trigger pull of the target's fight; it is paid when the target dies. Until #411 it lost a share of the merged bullet and explosion hit, and no more than the health the target had.

**Rules, with their source**:

- https://wiki.warframe.com/w/Damage/Calculation: "If the attack has an AoE component to it, then you can treat any direct hits as having two separate instances of damage: direct hit and the AoE hit." "There are some bonuses that only affect direct hit and not AoE such as Condition Overload (Mechanic)."
- https://wiki.warframe.com/w/Area_of_Effect: "The explosion has a 1x headshot multiplier and cannot trigger headshot conditions." "If one AoE hits multiple enemies, each enemy gets their own status roll to determine if they will receive a status effect from the attack and which status effect they will receive."
- https://wiki.warframe.com/w/Damage_Falloff, bugs: "Condition Overload's damage bonus ignores damage falloff when it is additive to other +% Damage sources. Also applicable to variants (e.g., Galvanized Aptitude)." "Incarnon Genesis Base Damage increases from evolutions ignore damage falloff." The first never reaches a neighbour here, as the bonus is not on the explosion; the second does.
- https://wiki.warframe.com/w/Damage/Blast_Damage: a stack deals 30% to its holder; at ten all stacks detonate for 300% each within 5 m, without falloff.

**The model**, the same for the steady estimate and the simulation:

- **Own profile** (`resolveExplosion`): the build is resolved again with the explosion's damage types, crit and status in place of the attack's, the same mods, fire rate, magazine and multishot (not for the explosions that ignore it, #477); a body hit, no Condition Overload, and only the forced procs the explosion itself has. A weapon with several explosions has several hits, each with its radius.
- **Damage**: a neighbour `d` metres from the **target** loses `pulls x hit x (flat + (1 - flat) x falloff(d))`. `pulls` are the trigger pulls of the fight, at least 1. `flat` is the share from an evolution's flat base damage. The hit counts in full even when the target needed less of it to die. The target's own range falloff does not scale the explosion; it makes the fight longer, so there are more explosions.
- **Debuffs**: `hit` is priced (`blowOf`) for a neighbour in the state the explosion's own statuses (Viral, Corrosive, Magnetic, Heat strip, Cold, Puncture) have put it in halfway through the fight. It is computed at fight lengths 1.1x apart and interpolated (within 1.3% of a 1.02x grid on 60 rooms; the price jumps where Heat strips armour).
- **Damage over time**: each neighbour has the explosion's own procs. Slash, Heat and Toxin burn it, Electricity arcs from it to all within 3 m, Gas makes a cloud around it, Blast pays its stack at once and its detonations to the others within 5 m. What has landed by the target's death is paid at once, the rest burns on. Statuses do not land while Overguard is up.
- **No double counting**: the target's own spread (Electricity, Gas, Blast) is that of the target's statuses only, and Melee Influence is a swing's. Enemies the explosion kills are spread kills (counted, respawned) and spread and explode nothing.
- A weapon without an explosion has no `RoomSetup.explosions`, and its room is the same to the bit.

**Assumptions**:

- A status ticks for the damage **before falloff**: at the edge as hard as at the centre. No source says. `STATUS_BEFORE_FALLOFF` (room-aoe.ts) switches it. With the other setting the median attack loses 0.1-0.5% kills per minute (253 attacks with an explosion against Lancer 130, Crewman 100 and Charger 100); the largest loss is 23% (Corinth Prime's air burst, whose falloff takes 90% at the edge).
- Flat base damage of an evolution is added in full to the explosion. The wiki says so for Vectis ("Direct hit, orb embed, and orb AoE explosion damage are all affected by EVO2's base damage increase", https://wiki.warframe.com/w/Vectis_Incarnon_Genesis); taken for every form.
- The target stands in the centre, and every pull hits it.

- **Which explosion** (`room-aoe.ts`): the attack fired decides (`explosionsOf`). The shares below are those of `aoeOf`, which now only tell a swing's blade part from its explosion. A swing has no slam and a glaive's swing no throw explosion; the throw's explosion mode is the whole hit (`centre` 1). Kuva Zarr, whose arsenal block sums its explosion: 673 of 723. A gun whose explosion the arsenal block lists apart (`pairedRadial`: Acceltra 44 / (35 + 44), Opticor 400 / 1400, Trumna, Zhuge Prime, Staticor) gets explosion / (impact + explosion). An Incarnon form has its own: `incarnonFormExtra` with `1 - incarnonFormDirectShare` (Braton Prime: 3 m, half the hit); Torid's form has none: its sphere and chain are in "Room chain" below.
- **Radius** = the mode's `falloff.end` x `blastRadiusMultiplier`, and the falloff start and end are scaled with it. Wiki, Firestorm: "Due to the range increase, this mod lessens the damage falloff from the epicenter of the explosion" (https://wiki.warframe.com/w/Firestorm). The multiplier is `1 + Σ blast radius` times Primary Compression's 0.2 while aiming. Firestorm +24% and Primed Firestorm +44% (https://wiki.warframe.com/w/Primed_Firestorm; Update 32 cut it from 66%). Volatile Quick Return: "+3 Blast Radius", metres, since hotfix 29.5.3 (it was +100%; https://wiki.warframe.com/w/Volatile_Quick_Return): flat radius is added in its own pool (`blastRadiusFlat`) and read as `3 / end` of the fired attack's radius, so the Glaive Prime throw explosion goes from 4.8 m to 7.8 m. Primary Compression: "On aim: x0.2 explosion radius" (https://wiki.warframe.com/w/Primary_Compression); its table rows are filtered by form: the Incarnon form uses its own row (Braton "Incarnon Form + AoE", 100%), a plain attack never uses it, and Torid's "Incarnon Form + AoE" row is 0% (Doesn't Work), so the form gets no damage bonus. Outside the room this changes `shotDamage` with Primary Compression (rank 5, aiming) for 16 primaries, all matching the wiki table: Braton (x3.4), Burston (x2.6), Gorgon (x5.0), Latron and Strun (x4.2) families, plain attack, fall from the form's bonus to x1 (they have no explosion row for the plain attack); Torid's Incarnon form falls from x3.4 to x1 (it took its Toxin Cloud row); Miter's Incarnon form rises from x1.16 to x3.4 (its own "Incarnon Form + AoE" row instead of "Charged Shot").
- **Not modelled**: the aimed target still takes bullet and explosion as one merged hit (part B of #411); debuffs an explosion left on a neighbour when its own turn comes (every fight starts fresh); what the neighbours' arcs, clouds and detonations do to the target; weapons whose arsenal block has no explosion although another mode does (Lenz by default: pick "Charged Shot"); self-damage and stagger; Primary Compression leaving some radii alone (Torid's Toxin Cloud, Alternox's pulse, Ambassador: the wiki's notes; all take the 0.2 here); Firestorm having no effect on Komorex, Shedu and Trumna's primary fire (wiki); the explosion's line of sight and the enemies' size; Primary Compression's and Firestorm's effect on a weapon's second explosion (Zarr's cluster bombs).
- **GPU**: untouched; `mission` is still refused there.

### Room chain (#334)

Torid's Incarnon beam (wiki Torid Incarnon Genesis, https://wiki.warframe.com/w/Torid_Incarnon_Genesis): "a 2.3 meter damage radius from the point of impact", then "chaining to up to 5 nearby enemies within 7 meters of each other, with each chain doing 75% of the previous chain's damage", and "the beam will chain independently to 5 additional enemies starting from each target hit by the initial damage radius". When the aimed target dies, paid in `spent` (the share of its health the fight took off it):

- **Sphere**: every live enemy within `2.3 x blastRadiusMultiplier` m of the target loses `spent x edge`. The wiki: the radius benefits from Firestorm, and "the spherical damage radius does not benefit from Multishot", so `edge = 1 / multishot`.
- **Chains**: the target and each enemy in the sphere start a chain. Hop k goes to the nearest live enemy within 7 m of the previous link that this chain has not hit (ties: the lower spawn number) and takes `spent x origin x 0.75^k`, `origin` being 1 for the target and `edge` for a sphere enemy. Chains are independent, so one enemy can be hit by several. The 7 m does not grow with beam length or blast radius (wiki Continuous Weapon: "The range of chain beams are not affected by Beam Length bonuses").
- **Not modelled**: what the other chains deal back to the target (it is already dead when the chain is priced, so its kill time is the single-target one); the ramp the chained enemies build before they are aimed at; punch-through, which starts chains from every pierced enemy (#334); Boar's three beams locking onto separate enemies (its chain starts from the aimed target only).

**Base-weapon chains (#380).** The wiki's Category:Chaining Weapons, each weapon's own page: Amprex (3 links, 10 m, 50% of the previous link), Atomos (3, 7 m, 75%; its Incarnon form fires grenades and does not chain), Larkspur and Larkspur Prime (3, 6 m in atmospheric mode, 80%), Tenet Glaxion (3, 8 m, 50%), Basmu's Held alternate fire (5, 7 m, 50%), and Boar (Prime)'s Incarnon form (2, 10 m, 80%) hop as above. Kuva Nukor (2 within 9 m of the main target, "each doing 50% of the main beam's damage") and Tenet Cycron (2 within 7 m, 60%) are a **star**: every link is the nearest unhit enemy within range of the origin itself, at `origin x falloff`. The data: `chain` on the weapon (`mode` when one mode only), `incarnonFormChain` on the form; `activeChain` picks the form's when it is active, else the weapon's in its mode. The group objective counts the same links (`1 + 0.5 + 0.25 + 0.125` for Amprex's 3, `1 + 2 x 0.5` for Kuva Nukor's star). Galvarc and Vermisplicer are not in the snapshot; the Gaze kitgun chamber (2 links, 5 m, 20%) waits for modular chains.

Which attacks are beams: the trigger of the attack fired (`attackTrigger`): the Incarnon form's own wiki `Trigger` when it differs from the weapon's (`incarnonFormTrigger`). Torid's and Boar (Prime)'s forms are Held beams and ramp from 20% (wiki Continuous Weapon); Furis (Mk1)'s form is a Held beam that starts at full damage (the wiki gives no number; wfsim's in-game floor is 100%); Atomos's and (Synoid) Gammacor's forms fire semi-auto projectiles and do not ramp. Onos's "Held Damage" form fires projectiles, so it keeps the weapon's trigger.

### The `mission` objective (#263, part B)

`objective: mission` scores a build by `MissionResult.score` of its room (above). `hit.mission` is asked for by `missionCount` / `missionRespawn` / `missionSeed` / `missionMove` (CLI `--mission-count`, `--mission-respawn S|off`, `--mission-seed`, `--mission-move auto|on|off`) and the search, the brute force (tree walk, simulated re-rank, final report) and the part search all price it the same way: the steady estimate while ranking, the simulation in the final order, the plain hit when `simulate` is off. The fights are run over `max(kills, 10)` kills.

- **Exact**: the brute force walks every combination as for the other objectives and `objectiveValue` is `mission.score x tie`; the simulated re-rank learns its margin from the simulated / estimate ratios as always.
- **GPU**: not yet. The pre-filter ranks by single-target time to kill and keeps 20,000 of up to 4.4e9 combinations; on Kuva Nukor vs Charger 30 (500 enemies) it kept nothing within 8.8% of the CPU's best, and with two pinned mods the winner sat at proxy rank 18,314 (#282 review). `gpuPlan` therefore refuses `mission` (`invalid_argument`) until part F (#267) models the room; the CPU brute force is exact. The keep is not widened to hide this.
- **Cost**: the room loop keeps the live enemies sorted by (distance, spawn number) and on a 10 m grid, so a kill costs its neighbours, not the room (`tests/room-reference.test.ts` runs a scan of every enemy beside it). A steady evaluation costs 1 to 11 ms more than without the room (Hek: the range-falloff knots run the fights again at larger pools); a simulated one 0.5 to 4 s for shotguns, almost all of it the simulations of those knots.
- **Time**: the default budget of 2,000,000 evaluations is a long run for the mission (1 to 9 ms per steady evaluation, 0.5 to 4 s per simulated one for shotguns): pass `maxEvaluations` or `pool` to size it.
