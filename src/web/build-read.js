/**
 * A build from a screenshot of the in-game Upgrades screen (issue #321): finds the cards
 * (build-vision.js), reads each name against the mods that fit the weapon (build-glyphs.js) and
 * puts the result together as the Build tab's mods, Exilus and arcane, each with how sure the
 * reading is and the next best names to pick instead.
 */
import { arcaneArea, cyanMask, findBars, inkOf, layoutOf, nameArea, readDots } from './build-vision.js';
import { blurred, distance, fit, linesOf, normaliseLine, renderName, standardised } from './build-glyphs.js';

/** Candidates kept after the quick comparison for the exact one. */
const SHORTLIST = 12;
/** Names offered besides the best reading. */
const ALTERNATIVES = 4;
/** A reading whose distance to the next best name is below this is marked unsure. */
const SURE_MARGIN = 0.12;
/**
 * A reading further than this from its name, per line of text, is marked unsure however far the
 * next name is: the name read is not on the card. Right readings of the creator frames stay below
 * 0.42.
 */
const SURE_DISTANCE = 0.5;

/** Whether the best name `pick` is sure, given the next best `next` and the lines it was read from. */
const isSure = (pick, next, lineCount) => pick.distance <= SURE_DISTANCE * lineCount && (!next || next.distance - pick.distance >= SURE_MARGIN);

/** Draws names with a model for both comparisons, each text once. */
export function drawerFor(model) {
  const cache = new Map();
  return (text) => {
    let drawn = cache.get(text);
    if (!drawn) {
      const plain = blurred(renderName(text, model));
      drawn = { plain, standard: standardised(plain) };
      cache.set(text, drawn);
    }
    return drawn;
  };
}

/** The ways to put a name on `count` lines: the whole name on one, or split at a space over two. */
function splits(name, count) {
  if (count === 1) return [[name]];
  const words = name.split(' ');
  return words.slice(1).map((_, k) => [words.slice(0, k + 1).join(' '), words.slice(k + 1).join(' ')]);
}

const widthPenalty = (line, drawn) => Math.abs(Math.log(drawn.width / line.width)) * 1.5;

/** Quick score (higher is better) of a name on the card's lines: stretched correlation, best split. */
function quickScore(lines, name, draw) {
  let best = -Infinity;
  for (const parts of splits(name, lines.length)) {
    const score = parts.reduce((sum, part, i) => sum + fit(lines[i].plain, draw(part).plain), 0) / parts.length;
    best = Math.max(best, score);
  }
  return best;
}

/**
 * Exact distance (lower is better) of a name on the card's lines: warped comparison, best split.
 * Summed over the lines, not averaged: every candidate of a card has as many lines, and a name that
 * differs only on a short second line ("Primed Bane of / Corpus") must not count half as far off.
 */
function exactDistance(lines, name, draw) {
  let best = Infinity;
  for (const parts of splits(name, lines.length)) {
    const total = parts.reduce((sum, part, i) => {
      const drawn = draw(part).standard;
      return sum + distance(lines[i].standard, drawn) + widthPenalty(lines[i].standard, drawn);
    }, 0);
    best = Math.min(best, total);
  }
  return best;
}

/** A normalised line blurred and standardised for the comparisons. */
export function prepare(line) {
  const plain = blurred(line);
  return { plain, standard: standardised(plain) };
}

/** The card's text lines prepared for the comparisons; one or two lines. */
const preparedLines = (area) => linesOf(area).slice(0, 2).map((line) => prepare(normaliseLine(area, line)));

/**
 * The candidates ranked for one card's prepared lines: [{ name, distance }], best first. Only the
 * `shortlist` best by the quick score get the exact comparison.
 */
export function rankNames(lines, names, draw, shortlist = SHORTLIST) {
  if (!lines.length || !names.length) return [];
  return names
    .map((name) => ({ name, quick: quickScore(lines, name, draw) }))
    .sort((a, b) => b.quick - a.quick)
    .slice(0, shortlist)
    .map(({ name }) => ({ name, distance: exactDistance(lines, name, draw) }))
    .sort((a, b) => a.distance - b.distance);
}

/**
 * The rank from the dots, checked against the mod's highest: never above it, and one short with
 * the dots off the bar's centre is a dot that was not seen (a maxed mod's dots sit centred).
 */
export function rankFrom(dots, maxRank) {
  if (maxRank === undefined) return dots.rank;
  if (dots.rank === maxRank - 1 && dots.offCentre > 0.3) return maxRank;
  return Math.min(dots.rank, maxRank);
}

