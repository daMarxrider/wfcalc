/**
 * Turns mod stat text into typed effects.
 *
 * Text comes from WFCD (`levelStats`, one array per rank) and looks like:
 *   "+165% Damage"
 *   "+90% <DT_FIRE_COLOR>Heat"
 *   "On Kill:\n+3.6% Direct Damage per Status Type affecting the target for 20s. Stacks up to 2x."
 *   "x1.03 Damage to Grineer"
 *   "+1.2 Punch Through"
 * Colour/markup tags are stripped, the number and its unit are read, and the rest is
 * matched against an ordered rule table. Anything unmatched marks the mod as `partial`
 * instead of silently pretending the mod does nothing.
 */
import { type DamageType, type Effect, type Faction } from '../types.ts';
import { lookup } from '../lookup.ts';

/** Removes wiki markup tags such as `<DT_ELECTRICITY_COLOR>` and normalises whitespace. */
export function cleanStatText(text: string): string {
  return text
    .replace(/<[A-Z0-9_]+>/g, '')
    .replace(/\\n/g, '\n') // WFCD stores line breaks as a literal backslash + n
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Element name as written in mod text -> damage type key. */
const ELEMENT_BY_NAME: Record<string, DamageType> = {
  impact: 'impact',
  puncture: 'puncture',
  slash: 'slash',
  heat: 'heat',
  fire: 'heat',
  cold: 'cold',
  freeze: 'cold',
  electricity: 'electricity',
  electric: 'electricity',
  toxin: 'toxin',
  poison: 'toxin',
  blast: 'blast',
  corrosive: 'corrosive',
  gas: 'gas',
  magnetic: 'magnetic',
  radiation: 'radiation',
  viral: 'viral',
  true: 'true',
  void: 'void',
  tau: 'tau',
};

/** Faction name as written in mod text -> faction key. */
const FACTION_BY_NAME: Record<string, Faction> = {
  grineer: 'grineer',
  corpus: 'corpus',
  infested: 'infested',
  orokin: 'orokin',
  corrupted: 'orokin',
  murmur: 'murmur',
  sentient: 'sentient',
  sentients: 'sentient',
  narmer: 'narmer',
  tenno: 'tenno',
};

export interface ParsedStats {
  effects: Effect[];
  /** Lines that could not be mapped and are not known utility. */
  unmatched: string[];
  /** Real effects that this model cannot use (movement, healing, slide attacks...). */
  outOfScope: string[];
}

type Mapped = Pick<Effect, 'target' | 'element' | 'faction' | 'op' | 'convertsTo'>;

/**
 * Flat list of `rest of line -> what it modifies`, checked in order.
 * The order matters: "Damage to Grineer" must not be read as plain damage, and
 * "Damage on first shot" must not be read as the generic damage rule.
 */
const TARGET_RULES: [RegExp, Mapped][] = [
  // Conditions that live inside the line itself rather than in a header.
  // Primed Chamber, Charged Chamber: after every other modifier, not added to Serration (wiki; build.ts ATTACK_ONLY).
  [/^damage on first shot(?: in magazine)?$/, { target: 'firstShotDamage', op: 'add' }],

  // "Direct Damage" (Galvanized Aptitude/Savvy/Shot) is a SEPARATE multiplier bucket from
  // base damage mods: it multiplies Serration's result instead of adding to it.
  [/^(?:direct|weapon) damage$/, { target: 'directDamage', op: 'add' }],
  [/^(?:melee |base |rifle |pistol |shotgun |bow |sniper )?damage$/, { target: 'baseDamage', op: 'add' }],

  [/^(?:critical chance|crit chance)$/, { target: 'critChance', op: 'add' }],
  [/^(?:critical damage|critical multiplier|crit damage)$/, { target: 'critDamage', op: 'add' }],
  [/^non[- ]critical hits deal$|^non[- ]critical damage$/, { target: 'nonCritDamage', op: 'add' }],
  [/^ability strength$/, { target: 'abilityStrength', op: 'add' }],
  [/^ability duration$/, { target: 'abilityDuration', op: 'add' }],
  [/^ability range$/, { target: 'abilityRange', op: 'add' }],
  [/^ability efficiency$/, { target: 'abilityEfficiency', op: 'add' }],
  // Movement stats (#268): read by engine/frame-stats.ts only, never by the weapon damage maths.
  [/^sprint speed$/, { target: 'sprintSpeed', op: 'add' }],
  [/^energy max$/, { target: 'energyMax', op: 'add' }],
  [/^status chance$/, { target: 'statusChance', op: 'add' }],
  [/^status duration$/, { target: 'statusDuration', op: 'add' }],
  [/^status damage$/, { target: 'statusDamage', op: 'add' }],
  [/^multishot$/, { target: 'multishot', op: 'add' }],
  [/^(?:fire rate|attack speed)$/, { target: 'fireRate', op: 'add' }],
  [/^reload speed$/, { target: 'reloadSpeed', op: 'add' }],
  [/^magazine capacity$/, { target: 'magazine', op: 'add' }],
  [/^(?:ammo maximum|ammo capacity)$/, { target: 'ammoMax', op: 'add' }],
  [/^punch through$/, { target: 'punchThrough', op: 'add' }],
  [/^accuracy$/, { target: 'accuracy', op: 'add' }],
  [/^combo count chance$/, { target: 'comboCount', op: 'add' }],
  [/^combo duration$/, { target: 'comboDuration', op: 'add' }],
  [/^initial combo$/, { target: 'initialCombo', op: 'add' }],
  [/^heavy attack efficiency$/, { target: 'heavyAttackEfficiency', op: 'add' }],
  [/^melee damage on heavy attack$/, { target: 'heavyAttackDamage', op: 'add' }],
  [/^melee range$|^range$/, { target: 'range', op: 'add' }],
  [/^throw damage$/, { target: 'throwDamage', op: 'add' }],
  [/^beam range$/, { target: 'beamRange', op: 'add' }],
  [/^status chance on lifted enemies$/, { target: 'statusChance', op: 'add' }],
  // Hit location (wiki: Enemy Body Parts) is three separate stats, not one: weak point damage
  // adds to the weak-point multiplier, headshot multiplier bonuses multiply it, and weak point
  // critical chance is a crit chance bonus that only counts on weak points.
  [/^weak ?point damage$/, { target: 'weakPointDamage', op: 'add' }],
  [/^(?:headshot damage|(?:to )?headshot multiplier)$/, { target: 'headshotMultiplier', op: 'add' }],
  [/^(?:weak point|headshot) critical chance$/, { target: 'weakPointCritChance', op: 'add' }],
  [/^bodyshot (?:damage|multiplier)$/, { target: 'bodyshotMultiplier', op: 'add' }],
  [/^finisher damage$/, { target: 'finisherDamage', op: 'add' }],
  [/^heavy attack damage$/, { target: 'heavyAttackDamage', op: 'add' }],
  [/^slam attack damage$/, { target: 'slamAttackDamage', op: 'add' }],
  [/^projectile speed$/, { target: 'projectileSpeed', op: 'add' }],
  [/^(?:weapon )?(?:spread|recoil)$/, { target: 'recoil', op: 'add' }],
  [/^(?:weapon )?zoom(?: while aim gliding)?$/, { target: 'zoom', op: 'add' }],
  [/^(?:weapon )?fire rate$|^fire\/charge rate$/, { target: 'fireRate', op: 'add' }],
  [/^heavy attack wind ?up speed$/, { target: 'heavyAttackSpeed', op: 'add' }],
  [/^(?:blast radius|blast range)$/, { target: 'blastRadius', op: 'add' }],
  [/^chance to explode.*$/, { target: 'explodeChance', op: 'add' }],
  // Update 45's reworked Puncture mods (Piercing Caliber): extra Puncture stacks, not a fraction.
  [/^max puncture stacks$/, { target: 'punctureStacks', op: 'add' }],
  // Forced status procs: Hunter Munitions "+30% chance to apply on Critical".
  [/^chance to apply(?: (?:a |an )?(\w+?)(?: status(?: effect)?)?)?(?: on (?:critical|crit))?$/, { target: 'forcedProc', op: 'add' }],
];

/** "chance to apply <element>": Hunter Munitions, Internal Bleeding, Hemorrhage... Unnamed ones are Slash. */
function forcedProcTarget(text: string): Mapped | null {
  const forced = /^chance to apply(?: (?:a |an )?(\w+?)(?: status(?: effect)?)?)?(?: on (?:critical|crit))?$/.exec(text);
  if (!forced) return null;
  const element = lookup(ELEMENT_BY_NAME, lookup(forced, 1) ?? 'slash') ?? 'slash';
  return { target: 'forcedProc', element, op: 'add' };
}

/** "X% of damage converted into <element>", and the claw augments' "Convert all base Physical Damage to Slash Damage". */
function conversionTarget(rest: string, text: string): Mapped | null {
  const converted = /(?:of )?damage converted into (\w+)/i.exec(rest);
  const intoElement = converted ? lookup(ELEMENT_BY_NAME, converted[1].toLowerCase()) : undefined;
  if (intoElement) return { target: 'convertedDamage', op: 'convert', convertsTo: intoElement };
  const physicalConversion = /^convert all base physical damage to (\w+) damage$/i.exec(text);
  const physicalInto = physicalConversion ? lookup(ELEMENT_BY_NAME, physicalConversion[1].toLowerCase()) : undefined;
  return physicalInto ? { target: 'convertedPhysical', op: 'convert', convertsTo: physicalInto } : null;
}

function factionTarget(rest: string): Mapped | null {
  const faction = /damage to (?:the )?(\w+)/i.exec(rest);
  const key = faction ? lookup(FACTION_BY_NAME, faction[1].toLowerCase()) : undefined;
  return key ? { target: 'factionDamage', faction: key, op: 'add' } : null;
}

/**
 * Internal Bleeding, Hemorrhage (Slash), Magnetic Welt (Magnetic): each Impact proc may add
 * another proc; doubling below 2.5 fire rate is in the engine. Then bare element names, and
 * "<Element> Damage" phrasings.
 */
function elementTarget(text: string): Mapped | null {
  const impactProc = /^impact procs add a (\w+) proc$/.exec(text);
  const procElement = impactProc ? lookup(ELEMENT_BY_NAME, impactProc[1]) : undefined;
  if (procElement) return { target: 'impactProc', element: procElement, op: 'add' };
  const elementName = /^(\w+)(?: damage)?$/.exec(text);
  const element = elementName ? lookup(ELEMENT_BY_NAME, elementName[1]) : undefined;
  return element ? { target: 'element', element, op: 'add' } : null;
}

/** Maps the descriptive part of a stat line onto an effect target. */
export function mapTarget(rest: string): Mapped | null {
  const text = rest.toLowerCase().trim();
  const special = forcedProcTarget(text) ?? conversionTarget(rest, text) ?? factionTarget(rest) ?? elementTarget(text);
  if (special) return special;
  for (const [re, mapped] of TARGET_RULES) if (re.test(text)) return mapped;
  return null;
}

export interface ConditionInfo {
  key: string;
  maxStacks?: number;
  /** The effects read under it so far. */
  effects?: Effect[];
}

/** Recognises a `Condition:` header line, e.g. "On Kill:" or "On Weak Point Hit:". */
export function readConditionHeader(line: string): ConditionInfo | null {
  if (!line.endsWith(':')) return null;
  const head = line.slice(0, -1).toLowerCase().trim();
  // "Stacks up to 5x" (most mods) or "(Max stacks 3)" (Power Throw).
  const stacks = /(?:stacks up to|max stacks) (\d+)\s*x?/i.exec(line);
  const matchers: [RegExp, string][] = [
    [/^on weak point kill$|^on headshot kill$/, 'onWeakPointKill'],
    [/^on weak point hit$|^on headshot$|^on headshot hit$/, 'onWeakPointHit'],
    [/^on kill$|^on melee kill$|^on ability kill$/, 'onKill'],
    [/^on hit$/, 'onHit'],
    [/^when aiming$|^while aiming$/, 'aiming'],
    [/^when sliding$|^while sliding$/, 'sliding'],
    [/^on reload from empty$/, 'onReloadEmpty'],
    [/^on reload$/, 'onReload'],
    [/^when holstered$/, 'holstered'],
    [/^when damaged$/, 'whenDamaged'],
    [/^on ability cast$/, 'onAbilityCast'],
    [/^on consecutive throw/, 'consecutiveThrow'],
    [/^while airborne$/, 'airborne'],
    [/^on block$|^when blocking$/, 'blocking'],
    [/^after wall latch$/, 'wallLatched'],
  ];
  for (const [re, key] of matchers) if (re.test(head)) return { key, maxStacks: stacks ? Number(stacks[1]) : undefined };
  return { key: head.replace(/\W+/g, '_') };
}

interface NumberMatch {
  value: number;
  /** '%' for percentages, 'x' for multipliers, null for flat values. */
  unit: '%' | 'x' | null;
  rest: string;
}

/**
 * Reads the number of a stat line: `+165% Damage`, `x1.03 Damage to Grineer`, `+1.2 Punch Through`.
 * Lines come from cleanStatText, so words are one space apart.
 */
export function readNumber(text: string): NumberMatch | null {
  const m = /^(x?) ?([+-]?\d+(?:[.,]\d+)?) ?([%xsm])? (.+)$/i.exec(text);
  if (!m) return null;
  const explicit = m[1].toLowerCase() === 'x';
  const raw = lookup(m, 3)?.toLowerCase();
  // `s` and `m` are units ("12s Combo Duration", "6m Enemy Radar"), not multipliers.
  let unit: NumberMatch['unit'] = null;
  if (explicit || raw === 'x') unit = 'x';
  else if (raw === '%') unit = '%';
  return { value: Number(m[2].replace(',', '.')), unit, rest: m[4].trim() };
}

/**
 * Strips bookkeeping tails (`for 20s`, `Stacks up to 5x`, parentheticals) from a stat line.
 * Lines come from cleanStatText, so words are one space apart.
 */
function stripQualifiers(text: string): string {
  return text
    .replace(/ ?for \d+(?:\.\d+)? ?s(?:econds)?\.?/gi, '')
    .replace(/ ?stacks? up to \d+ ?[x%]?\.?/gi, '')
    .replace(/ ?per (?:status type|status|unique status|status effect)(?: affecting the target)?/gi, '')
    .replace(/ ?multishot cannot be modified\.?/gi, '')
    // Combo scaling is a multiplier on the value, handled by the engine; strip the wording.
    .replace(/ ?(?:stacks? with|per) combo multiplier\b/gi, '')
    // "(x2 for Bows)" is also handled by the engine: keep the words until the flag is read.
    .replace(/ ?\(x2 for bows\)/gi, ' (x2 for Bows)')
    .replace(/ ?per combo count\b/gi, '')
    .replace(/ ?on (?:your )?(?:next shot|next attack|melee strikes?|strikes?)\b/gi, '')
    // Arcanes scope their buff: "+90% Fire Rate to Primary Weapons", "+180% Damage to Melee Weapons".
    .replace(/ ?(?:to|on|for|with) (?:your )?(?:primary|secondary|melee|shotgun|pistol|rifle|bow|sniper|arch-?gun)\b.*$/gi, '')
    .replace(/ ?when (?:aiming|sliding|holstered|airborne|blocking)\b/gi, '')
    // Update 45's mercy mods (Exploitation): read as the mercyOpen condition (conditionOf).
    .replace(/ ?to enemies open to mercy kills\b/gi, '')
    .replace(/ ?while (?:aiming|aim gliding|sliding|airborne|blocking|holstered)\b/gi, '')
    .replace(/ ?\([^()]*\) ?$/g, '')
    .replace(/\.$/, '')
    .replace(/ and$/i, '')
    .trim();
}

/**
 * Stat lines that never affect damage output (utility, syndicate effects, sentinel/K-Drive/
 * Railjack extras). They are dropped silently so `partial` only flags real gaps.
 */
const NOISE_RULES: RegExp[] = [
  /^(?:converts? )?(?:primary|secondary|sniper|shotgun)?\s*ammo pickup/i,
  /^(?:primary|secondary|sniper|shotgun) ammo (?:pickup|conversion)/i,
  /^converts .*ammo/i,
  /^\d+%? ?'[a-z]+'$/i,
  /^reveals? (?:target|enemies)/i,
  /^(?:a )?chance to (?:open|stagger|stun|resist|unlock)/i,
  /^(?:reduced damage by|damage during bleedout|faster knockdown)/i,
  /^\d+%? from health orbs$/i,
  /^health per hit$/i,
  /^movement speed when aiming$/i,
  /^creates? /i,
  /^enemies killed explode/i,
  /^\+?\d+m (?:loot|enemy) radar$/i,
  /^.*turret.*$/i,
  /^.*railjack.*$/i,
  /^.*hijacked.*$/i,
  /^.*sentinel.*$/i,
  /^.*companion.*$/i,
  /^.*ore gaze.*$/i,
  /^.*k-drive.*$/i,
  /^.*(?:conservation|fishing|mining).*$/i,
  /^.*pickpocket.*$/i,
  /^-?\d+%? (?:chance to )?(?:proc|apply) /i,
  /^instant (?:reload|weapon swap)/i,
  /^(?:on kill|on hit)?:?\s*-?\d+% (?:weapon )?(?:shield|health|energy|overguard|sprint|parkour|mobility|loot|chance)/i,
  /^enables tennokai/i,
  /^\([^)]*\)$/,
  /^refresh double jump/i,
  /^\d+\s*(?:m )?(?:beam range|heal rate)/i,
  /^\d+%? (?:dodge|revive|cast(?:ing)?|sprint|movement|slide|parkour|mobility) speed/i,
  /^\d+ initial combo\b/i,
  /^(?:you will|fatal strikes|this mod|the beauty)/i,
  /^\d+%? (?:heavy attack efficiency|combo efficiency)$/i,
  /^\d+%? magazine reloaded\/s/i,
  /^\d+%? (?:weapon )?recoil and/i,
  /^\d+%? movement speed( when aiming| for \d+s)?$/i,
  /^reduces the chance an enemy will hear gunfire/i,
  /^\d+\s*(heal rate|bounce|attraction range|parry angle)/i,
  /^\d+%? (sprint|dodge|revive) (speed|rate)$/i,
  /^\d+%? mobility/i,
  /^\d+%? chance to reduce the stagger/i,
  /^\d+ health stolen each hit/i,
  /^blocking taunts/i,
  /^reset melee combo timer/i,
  /^fast strikes/i,
  /^killing enemies grants allies/i,
  /^\d+%? additional combo count chance on lifted/i,
  /^melee attacks knock down enemies/i,
  /^\d+%? magazine capacity for .* on secondary weapon/i,
  /^\d+%? beam range for .*stacks up to/i,
  /^\d+ initial combo for .*stacks up to/i,
  /damage block$/i,
  /^restores? \d+ health/i,
  /^enemies have a .*chance to drop/i,
  /^killing enemies reduces/i,
  /^secondaries gain/i,
  /^allies gain/i,
  /^increases? .* by \d+% for \d+s/i,
  /^while (crouching|airborne|aiming|sliding|blocking)$/i,
  /^converts? all elemental damage from these claws/i,
  /finisher attacks after warframe blocks/i,
];

