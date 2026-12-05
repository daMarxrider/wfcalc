/**
 * Weapon recipes from DE's Public Export: the reader, and the shipped file against the snapshot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recipeOf, type RecipeData } from '../src/drops/recipes.ts';
import { recipesFromExport } from '../tools/fetch-recipes.ts';

const recipe = (resultType: string, ingredients: [string, number][], more: object = {}) => ({
  uniqueName: `${resultType}Blueprint`, resultType, buildPrice: 15_000, buildTime: 43_200, skipBuildTimePrice: 50, num: 1,
  ingredients: ingredients.map(([ItemType, ItemCount]) => ({ ItemType, ItemCount })), ...more,
});
const WEAPONS = [
  { uniqueName: '/W/Soma', name: 'Soma Prime' }, { uniqueName: '/W/Velocitus', name: '<ARCHWING> Velocitus' },
  { uniqueName: '/W/Bramma', name: 'Kuva Bramma' }, { uniqueName: '/W/Nameless' },
];
const NAMED = [...WEAPONS, { uniqueName: '/R/Cell', name: 'Orokin Cell' }, { uniqueName: '/R/Barrel', name: 'Soma Prime Barrel' }];
const built = recipesFromExport([
  recipe('/W/Soma', [['/R/Barrel', 1], ['/R/Cell', 10]]),
  recipe('/W/Soma', [['/R/Cell', 99]], { buildPrice: 1 }),
  recipe('/W/Velocitus', [['/R/Unknown/VelocitusStock', 1]]),
  recipe('/W/Bramma', []),
  recipe('/Somewhere/FishBait', [['/R/Cell', 1]]),
], NAMED, WEAPONS);

void test('recipes: credits, time, rush price and the ingredients by name', () => {
  assert.deepEqual(built['Soma Prime'], {
    credits: 15_000, seconds: 43_200, rushPlatinum: 50, makes: 1, ingredients: [{ name: 'Soma Prime Barrel', count: 1 }, { name: 'Orokin Cell', count: 10 }],
  });
});

void test('recipes: only weapons get one, the first recipe wins, and "<ARCHWING>" is dropped from the name', () => {
  assert.deepEqual(Object.keys(built).sort((a, b) => a.localeCompare(b)), ['Soma Prime', 'Velocitus']);
});

void test('recipes: an ingredient no export file names keeps the last part of its path', () => {
  assert.deepEqual(built.Velocitus.ingredients, [{ name: 'VelocitusStock', count: 1 }]);
});

void test('recipes: a recipe without ingredients (a Lich weapon\'s claim) is no Foundry build', () => {
  assert.equal(built['Kuva Bramma'], undefined);
});

const shipped = JSON.parse(readFileSync(new URL('../data/recipes.json', import.meta.url), 'utf8')) as RecipeData;

void test('shipped recipes: Soma Prime needs its three parts and Orokin Cells; a Kuva weapon has none', () => {
  assert.deepEqual(recipeOf(shipped, 'Soma Prime')?.ingredients.map((ingredient) => ingredient.name),
    ['Soma Prime Barrel', 'Soma Prime Receiver', 'Soma Prime Stock', 'Orokin Cell']);
  assert.equal(recipeOf(shipped, 'Kuva Bramma'), null);
  assert.equal(recipeOf(shipped, 'toString'), null);
});

void test('shipped recipes: every recipe has ingredients with a name and a positive count', () => {
  for (const [weapon, entry] of Object.entries(shipped.recipes)) {
    assert.ok(entry.ingredients.length > 0, weapon);
    assert.ok(entry.ingredients.every((ingredient) => ingredient.name && ingredient.count > 0), weapon);
  }
});
