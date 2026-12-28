/**
 * Downloads the wiki pages of abilities that deal damage on their own, and writes their base
 * numbers to data/raw/damage-abilities.json.
 *
 * The ability *numbers* come from the wiki infobox (`| strength = 150 / 300 / 500 / 800`).
 * Ability Strength multiplies them linearly, which is the only rule applied here; what each
 * ability does beyond raw damage (stagger, armour strip, area shape) is quoted, not modelled.
 *
 * The list is curated: the wiki has no machine-readable index that says "this ability deals
 * damage of type X", so each entry names the frame, the page and nothing more.
 *
 * Run: node tools/fetch-damage-abilities.ts [--force]
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DamageAbilityData } from '../src/types.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT_DIR = join(ROOT, 'data/raw/abilities-damage');
const OUT_JSON = join(ROOT, 'data/raw/damage-abilities.json');

/** Frames whose damage abilities are worth modelling, and the pages that document them. */
/**
 * Armour strip, curated from each ability's own wiki page: the percentage of armour removed at
 * 100% Ability Strength, or the flat number of points drained. Ability Strength scales both.
 * Avalanche: "permanently reducing their total armor by 60%", full strip at 167%.
 * Terrify: 60% at max rank. Seeking Shuriken: 70%, full at 143%. Polarize: 400 points.
 */
const ARMOR_STRIP: Record<string, NonNullable<DamageAbilityData['armorStrip']>> = {
  'Avalanche': { mode: 'percent', value: 60 },
  'Terrify': { mode: 'percent', value: 60 },
  'Seeking Shuriken': { mode: 'percent', value: 70 },
  'Polarize': { mode: 'flat', value: 400 },
  // Nyx: 80% at max rank and 100% strength, capped at the whole armour at 125% strength.
  // "Defense strip is capped at 100% at 125% Ability Strength" (wiki).
  // "temporarily removing enemy Armor and Shields by 80%".
  'Psychic Bolts': { mode: 'percent', value: 80, shields: true },
};

/**
 * Status effects the ability itself guarantees, curated from the ability's wiki page.
 * Inferno: "100% Heat status chance" on the meteorite, whose damage is half Impact and half
 * Heat, so the proc's seed is half the listed damage. Miasma: 100% Viral status on cast.
 * Shuriken: one guaranteed Bleed per shuriken, five shuriken. Aquablades (3 hits), Null Star (12
 * particles), Blaze Artillery (9 shots), Shock and Thermal Sunder: 100% status chance on each hit.
 * Avalanche: 6 Cold on cast, then 10 more with the pulse.
 * `stacks` counts one whole cast.
 */
const STATUS_PROCS: Record<string, { type: string; stacks: number; seedFraction?: number; seed?: number }[]> = {
  Inferno: [{ type: 'heat', stacks: 1, seedFraction: 0.5 }],
  Fireball: [{ type: 'heat', stacks: 1, seed: 300 }],
  Miasma: [{ type: 'viral', stacks: 1 }],
  Shuriken: [{ type: 'slash', stacks: 5 }],
  Aquablades: [{ type: 'slash', stacks: 3 }],
  'Null Star': [{ type: 'blast', stacks: 12 }],
  'Blaze Artillery': [{ type: 'heat', stacks: 9 }],
  Shock: [{ type: 'electricity', stacks: 1 }],
  Avalanche: [{ type: 'cold', stacks: 6 }, { type: 'cold', stacks: 10 }],
  'Thermal Sunder': [{ type: 'cold', stacks: 1 }],
};

/**
 * Direct damage split across types, from the ability's own strength line.
 * Inferno: 2,500 "distributed evenly between Impact and Heat". Fireball: 800 direct + 300 AoE,
 * both Heat, for a target at the impact point. Rhino Stomp: 800 within 5 m, then "a second instance
 * of damage" to everyone in the 25 m.
 */
