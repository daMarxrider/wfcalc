/**
 * Per-status-type damage (Condition Overload, Galvanized Aptitude/Savvy/Shot, Incarnon perks)
 * adds to Serration-type bonuses on most attacks and multiplies with them on a few
 * (wiki: Condition Overload (Mechanic), "Adding" vs "Multiplying").
 *
 * Attacks listed there as Multiplying, by weapon. '*' is the default profile (no mode picked),
 * 'incarnon' the Incarnon form, anything else a mode name from the snapshot. Kitguns are keyed by
 * "Chamber / Grip" (modular.ts names them "Chamber / Grip / Loader").
 * Left out: Robotic weapons and Amps (no Condition Overload-style source fits them), and attacks the
 * data cannot fire (Zenith's disk, Exodia Contagion, Exalted Umbra Blade waves).
 * tests/condition-overload.test.ts holds the catalog rows; re-read the wiki table when it changes.
 * Update 45: the table has no rows yet for Vondar, Rain & Shine, Dabormu, Rauta Prime or Vitrica
 * Prime, so they add (the default); Corecracker is not in the data (Brysko is not either).
 */
import { lookup } from '../lookup.ts';
/** Secondary kitgun grips: the wiki lists Catchmoon and Tombfinger secondaries as Multiplying with any grip. */
const SECONDARY_GRIPS = ['Gibber', 'Haymaker', 'Lovetap', 'Ramble', 'Ulnaris'];
const secondaryKitgun = (chamber: string): Record<string, string[]> =>
  Object.fromEntries(SECONDARY_GRIPS.map((grip) => [`${chamber} / ${grip}`, ['*', 'Normal Attack']]));

const MULTIPLYING: Record<string, string[]> = {
  Aeolak: ['*', 'Normal Attack', 'Alt-Fire'],
  Alternox: ['*', 'Normal Attack'],
  'Alternox Prime': ['*', 'Normal Attack'],
  'Arca Plasmor': ['*', 'Normal Attack'],
  'Tenet Arca Plasmor': ['*', 'Normal Attack'],
  Basmu: ['*', 'Auto'],
  Battacor: ['*', 'Normal Attack'],
  Bubonico: ['*', 'Auto', 'Burst'],
  Buzlok: ['*', 'Normal Attack', 'Beacon'],
  Cedo: ['Alt-Fire Glaive'],
  'Cedo Prime': ['Alt-Fire Glaive'],
  Cinta: ['*', 'Quick Shot', 'Charged Shot', 'Perfect Shot'],
  'Coda Bassocyst': ['*', 'Normal Attack'],
  'Coda Hema': ['*', 'Normal Attack'],
  Hema: ['*', 'Normal Attack'],
  'Mutalist Cernos': ['Uncharged Shot'],
  Dread: ['incarnon', 'Incarnon Form Charged Shot'],
  Exergis: ['*', 'Normal Attack'],
  Felarx: ['*', 'Normal Attack', 'incarnon', 'Incarnon Form'],
  Fulmin: ['Semi-Auto Mode'],
  Harpak: ['Harpoon'],
  Javlok: ['*', 'Projectile Impact'],
  Latron: ['incarnon', 'Incarnon Form'],
  'Latron Prime': ['incarnon', 'Incarnon Form'],
  Miter: ['incarnon', 'Incarnon Form'],
  // Not in the table: its own page, Bugs ("multiplicative to base damage sources on direct hits from primary fire").
  Onos: ['*', 'Normal Attack'],
  Nataruk: ['*', 'Charged Shot', 'Perfect Shot'],
  Nunchasa: ['Alt-Fire'],
  Paracyst: ['Infested Harpoon', 'Infested Harpoon Contact'],
  Paris: ['incarnon', 'Incarnon Form Charged Shot'],
  'Paris Prime': ['incarnon', 'Incarnon Form Charged Shot'],
  Phantasma: ['Cluster Bombs Impact'],
  'Phantasma Prime': ['Cluster Bombs Impact'],
  Quellor: ['Alt-Fire'],
  Scourge: ['Spear Throw Impact'],
  'Scourge Prime': ['Spear Throw'],
  Shedu: ['*', 'Normal Attack'],
  Stahlta: ['*', 'Auto', 'Alt-Fire'],
  Steflos: ['*', 'Normal Attack'],
  'Steflos Prime': ['*', 'Normal Attack'],
  'Tenet Envoy': ['*', 'Grenade Impact'],
  Torid: ['*', 'Grenade Impact', 'Poison Cloud'],
  Trumna: ['Grenade Impact'],
  'Akarius Prime': ['*', 'Rocket Impact'],
  Aegrit: ['*', 'Direct Hit'],
  Angstrum: ['incarnon', 'Incarnon Form'],
  'Prisma Angstrum': ['incarnon', 'Incarnon Form'],
  'Ballistica Prime': ['incarnon', 'Incarnon Form'],
  Catabolyst: ['Partial Reload Impact', 'Reload From Empty Impact'],
  Cyanex: ['*', 'Projectile Impact', 'Burst Mode'],
  Epitaph: ['*', 'Charged Shot', 'Uncharged Direct Hit'],
  Kunai: ['incarnon', 'Incarnon Form'],
  'Mk1-Kunai': ['incarnon', 'Incarnon Form'],
  'Kuva Seer': ['*', 'Projectile Impact'],
  Seer: ['*', 'Normal Attack'],
  Sepulcrum: ['*', 'Primary-Fire', 'Lock-On Mode'],
  'Tenet Diplos': ['Lock-on Mode'],
  'Tenet Plinx': ['Alt-Fire'],
  'Tenet Spirex': ['*', 'Slug Impact'],
  Zakti: ['*', 'Dart Impact'],
  'Zakti Prime': ['*', 'Normal Attack'],
  Zymos: ['Homing Spore Contact'],
  // Kitguns (primary: the grip the wiki tested; secondary: any grip).
  'Catchmoon / Tremor': ['*', 'Normal Attack'],
  'Sporelacer / Tremor': ['*', 'Normal Attack'],
  'Tombfinger / Brash': ['*', 'Normal Attack'],
  ...secondaryKitgun('Catchmoon'),
  ...secondaryKitgun('Tombfinger'),
  // Melee projectiles (Condition Overload).
  Corufell: ['Charged Projectile'],
  Nepheri: ['Fireballs'],
  Syam: ['First Shockwave', 'Second Shockwave'],
  'Tenet Grigori': ['Energy Disk'],
  Verdilac: ['Energy Wave'],
  'Tenet Agendus': ['Energy Disk'],
  // Arch-guns (Secondary Shiver).
  Arbucep: ['1st Attack', '2nd Attack', '3rd Attack', '4th Attack', '5th Attack', '6th Attack'],
  'Kuva Ayanga': ['*', 'Grenade Impact'],
  'Corvas Prime': ['*', 'Uncharged Shot', 'Charged Shot'],
  Grattler: ['*', 'Projectile Impact'],
  'Larkspur Prime': ['Alt-Fire Projectile Impact'],
  Mandonel: ['*', 'Horizontal Spread'],
  Velocitus: ['*', 'Uncharged Shot', 'Charged Shot'],
};