/**
 * Keywords that mark a stat line as out of scope: real game effects that cannot change
 * weapon damage numbers in this model (movement, healing, slide attacks, block, ...).
 * Keeping them separate from genuinely unknown lines is what makes the coverage report honest.
 */
const OUT_OF_SCOPE_KEYWORDS: RegExp[] = [
  /movement speed|sprint|dodge|evasion|revive speed|mobility/i,
  /health orb|heal rate|life steal|restores? \d+ health/i,
  /bounce|attraction range|parry angle/i,
  /stagger|knockdown|resist/i,
  /magazine reloaded|holstered reload/i,
  /slide attack|wall latch|aerial melee|crouching/i,
  /energy rate|ability efficiency by|ability duration by/i,
  /reflected|damage block|channeling/i,
  /canticle|invocation|conclave|fighting form/i,
  /combo count chance|combo counter|reset melee combo/i,
  /secondary weapon for|squad begins|allies gain|affinity range/i,
  /charge rate/i,
  /drop a universal orb|universal orb/i,
  // Stats on a different weapon or on the player, not on this weapon's damage.
  /secondary weapon/i,
  /damage taken|marked zone|pull all enemies/i,
  // Point Attraction (Update 45): Void status pulls bullets to the target, no kill-speed effect.
  /apply void status/i,
  // Syndicate augment stats: +1 'Truth' (Gilded Truth), +1 'Purity' (Soaring Truth).
  /tennokai|^\+[\d.]+ '[a-z]+'$|curse:/i,
  // Range and utility melee stats. Shattering Impact's armour reduction is modelled by the
  // --shattering-impact flag, not as a damage effect of the mod itself.
  /^[+-]?\d+\s*range\b/i,
  /reduces? enemy armor|armor by \d+/i,
];

