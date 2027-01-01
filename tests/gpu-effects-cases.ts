/** Searches with the effects the GPU's reduced model lacked (#457): one per effect. The tests score every build of four mods. */
import type { BruteForceRequest } from '../src/engine/bruteforce.ts';

const FIGHT = { enemy: 'Bombard', level: 150, pool: 11, simulate: true, kills: 1, limit: 1, workers: 1 };
/** `form` is the API's (the browser test); in a request `base.incarnon` decides. */
type Case = BruteForceRequest & { form?: 'normal' | 'incarnon' };
const search = (weapon: string, base: BruteForceRequest['base'], rest: Partial<Case> = {}): Case => ({ ...FIGHT, weapon, base, ...rest });
const MAX = { stackMode: 'max' as const };

export const EFFECTS: [string, Case][] = [
  ['Secondary Enervate', search('Lex Prime', { arcanes: ['Secondary Enervate'] }, { form: 'normal' })],
  ['Secondary Enervate on pellets that each hit', search('Laetum', { arcanes: ['Secondary Enervate'] }, { form: 'normal' })],
  ['Secondary Enervate at rank 0', search('Lex Prime', { arcanes: [{ name: 'Secondary Enervate', rank: 0 }] }, { form: 'normal' })],
  ['violet shards on a primary', search('Soma Prime', { shards: [{ color: 'violet', bonus: 'primaryElectricity', tauforged: true }, { color: 'violet', bonus: 'primaryElectricity' }] }, { form: 'normal' })],
  // A small magazine: the fights go on after the first reload, where the arcane starts.
  ['Primary Plated Round', search('Latron Prime', { ...MAX, arcanes: ['Primary Plated Round'] }, { form: 'normal' })],
  ['Primary Compression, multiplied', search('Kuva Bramma', { arcanes: ['Primary Compression'], conditions: { aiming: 1 } })],
  ['Primary Compression, added', search('Ambassador', { mode: 'Charge', arcanes: ['Primary Compression'], conditions: { aiming: 1 } })],
  ['Melee Doughty', search('Fragor Prime', { arcanes: ['Melee Doughty'] })],
  ['Melee Duplicate', search('Nikana Prime', { arcanes: ['Melee Duplicate'], comboHits: 100 })],
  ["Dual Toxocyst's Frenzy", search('Dual Toxocyst', { ...MAX, hit: 'head' }, { form: 'normal' })],
  ["Pyrana Prime's second Pyrana", search('Pyrana Prime', { conditions: { pyranaTwin: 1 } })],
  ["Cernos Prime's headshot factor", search('Cernos Prime', { hit: 'head' })],
  ['sniper combo', search('Vectis Prime', { sniperCombo: 20 }, { form: 'normal' })],
  ['next shot: status (Sagek Prime)', search('Sagek Prime', {})],
  ['next shot: crit (Gotva Prime)', search('Gotva Prime', {})],
  ['Prelude of Might', search('Braton Prime', { incarnon: ['Prelude of Might'] }, { form: 'normal' })],
  // One of the two forms that reload; the others spend their charges and stop.
  ['an Incarnon form with a magazine mod', search('Miter', { incarnon: ['form'] }, { form: 'incarnon', fixed: ['Magazine Warp'] })],
  ['half a round (45 x 1.3 = 58.5)', search('Burston', {}, { form: 'normal', fixed: ['Magazine Warp'] })],
  // #477: the shader shares the explosion out over the pellets; Galvanized Aptitude counts for the direct hit only, and so does the head.
  ['an explosion that ignores multishot (Opticor Vandal)', search('Opticor Vandal', { ...MAX, mode: 'Charged Shot', hit: 'head' }, { fixed: ['Galvanized Aptitude'] })],
  ['an explosion of a type the shot has too (Mausolon)', search('Mausolon', { mode: 'Auto' })],
  // #476: the bonus is not on the evolution's damage where it adds, and on all of it where it multiplies.
  ['evolution damage and Galvanized Shot, added (Dual Toxocyst)', search('Dual Toxocyst', { ...MAX, incarnon: ['Carnage Reign', 'form'], buffs: ['eclipse'] }, { form: 'incarnon', fixed: ['Galvanized Shot'] })],
  ['evolution damage and Galvanized Shot, multiplied (Kunai)', search('Kunai', { ...MAX, incarnon: ["Sage's Resolve", 'form'] }, { form: 'incarnon', fixed: ['Galvanized Shot'] })],
  // #481: on top of everything else, Condition Overload's kind of bonus included.
  ["a magazine's first shot, with Eclipse (Vectis)", search('Vectis', { ...MAX, buffs: ['eclipse'] }, { form: 'normal', fixed: ['Primed Chamber', 'Galvanized Aptitude'] })],
  ["a slam with Seismic Wave and Nira's Set (Nikana Prime)", search('Nikana Prime', { mode: 'Slam Attack', frameMods: ["Nira's Hatred"] }, { fixed: ['Seismic Wave'] })],
  ['flat rounds (Viper)', search('Viper', {}, { fixed: ['Stinging Truth'] })],
  ['Microwave counts as a status type (Kuva Nukor)', search('Kuva Nukor', MAX, { fixed: ['Galvanized Shot'] })],
  // #450: a second hit of 25% (50%) of each hit, of a type the builds may or may not have, whose proc that hit seeds.
  ["Resupply's extra hit, Heat", search('Soma Prime', { buffs: ['resupply', 'roar'] }, { form: 'normal' })],
  ["Resupply's extra hit, Viral from a sniper rifle", search('Vectis Prime', { buffs: ['resupply'], resupplyElement: 'viral' }, { form: 'normal' })],
  // #449: two extra hits of one element, and elements that combine with nothing next to mods that do.
  ["Toxic Lash and Resupply's Toxin", search('Soma Prime', { buffs: ['toxic-lash', 'resupply', 'roar'], resupplyElement: 'toxin' }, { form: 'normal' })],
  ["Xata's Whisper on the head", search('Lex Prime', { buffs: ['xatas-whisper'], hit: 'head' }, { form: 'normal' })],
  ['Shock Trooper next to elements that combine', search('Soma Prime', { buffs: ['shock-trooper'] }, { form: 'normal', fixed: ['Infected Clip'] })],
  ['Covenant on a shot that hits the head and explodes', search('Kuva Bramma', { hit: 'head', buffs: ['covenant'], conditions: { covenantDamage: 1000 } })],
  ['a share of its own (Innodem)', search('Innodem', { mode: 'Dagger Projectile' }, { fixed: ['Condition Overload'] })],
];

/** Only for the shader against its JS copy: the copy itself is over 2% off the exact ranking on some of these builds. */
export const COPIES_ONLY: [string, Case][] = [
  // A timed trait buff: the fights with and without it, blended.
  ["Athodai's Overdrive", search('Athodai', { ...MAX, hit: 'head' })],
];