/** True when this attack multiplies per-status-type damage with Serration instead of adding it. */
export function overloadMultiplies(weapon: string, mode: string | null, incarnonForm: boolean): boolean {
  const attacks = lookup(MULTIPLYING, weapon) ?? lookup(MULTIPLYING, weapon.split(' / ').slice(0, 2).join(' / '));
  if (!attacks) return false;
  if (incarnonForm) return attacks.includes('incarnon');
  return attacks.includes(mode ?? '*');
}

/**
 * Attacks whose bonus is worked out from another damage than their own, by weapon and mode (the same table, column "CO Damage
 * Bonus Relative To Base Damage"; #476). `withoutCombo`: the melee combo multiplies the attack and not the bonus.
 * Left out: charged shots, launcher clusters and Acceltra (#454, waits for the in-game check), Stropha's heavy shot (25%) and
 * the spectral rapiers of the Destrezas (200%), which the data has no attack for, and Zenistar's disc: the table says 1040%, the
 * weapon's own page that Condition Overload does nothing for it.
 */
interface OverloadShare { share: number; withoutCombo?: boolean }
const SHARES: Record<string, Record<string, OverloadShare>> = {
  'Argo & Vel': { 'Heavy Attack Glaive': { share: 1 / 3, withoutCombo: true } },
  'Arum Spinosa': { 'First Heavy Attack - Toxic Spines': { share: 0.2, withoutCombo: true }, 'Second Heavy Attack - Toxic Spines': { share: 0.1, withoutCombo: true } },
  Edun: { 'Polearm Throw': { share: 0.25 } },
  Innodem: { 'Dagger Projectile': { share: 2 } },
  'Quassus Prime': { 'First Heavy Attack - Ethereal Daggers': { share: 0.4, withoutCombo: true }, 'Second Heavy Attack - Ethereal Daggers': { share: 0.2, withoutCombo: true } },
  'Tenet Agendus': { 'Energy Disk': { share: 0.2, withoutCombo: true } },
};

/** What a per-status bonus counts for on this attack, 1 for nearly all. `combo`: the combo multiplier in the attack's damage. */
export function overloadShare(weapon: string, mode: string | null, combo: number): number {
  const rule = mode === null ? undefined : lookup(lookup(SHARES, weapon) ?? {}, mode);
  if (!rule) return 1;
  return rule.withoutCombo ? rule.share / combo : rule.share;
}