/**
 * Damage effects this model does not have, which the two lists above would take: they mark the mod as a lower bound (#481).
 * True Punishment, Energy Channel, Lohk Canticle, Hunter Synergy and Mecha Overdrive.
 */
const LOST_EFFECTS = /additional combo count chance$|^converts \d+% of energy used|^killing enemies grants allies .*fire rate|primary weapon .* added to companion$/i;

/** Returns true when a stat line is a real effect that this model cannot use. */
export function isOutOfScope(line: string): boolean {
  const text = line.toLowerCase().trim();
  return !LOST_EFFECTS.test(text) && OUT_OF_SCOPE_KEYWORDS.some((re) => re.test(text));
}

/** Returns true when a stat line is known to be irrelevant to damage maths. */
export function isNoise(line: string): boolean {
  const text = line.toLowerCase().trim();
  return !LOST_EFFECTS.test(text) && NOISE_RULES.some((re) => re.test(text));
}

/**
 * Splits a stat block into individual lines. WFCD packs a whole mod into one entry
 * per rank and multi-line conditions arrive as `"On Kill:\n+30% Multishot ..."`.
 */
export function splitStatLines(stats: string[]): string[] {
  return stats
    .flatMap((s) => cleanStatText(s).split('\n'))
    // The posture mods: how the companion behaves, then the effect on the same line.
    .flatMap((s) => s.split(/(?<=^the companion [^.]*\.) (?=\+|attacks inflict)/i))
    // Proton Snap: what it gives lasts 20 s from the latch, so it is a condition like "On Kill:".
    .map((s) => s.replace(/^hold wall latch for \d+s to gain /i, 'After Wall Latch: '))
    // Volatile Variant: the status chance is the explosion's alone (wiki).
    .map((s) => s.replace(/^(.*strike enemies directly have \+\d+m radius and \+\d+% status chance)\.?$/i, '$1 (explosion only)'))
    // Arcanes pack the condition inline: "On Weak Point Hit: Gain +300% damage".
    .flatMap((s) => {
      const inline = /^((?:On|When|While|After)\b[^:]{0,40}?): ?(\S.*)$/i.exec(s);
      return inline ? [`${inline[1]}:`, inline[2]] : [s];
    })
    // "+40% Weapon Recoil and +40% Accuracy" is two effects on a single line. A tail after the
    // last one ("for 12s. Stacks up to 40x.") covers both (wiki: Primary Blight, 144% at 40x).
    .flatMap((s) => {
      const parts = s.split(/ and (?=[+-]?\d)/);
      const tail = / (?:for \d+(?:\.\d+)? ?s\b.*|stacks? up to .*)$/i.exec(parts[parts.length - 1])?.[0] ?? '';
      return parts.map((part, i) => (part && i < parts.length - 1 ? part + tail : part));
    })
    // "+25% Critical Chance and Damage" means both stats.
    .flatMap((s) => {
      const both = /^(\S+%?) (?:Critical|Crit) Chance and Damage(.*)$/i.exec(s);
      return both ? [`${both[1]} Critical Chance${both[2]}`, `${both[1]} Critical Damage${both[2]}`] : [s];
    })
    .map((s) => s.replace(/^and\s+/i, ''))
    // "Non-Critical hits deal +240% damage" -> "+240% Non-Critical damage" (number first).
    .map((s) => {
      const nonCrit = /^non[- ]critical hits deal ([+-]?\d+(?:[.,]\d+)?)%/i.exec(s);
      return nonCrit ? `${nonCrit[1]}% Non-Critical damage` : s;
    })
    // "Impact Status Effects have 35% chance to apply a Slash Status Effect" -> "35% Impact procs add a Slash proc".
    .map((s) => s.replace(/^impact status effects have (\d+(?:[.,]\d+)?)% chance to apply an? (\w+) status effect.*$/i, '$1% Impact procs add a $2 proc'))
    // Arcanes phrase effects as "Gain +60% Corrosive Damage" or "21% chance for +45% Critical Chance".
    .map((s) => s.replace(/^gain\s+/i, ''))
    // Auras: "Squad receives +12% Status Chance" (Elemental Focus) is the stat itself.
    .map((s) => s.replace(/^squad receives\s+(?=[+-]?\d)/i, ''))
    // "Increase max stacks of Puncture Status by +1" (Update 45's Piercing Caliber) -> "+1 Max Puncture Stacks".
    .map((s) => s.replace(/^increase max stacks of (\w+) status by ([+-]?\d+)$/i, '$2 Max $1 Stacks'))
    .map((s) => s.replace(/^\d+(?:[.,]\d+)?%\s+chance\s+(?:for|to gain)\s+/i, ''))
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * The condition of a stat line. A header condition wins; otherwise look for a condition inside
 * the line itself. Both can apply: "On Kill:\n+120% Critical Damage when Aiming" needs both toggles.
 */
function conditionOf(num: NumberMatch, header: ConditionInfo | null): string | undefined {
  const inlineWord = /\b(?:when|while) (aiming|sliding|holstered|(?<!^zoom while )aim gliding)\b/i.exec(num.rest)?.[1].toLowerCase();
  // One switch stands for both ("sliding / aim gliding"). Zoom changes no result, so it needs none.
  const inlineKey = inlineWord === 'aim gliding' ? 'sliding' : inlineWord;
  let condition = header?.key;
  if (inlineKey) condition = condition ? `${condition}+${inlineKey}` : inlineKey;
  if (!condition && /^damage on first shot/i.test(num.rest)) condition = 'firstShot';
  if (!condition && /\bon lifted enemies\b/i.test(num.rest)) condition = 'enemyLifted';
  if (/\bopen to mercy kills\b/i.test(num.rest)) condition = condition ? `${condition}+mercyOpen` : 'mercyOpen';
  return condition;
}

/**
 * The line's own stack cap, else its header's. "Stacks up to 240%" is a cap on the total,
 * "Stacks up to 5x" is a stack count.
 */
function maxStacksOf(num: NumberMatch, header: ConditionInfo | null): number | undefined {
  const stacks = /stacks? up to (\d+) ?([x%])?/i.exec(num.rest);
  if (!stacks) return header?.maxStacks;
  if (stacks[2] === '%' && num.unit === '%' && num.value > 0) return Math.max(1, Math.round(Number(stacks[1]) / num.value));
  return Number(stacks[1]);
}

/** The effect's value: a fraction for percentages, the bonus part of a multiplier, else the flat amount. */
function valueOf(num: NumberMatch): number {
  if (num.unit === '%') return num.value / 100;
  return num.unit === 'x' ? num.value - 1 : num.value;
}

/** One stat line as an effect, under the condition header it sits below; null when it maps to nothing. */
function lineEffect(line: string, header: ConditionInfo | null): Effect | null {
  const num = readNumber(line);
  const mapped = mapTarget(num ? stripQualifiers(num.rest) : stripQualifiers(line));
  // Conversion mods carry no number: "Convert all base Physical Damage to Slash Damage".
  if (!num) return mapped?.op === 'convert' && mapped.convertsTo ? { ...mapped, value: 1, raw: line } : null;
  if (!mapped) return null;
  // Amalgam Furax Body Count: a melee mod whose Fire Rate goes to another weapon.
  if (/\bfor secondary weapons$/i.test(line)) return null;
  // A timed Sprint Speed line (Runtime "for 15s after Hacking", Hysterical Assault "for 5s") is no standing bonus; "after" alone never maps to the target.
  if ((mapped.target === 'sprintSpeed' || mapped.target === 'energyMax') && /\bfor \d/i.test(line)) return null;

  const effect: Effect = { ...mapped, value: valueOf(num), raw: line };
  const condition = conditionOf(num, header);
  if (condition) effect.condition = condition;
  const maxStacks = maxStacksOf(num, header);
  if (maxStacks !== undefined) effect.maxStacks = maxStacks;
  if (header) shareCap(header, effect);
  addFlags(effect, num);
  if (mapped.op === 'convert') effect.value = Math.abs(effect.value);
  // Proton Snap (wiki): its status chance is added after the mods, not to them.
  if (condition === 'wallLatched' && mapped.target === 'statusChance') effect.op = 'flat';
  return effect;
}

/** The wording the engine handles itself: combo scaling, the bow doubling, per status type, flat amounts. */
function addFlags(effect: Effect, num: NumberMatch): void {
  if (/combo multiplier|combo count/i.test(num.rest)) effect.scalesWithCombo = true;
  // "(x2 for Bows)": fire rate and similar stats double on bows.
  if (/x2 for bows/i.test(num.rest)) effect.doublesForBows = true;
  if (/\bper (?:status type|status|unique status|status effect)/i.test(num.rest)) effect.perStatusType = true;
  if (/\(explosion only\)/i.test(num.rest)) effect.explosionOnly = true;
  if (num.unit === null) effect.flat = true;
}

/**
 * "On Hit: +100% Multishot, -180% Accuracy for 2s. Stacks up to 4x.": the cap on the last line is the whole condition's (wiki,
 * Split Flights).
 */
function shareCap(header: ConditionInfo, effect: Effect): void {
  header.effects = [...header.effects ?? [], effect];
  if (effect.maxStacks) for (const earlier of header.effects) earlier.maxStacks ??= effect.maxStacks;
}

/**
 * Parses one mod's per-rank stat strings into effects.
 * `ranks` is WFCD `levelStats`: `[{stats: [...]}, ...]`, one entry per rank.
 * Effects are read from the highest rank; the engine scales them linearly
 * (`value * rank / maxRank`), which is how Warframe mods grow.
 */
/**
 * A card's leading condition header ("When Aiming:", "With Melee Equipped:"). WFCD drops it from the
 * per-rank stats, so build-data and tools/reparse-movement-mods.ts read it from the card text with this one pattern.
 */
export const CARD_HEADER = /^((?:On|When|While|With)\b[^:\n]{0,40}:)\n/i;

export function parseModEffects(ranks: string[][]): ParsedStats {
  const effects: Effect[] = [];
  const unmatched: string[] = [];
  const outOfScope: string[] = [];
  // DE repeats a max-rank passive (Primary Merciless "+30% Reload Speed", Primary Deadhead
  // "+30% Headshot Multiplier") twice: as the last line under the condition, and as a stat of
  // its own. The standalone copy is the passive; read under the header it became a conditional
  // effect, counted twice.
  const topStats = ranks[ranks.length - 1] ?? [];
  const perStat = topStats.map((stat) => splitStatLines([stat]));
  const standalone = new Set(perStat.filter((lines) => lines.length === 1).map((lines) => lines[0]));
  const passives = new Set(perStat.filter((lines) => lines.length > 1).flat().filter((line) => standalone.has(line)));
  const top = perStat.flatMap((lines) => lines.map((line) => ({
    line,
    // The copy inside a multi-line stat is dropped; the standalone copy is read with no header.
    skip: lines.length > 1 && passives.has(line),
    passive: lines.length === 1 && passives.has(line),
  })));

  let header: ConditionInfo | null = null;
  for (const { line, skip, passive } of top) {
    if (skip) continue;
    const nextHeader = readConditionHeader(line);
    if (nextHeader) {
      header = nextHeader;
      continue;
    }
    if (isNoise(line)) continue;
    const effect = lineEffect(line, passive ? null : header);
    if (effect) effects.push(effect);
    else (isOutOfScope(line) ? outOfScope : unmatched).push(line);
  }

  return { effects, unmatched, outOfScope };
}