const DAMAGE_COMPONENTS: Record<string, { type: string; amount: number; within?: number }[]> = {
  Inferno: [{ type: 'impact', amount: 1250 }, { type: 'heat', amount: 1250 }],
  Fireball: [{ type: 'heat', amount: 800 }, { type: 'heat', amount: 300 }],
  'Rhino Stomp': [{ type: 'blast', amount: 800 }, { type: 'blast', amount: 800, within: 5 }],
};

/** Status ramps: Spores has 3 spores at 50% Corrosive chance each, i.e. 1.5 procs/s. */
const STATUS_RAMP: Record<string, { type: string; procsPerSecond: number; maxStacks: number }> = {
  Spores: { type: 'corrosive', procsPerSecond: 1.5, maxStacks: 10 },
};

/** Linear damage falloff to `reduction` at `end` metres (Discharge: damage and stun duration 50% at 20 m). */
const ABILITY_FALLOFF: Record<string, NonNullable<DamageAbilityData['distanceFalloff']>> = {
  Discharge: { start: 0, end: 20, reduction: 0.5, duration: true },
};

/**
 * Alternative modes whose numbers differ from the first tab of the wiki infobox.
 * Thermal Sunder's Hold casts 1,500 Heat at max rank/battery with a guaranteed Heat proc;
 * the Cold mode is the base entry. Subsumed on another Warframe it "is equivalent to when Gauss's
 * battery is at 50%": 450 Cold, 900 Heat.
 * Miasma "deals 400% damage to enemies affected by Spores".
 * Inferno's ring deals "350 - 700 (based on Immolation heat level)": 350 without heat (PROSE_FACTS).
 */
const ABILITY_MODES: Record<string, NonNullable<DamageAbilityData['modes']>> = {
  'Thermal Sunder': {
    heat: {
      damageType: 'heat', baseDamage: 1500,
      damageComponents: [{ type: 'heat', amount: 1500 }],
      statusProcs: [{ type: 'heat', stacks: 1, seed: 1500 }], perSecond: false,
    },
    helminth: { damageType: 'cold', baseDamage: 450 },
    'helminth-heat': { damageType: 'heat', baseDamage: 900, statusProcs: [{ type: 'heat', stacks: 1 }] },
  },
  Miasma: { spores: { damageType: 'viral', baseDamage: 600 } },
  Inferno: { 'full-heat': { damageType: 'impact', baseDamage: 2500, extraDot: { perSecond: 700, damageType: 'heat', seconds: 15 } } },
};

/**
 * What the infobox line does not carry or this parser reads wrong, from each ability's own page at
 * max rank and 100% Strength, Duration and Range. These win over the parsed fields.
 */
