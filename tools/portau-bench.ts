#!/usr/bin/env node
/**
 * Portau solver benchmark (issue #309): the solver against the greedy player, the warframe.com
 * House bot or another solver, over seeded matches with the first move alternating.
 *
 *   node tools/portau-bench.ts [--games 40] [--ms 200] [--opponent greedy|web|solver[:weights]] [--weights w]
 *
 * Weights: now,threat,joker,trade,base,spread (see HEURISTIC); --weights sets the solver's, and
 * solver:<weights> the opponent's (default: HEURISTIC), to compare weight sets (issue #315).
 */
import { applyAction, isOver, leader, newGame, rng, toPosition, type Action, type Position } from '../src/web/portau-game.js';
import { analyse, greedyAction, HEURISTIC, webBotAction, type Weights } from '../src/web/portau-solver.js';

const arg = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
const games = Number(arg('games', '40'));
const timeMs = Number(arg('ms', '200'));
const opponentName = arg('opponent', 'web');
const random = rng(7);
const weightsOf = (text: string | undefined): Weights => {
  if (!text) return HEURISTIC;
  const [now, threat, joker, trade, base, spread] = text.split(',').map(Number);
  return { now, threat, joker, trade, base, spread };
};
const weights = weightsOf(process.argv.includes('--weights') ? arg('weights', '') : undefined);
const opponentWeights = weightsOf(opponentName.split(':')[1]);
const opponent = (position: Position): Action => {
  if (opponentName === 'greedy') return greedyAction(position);
  if (opponentName.startsWith('solver')) return analyse(position, { timeMs, weights: opponentWeights }).actions[0];
  return webBotAction(position, random);
};

let wins = 0;
let ties = 0;
let lead = 0;
for (let seed = 1; seed <= games; seed++) {
  const solverSide = seed % 2;
  const game = newGame({ seed, first: 0 });
  const solverPlays = (turn: number): boolean => turn === solverSide;
  while (!isOver(game)) {
    const position = toPosition(game);
    const action = solverPlays(game.turn) ? analyse(position, { timeMs, weights }).actions[0] : opponent(position);
    applyAction(game, action);
  }
  const top = leader(game.scores);
  if (top === solverSide) wins++;
  if (top === null) ties++;
  lead += game.scores[solverSide] - game.scores[1 - solverSide];
}
console.log(`solver vs ${opponentName}, ${String(games)} matches at ${String(timeMs)} ms a move: ${String(wins)} won, ${String(ties)} tied, ${String(games - wins - ties)} lost; mean lead ${(lead / games).toFixed(1)} points`);