/**
 * Gives every card its best name, never the same mod on two cards (the game does not allow it):
 * the surest reading keeps a contested name, the other card takes its next best.
 */
function assignNames(rankings) {
  const order = rankings
    .map((ranking, index) => ({ index, margin: ranking.length > 1 ? ranking[1].distance - ranking[0].distance : Infinity }))
    .filter(({ index }) => rankings[index].length)
    .sort((a, b) => b.margin - a.margin);
  const taken = new Set();
  const chosen = rankings.map(() => null);
  for (const { index } of order) {
    const pick = rankings[index].find((entry) => !taken.has(entry.name));
    if (!pick) continue;
    taken.add(pick.name);
    chosen[index] = pick;
  }
  return chosen;
}

/** One card's result: { name, rank, sure, alternatives }. */
function cardResult(pick, ranking, { dots, lineCount, modsByName }) {
  const next = ranking.find((entry) => entry.name !== pick.name);
  return {
    name: pick.name,
    rank: rankFrom(dots, modsByName.get(pick.name)?.maxRank),
    sure: isSure(pick, next, lineCount),
    alternatives: ranking.filter((entry) => entry.name !== pick.name).slice(0, ALTERNATIVES).map((entry) => entry.name),
  };
}

/**
 * Reads a build from a screenshot. `options`: `mods` ([{ name, maxRank, isExilus }], the mods that
 * fit the weapon), `arcanes` (names), `models` ({ mods, arcanes }: glyphs.json through glyphModels).
 * Returns { found, slots: 8 x (card result or null), exilus, arcane: { name, sure, alternatives } | null }.
 * `found` is false when no mod cards were seen (not an Upgrades screen).
 */
export function readBuild(img, { mods, arcanes = [], models }) {
  const mask = cyanMask(img);
  const layout = layoutOf(findBars(img, mask));
  const bars = [...layout.slots, layout.exilus];
  if (!bars.some(Boolean)) return { found: false, slots: Array(8).fill(null), exilus: null, arcane: null };
  const draw = drawerFor(models.mods);
  const modsByName = new Map(mods.map((mod) => [mod.name, mod]));
  const anyMod = mods.map((mod) => mod.name);
  const exilusMods = mods.filter((mod) => mod.isExilus).map((mod) => mod.name);
  // Slot 9 is the Exilus slot: only Exilus mods fit there; any mod fits the other eight.
  const candidatesOf = (i) => (i === 8 ? exilusMods : anyMod);
  const lines = bars.map((bar) => (bar ? preparedLines(inkOf(img, nameArea(bar))) : []));
  const rankings = lines.map((cardLines, i) => rankNames(cardLines, candidatesOf(i), draw));
  const picks = assignNames(rankings);
  const results = bars.map((bar, i) => (bar && picks[i]
    ? cardResult(picks[i], rankings[i], { dots: readDots(img, bar, mask), lineCount: lines[i].length, modsByName })
    : null));
  return { found: true, slots: results.slice(0, 8), exilus: results[8], arcane: readArcane(img, layout, arcanes, drawerFor(models.arcanes)) };
}

/** What the game writes under the emblem when no arcane is on: read like a name, it means none. */
export const EMPTY_ARCANE = 'EMPTY ARCANE SLOT';

/**
 * The arcane under its emblem: every text line there is tried (the emblem and the rank diamonds
 * read as lines too). The empty slot's text, on one or two lines, is a candidate like the names.
 */
function readArcane(img, layout, arcanes, draw) {
  const area = arcaneArea(layout);
  if (!area || !arcanes.length) return null;
  const ink = inkOf(img, area, 'highest');
  const lines = linesOf(ink).map((line) => prepare(normaliseLine(ink, line)));
  const candidates = [...arcanes, EMPTY_ARCANE];
  const rankings = [
    ...lines.map((line) => rankNames([line], candidates, draw)),
    ...lines.slice(1).map((line, i) => rankNames([lines[i], line], [EMPTY_ARCANE], draw)),
  ];
  const best = rankings.filter((ranking) => ranking.length).sort((a, b) => a[0].distance - b[0].distance)[0];
  if (!best || best[0].name === EMPTY_ARCANE) return null;
  const next = best[1];
  return { name: best[0].name, sure: isSure(best[0], next, 1), alternatives: best.slice(1, 1 + ALTERNATIVES).map((entry) => entry.name) };
}