const PROSE_FACTS: Record<string, Partial<DamageAbilityData>> = {
  // "Total Void Damage = Void Damage x (1 + Ability Strength) x Enemy Level"; 6 weapons, 1 shot/s, 12 s; 8 m target range.
  'Grasp of Lohk': {
    radius: 8, hits: 72, hitsShared: true, perEnemyLevel: true,
    note: "Counts 6 stolen weapons firing once a second for 12 s, all on one target. A shot's damage grows with the level of the enemy its weapon came from: the target's level is taken.",
  },
  // 3 shots/s for 3 s; "damage increases by 100% for each successful hit".
  'Blaze Artillery': { hits: 9, hitGrowth: 1, note: 'Counts one turret: 9 shots, all on one target, each hit adding 100% to the next. Every further enemy hit adds another 100%; that is left out.' },
  // "+2 damage per second per infected enemy"; a cast grows 3 spores on its target. Spores last for ever: 10 s are counted.
  'Spores': { hits: 3, hitGrowth: 0.2, note: 'Counts the 3 spores of one cast for 10 s with one infected enemy: 2 more damage per second each second. Growth is up to 7 times as fast with 7 or more infected enemies.' },
  // "targets not in range of other hostiles will begin to damage themselves after the first 4.5 seconds" of 6 s.
  'Discharge': {
    radius: 20, perSecond: true, loneDelaySeconds: 4.5,
    note: 'A target with no other enemy within 8 m takes damage only after 4.5 s of its stun; with --targets 2 or more, during all of it.',
  },
  // "The fungal growth lingers for 5 seconds, dealing 100 Viral Damage per second"; both x (1 + Mutation stacks).
  'Virulence': { perMutation: true, extraDot: { perSecond: 100, damageType: 'viral', seconds: 5 } },
  // "All 5 shurikens can hit the same enemy when standing close enough."
  'Shuriken': { hits: 5, hitsShared: true, note: 'Counts all 5 shuriken on one target.' },
  // "12 antimatter particles that ... launch themselves one by one every 1 second".
  'Null Star': { hits: 12, hitsShared: true, note: 'Counts all 12 particles on one target, one per second.' },
  // "At max ability rank, if an enemy receives a trio of hits ... a total of 2,250 Slash damage with 3 Slash procs".
  'Aquablades': { hits: 3, note: 'Counts one pass of the three blades; they pass again after 0.5 s.' },
  'Rhino Stomp': { note: 'Two hits of 800 within 5 m of Rhino, one beyond. The first weakens with distance by an amount the wiki does not give.' },
  'Avalanche': { radius: 15 },
  'Inferno': { extraDot: { perSecond: 350, damageType: 'heat', seconds: 15 }, note: "The ring of fire without Immolation heat; the full-heat mode is for a full gauge." },
  // 12 m on cast. The page gives no number for the damage per second of enemies that stay inside.
  'Thermal Sunder': { radius: 12, perSecond: false, note: "Battery full (the helminth modes: another Warframe's). The smaller ticks on enemies that stay in the area are left out: the wiki gives no number." },
  'Polarize': { drainsDefenses: true, note: 'Deals what it drains: shields first, armour once they are gone, nothing without either.' },
  'Psychic Bolts': { durationSeconds: 11 },
};

const ABILITIES: { frame: string; page: string; ability: string }[] = [
  { frame: 'Rhino', page: 'Rhino_Stomp', ability: 'Rhino Stomp' },
  { frame: 'Excalibur', page: 'Slash_Dash', ability: 'Slash Dash' },
  { frame: 'Excalibur', page: 'Exalted_Blade', ability: 'Exalted Blade' },
  { frame: 'Volt', page: 'Shock', ability: 'Shock' },
  { frame: 'Volt', page: 'Discharge', ability: 'Discharge' },
  { frame: 'Frost', page: 'Avalanche', ability: 'Avalanche' },
  { frame: 'Ember', page: 'Fireball', ability: 'Fireball' },
  { frame: 'Ember', page: 'Inferno', ability: 'Inferno' },
  { frame: 'Saryn', page: 'Spores', ability: 'Spores' },
  { frame: 'Saryn', page: 'Miasma', ability: 'Miasma' },
  { frame: 'Nova', page: 'Molecular_Prime', ability: 'Molecular Prime' },
  { frame: 'Nova', page: 'Null_Star', ability: 'Null Star' },
  { frame: 'Mag', page: 'Pull', ability: 'Pull' },
  { frame: 'Mag', page: 'Crush', ability: 'Crush' },
  { frame: 'Mesa', page: 'Peacemaker', ability: 'Peacemaker' },
  { frame: 'Ash', page: 'Shuriken', ability: 'Shuriken' },
  { frame: 'Ash', page: 'Blade_Storm', ability: 'Blade Storm' },
  { frame: 'Nidus', page: 'Virulence', ability: 'Virulence' },
  { frame: 'Khora', page: 'Whipclaw', ability: 'Whipclaw' },
  { frame: 'Wisp', page: 'Sol_Gate', ability: 'Sol Gate' },
  { frame: 'Gauss', page: 'Thermal_Sunder', ability: 'Thermal Sunder' },
  { frame: 'Protea', page: 'Blaze_Artillery', ability: 'Blaze Artillery' },
  { frame: 'Xaku', page: 'Grasp_of_Lohk', ability: 'Grasp of Lohk' },
  { frame: 'Xaku', page: 'The_Vast_Untap', ability: 'The Vast Untap' },
  { frame: 'Revenant', page: 'Reave', ability: 'Reave' },
  { frame: 'Sevagoth', page: 'Reap', ability: 'Reap' },
  { frame: 'Yareli', page: 'Aquablades', ability: 'Aquablades' },
  { frame: 'Lavos', page: 'Ophidian_Bite', ability: 'Ophidian Bite' },
  { frame: 'Dante', page: 'Dark_Verse', ability: 'Dark Verse' },
  { frame: 'Kullervo', page: 'Wrathful_Advance', ability: 'Wrathful Advance' },
  // Abilities kept for their armour strip rather than their damage.
  { frame: 'Nekros', page: 'Terrify', ability: 'Terrify' },
  { frame: 'Ash', page: 'Seeking_Shuriken', ability: 'Seeking Shuriken' },
  { frame: 'Mag', page: 'Polarize', ability: 'Polarize' },
  { frame: 'Nyx', page: 'Psychic_Bolts', ability: 'Psychic Bolts' },
];

