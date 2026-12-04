/**
 * What it costs to build a weapon in the Foundry, from DE's Public Export (tools/fetch-recipes.ts).
 */

export interface Recipe {
  credits: number;
  /** Build time in seconds. */
  seconds: number;
  /** Platinum to finish the build at once. */
  rushPlatinum: number;
  /** Items one build makes. */
  makes: number;
  ingredients: { name: string; count: number }[];
}

export interface RecipeData {
  source: string;
  fetchedAt: string;
  /** By weapon name. */
  recipes: Record<string, Recipe>;
}

/** The weapon's recipe; null if it is not built in the Foundry (bought, awarded, a Kuva or Tenet weapon...). */
export function recipeOf(data: RecipeData, weapon: string): Recipe | null {
  return Object.hasOwn(data.recipes, weapon) ? data.recipes[weapon] : null;
}
