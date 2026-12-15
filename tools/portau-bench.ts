#!/usr/bin/env node
/**
 * Portau solver benchmark (issue #309): the solver against the greedy player and the warframe.com
 * House bot, over seeded matches with the first move alternating.
 *
 *   node tools/portau-bench.ts [--games 40] [--ms 200] [--opponent greedy|web]
 */
import { applyAction, isOver, leader, newGame, rng, toPosition, type Action, type Position } from '../src/web/portau-game.js';
import { analyse, greedyAction, webBotAction } from '../src/web/portau-solver.js';

const arg = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
const games = Number(arg('games', '40'));
const timeMs = Number(arg('ms', '200'));
const opponentName = arg('opponent', 'web');
const random = rng(7);
const opponent = opponentName === 'greedy' ? greedyAction : (position: Position): Action => webBotAction(position, random);

let wins = 0;
let ties = 0;
let lead = 0;
for (let seed = 1; seed <= games; seed++) {
  const solverSide = seed % 2;
  const game = newGame({ seed, first: 0 });
  const solverPlays = (turn: number): boolean => turn === solverSide;
  while (!isOver(game)) {
    const position = toPosition(game);
    const action = solverPlays(game.turn) ? analyse(position, { timeMs }).actions[0] : opponent(position);
    applyAction(game, action);
  }
  const top = leader(game.scores);
  if (top === solverSide) wins++;
  if (top === null) ties++;
  lead += game.scores[solverSide] - game.scores[1 - solverSide];
}
console.log(`solver vs ${opponentName}, ${String(games)} matches at ${String(timeMs)} ms a move: ${String(wins)} won, ${String(ties)} tied, ${String(games - wins - ties)} lost; mean lead ${(lead / games).toFixed(1)} points`);