const force = process.argv.includes('--force');

const stripTemplates = (text: string): string => text.replace(/\{\{[^{}]*\}\}/g, ' ').replace(/\s+/g, ' ').trim();

/** Damage types the game uses, mapped from the wiki's `{{D|Blast}}` markers. */
const DAMAGE_MARKERS = [
  'impact', 'puncture', 'slash', 'heat', 'cold', 'electricity', 'toxin', 'blast',
  'corrosive', 'gas', 'magnetic', 'radiation', 'viral', 'true', 'void', 'tau',
];

/**
 * A template parameter. The value runs to the end of the line and is then cut where the next
 * parameter starts ("| name = ..."), because stopping at the first pipe would truncate
 * "800 ({{D|Blast}} damage)" in the middle of the damage marker.
 */
function templateParam(wikitext: string, key: string): string | null {
  const re = new RegExp(`\\|\\s*${key}\\s*=\\s*([^\\n]+)`, 'gi');
  const values = [...wikitext.matchAll(re)].map((match) =>
    match[1].replace(/\s*\|\s*[a-z_]+\s*=.*$/i, '').trim(),
  );
  return values.length ? values.join('<br>') : null;
}

/**
 * Damage type of the ability, read from the `{{D|...}}` markers next to the strength value.
 * Falls back to the page's own category, which the wiki fills in for damage abilities.
 */
function damageTypeOf(wikitext: string, strengthRaw: string): string | null {
  const marked = [...strengthRaw.matchAll(/\{\{\s*D\s*\|\s*([A-Za-z]+)/g)].map((match) => match[1].toLowerCase());
  if (marked.length) return marked.find((type) => DAMAGE_MARKERS.includes(type)) ?? null;
  const category = /\[\[Category:([A-Za-z]+)_Damage\]\]/i.exec(wikitext);
  if (category) {
    const type = category[1].toLowerCase();
    return DAMAGE_MARKERS.includes(type) ? type : null;
  }
  return null;
}

/** Splits "<a / b / c> (label)<br/><d - e / ...> (other label)" into labelled segments. */
function segments(strengthRaw: string): { numbers: number[]; label: string; raw: string }[] {
  return strengthRaw
    .split(/<br\s*\/?>/i)
    .map((part) => {
      const clean = stripTemplates(part);
      const numbers = (clean.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.')));
      const label = clean.replace(/[\d.,%]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      return { numbers, label, raw: part };
    })
    .filter((segment) => segment.numbers.length > 0);
}

/**
 * Whether the ability's own prose says the damage is per second. The infobox alone is not
 * enough: Miasma's strength line reads "110 / 125 / 135 / 150 (Viral damage)" and only the
 * ability description says "per second".
 */
function isPerSecond(wikitext: string, maxDamageValue: number): boolean {
  // Only the descriptive `info` paragraph counts. The infobox itself joins its segments with
  // <br/>, so reading it makes Inferno's direct hit inherit the ring's "per second".
  // Some pages (Miasma) have no `info` parameter, so the description has to be found in the rest
  // of the page. The strength line is removed first, because its <br/>-joined segments would
  // otherwise run together.
  const info = templateParam(wikitext, 'info');
  // `??` would keep an empty string: these pages put several parameters on one line, so the
  // value sometimes comes back empty even though the description is there.
  const source = info && info.trim().length > 40 ? info : wikitext.replace(/\|\s*strength\s*=[^\n]*/gi, ' ');
  const prose = stripTemplates(source.replace(/\[\[[^\]]*\]\]/g, ' ')).replace(/<br\s*\/?>/gi, '. ');
  // The sentence that carries the damage number is the one that decides: Inferno's ring and its
  // direct hit sit in the same paragraph, and only the ring is per second.
  return prose
    .split(/\.\s/)
    .some((sentence) => /per\s+second/i.test(sentence) && sentence.includes(String(maxDamageValue)));
}

/** Max-rank duration in seconds, from `| duration = 7 / 10 / 12 / 15 s`. */
function durationOf(wikitext: string): number | null {
  const raw = templateParam(wikitext, 'duration');
  if (!raw) return null;
  const numbers = stripTemplates(raw).match(/\d+(?:[.,]\d+)?/g);
  return numbers?.length ? Number(numbers[numbers.length - 1].replace(',', '.')) : null;
}

/** The max-rank damage number of the strength line, e.g. "150 / 300 / 500 / 800 (Blast damage)". */
function maxDamage(strengthRaw: string): number | null {
  const first = stripTemplates(strengthRaw.split(/<br\s*\/?>/i)[0] ?? '');
  const numbers = first.match(/\d+(?:[.,]\d+)?/g);
  return numbers?.length ? Number(numbers[numbers.length - 1].replace(',', '.')) : null;
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const out: {
    frame: string; ability: string; damageType: string | null; baseDamage: number | null;
    radius: number | null; page: string;
    armorStrip: DamageAbilityData['armorStrip'];
    perSecond: boolean; durationSeconds: number | null;
    extraDot: { perSecond: number; damageType: string | null; seconds: number } | null;
    statusProcs: { type: string; stacks: number; seedFraction?: number; seed?: number }[];
    damageComponents: { type: string; amount: number }[];
    modes: Record<string, any>;
    statusRamp: { type: string; procsPerSecond: number; maxStacks: number } | null;
    distanceFalloff: DamageAbilityData['distanceFalloff'];
    prose: Partial<DamageAbilityData>;
  }[] = [];
  let failures = 0;

  for (const entry of ABILITIES) {
    const file = join(OUT_DIR, `${entry.page}.wiki`);
    let wikitext: string;
    try {
      wikitext = await readFile(file, 'utf8');
      if (force) throw new Error('force');
    } catch {
      const url = `https://wiki.warframe.com/w/${encodeURIComponent(entry.page).replace(/%2F/g, '/')}?action=raw`;
      const response = await fetch(url, {
        headers: { 'user-agent': 'wfcalc/0.1 (offline damage calculator)' },
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        console.error(`FAIL  ${entry.ability}: ${String(response.status)}`);
        failures++;
        continue;
      }
      wikitext = await response.text();
      if (/<!DOCTYPE html>/i.test(wikitext)) {
        console.error(`FAIL  ${entry.ability}: page missing`);
        failures++;
        continue;
      }
      await writeFile(file, wikitext);
    }

    const armorStrip = ARMOR_STRIP[entry.ability] ?? null;
    const statusProcs = STATUS_PROCS[entry.ability] ?? [];
    const damageComponents = DAMAGE_COMPONENTS[entry.ability] ?? [];
    const modes = ABILITY_MODES[entry.ability] ?? {};
    const statusRamp = STATUS_RAMP[entry.ability] ?? null;
    const distanceFalloff = ABILITY_FALLOFF[entry.ability] ?? null;
    const strengthRaw = templateParam(wikitext, 'strength');
    if (!strengthRaw && !armorStrip) {
      console.error(`SKIP  ${entry.ability}: no strength line`);
      failures++;
      continue;
    }
    const damageType = strengthRaw ? damageTypeOf(wikitext, strengthRaw) : null;
    // No damage type means no damage: the strength line of a strip-only ability (Terrify,
    // Psychic Bolts) carries the strip percentage, not an amount of damage.
    const baseDamage = strengthRaw && damageType ? maxDamage(strengthRaw) : null;
    const durationSeconds = strengthRaw ? durationOf(wikitext) : null;
    // Damage that ticks: either the main value is "per second" (Miasma) or the infobox carries
    // a second, ticking segment next to the direct hit (Inferno's ring of fire).
    const perSecond = Boolean(strengthRaw && baseDamage !== null && isPerSecond(wikitext, baseDamage));
    const extra = strengthRaw ? segments(strengthRaw).slice(1).find((segment) => /per second|\/s\b/.test(segment.label)) : undefined;
    const extraDot = extra && durationSeconds
      ? {
          perSecond: extra.numbers[extra.numbers.length - 1],
          // The damage type lives in the {{D|...}} marker, which stripping templates removes.
          damageType: damageTypeOf(wikitext, extra.raw),
          seconds: durationSeconds,
        }
      : null;
    // A "strength" of 1 or 1.25 is a multiplier or a percentage, not damage; the infobox mixes
    // quantities. Only entries that name a damage type and carry a plausible amount are kept.
    if (!armorStrip && (!damageType || baseDamage === null || baseDamage < 10)) {
      console.error(`SKIP  ${entry.ability}: strength is not a damage amount (${String(baseDamage)})`);
      failures++;
      continue;
    }
    const rangeRaw = templateParam(wikitext, 'range') ?? '';
    const rangeNumbers = stripTemplates(rangeRaw).match(/\d+(?:[.,]\d+)?/g);
    const radius = rangeNumbers?.length ? Number(rangeNumbers[rangeNumbers.length - 1].replace(',', '.')) : null;

    out.push({
      frame: entry.frame, ability: entry.ability, damageType, baseDamage, radius, page: entry.page,
      armorStrip, perSecond, durationSeconds, extraDot, statusProcs, damageComponents, modes, statusRamp, distanceFalloff,
      prose: PROSE_FACTS[entry.ability] ?? {},
    });
    console.log(
      `${entry.frame.padEnd(11)} ${entry.ability.padEnd(20)} ${String(baseDamage).padStart(6)}${perSecond ? '/s' : '  '} ${String(damageType ?? '?').padEnd(11)} r=${String(radius ?? '-').padEnd(5)} `
        + (armorStrip ? `strip ${String(armorStrip.value)}${armorStrip.mode === 'percent' ? '%' : 'pts'} ` : '')
        + (extraDot ? `+ ${String(extraDot.perSecond)}/s ${String(extraDot.damageType)} x${String(extraDot.seconds)}s` : '')
        + (statusProcs.length ? ` status ${statusProcs.map((p) => `${String(p.stacks)}x${p.type}`).join('+')}` : ''),
    );
  }

  await writeFile(OUT_JSON, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`\n${String(out.length)} damage abilities -> data/raw/damage-abilities.json${failures ? `, ${String(failures)} skipped` : ''}`);
}

await main();
