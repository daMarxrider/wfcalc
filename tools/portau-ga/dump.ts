#!/usr/bin/env node
/**
 * Fidelity check for the C port in portau-ga.c (issue #315): plays seeded matches (solver against the
 * House bot), and at every decision writes the position and the JS solver's value of each action at
 * a fixed depth, for `portau-ga verify` to recompute and compare. Positions the JS search cannot
 * finish to that depth in 3 s are left out.
 *
 *   node tools/portau-ga/dump.ts [--games 6] [--depth 2] | tools/portau-ga/portau-ga verify
 */
import { applyAction, isOver, newGame, rng, toPosition, type Action } from '../../src/web/portau-game.js';
import { analyse, HEURISTIC, webBotAction } from '../../src/web/portau-solver.js';

const arg = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
const games = Number(arg('games', '6'));
const maxDepth = Number(arg('depth', '2'));
const TYPES: Record<Action['type'], number> = { place: 0, steal: 1, trade: 2, tradeAll: 3, pass: 4 };
const random = rng(11);
// First line: the leaf weights the JS solver used, so the C side searches with the same ones.
console.log(['weights', ...Object.values(HEURISTIC)].join(' '));

for (let seed = 1; seed <= games; seed++) {
  const game = newGame({ seed, first: 0 });
  while (!isOver(game)) {
    const position = toPosition(game);
    // Depth 1 and 2 by turns: depth 2 covers the opponent's reply and the draws in between.
    const depth = 1 + (game.log.length % maxDepth);
    // A depth-2 search with trades can take minutes; positions it cannot finish in 3 s are skipped.
    const analysis = analyse(position, { timeMs: 3000, maxDepth: depth });
    const finished = analysis.depth === depth || analysis.exact;
    const list = (kinds: number[]): string => [kinds.length, ...kinds].join(' ');
    const fields = [
      position.board.map((kind) => kind ?? -1).join(' '),
      list(position.hands[0]), list(position.hands[1]),
      position.scores.join(' '), position.trades.join(' '), position.turn,
      list(position.out ?? []), position.bottomJokers ?? 0, position.traded ?? 0, list(position.fresh ?? []),
      position.passes ?? 0, depth, analysis.actions.length,
      ...analysis.actions.map((a) => `${String(TYPES[a.type])} ${String('kind' in a ? a.kind : 0)} ${String('slot' in a ? a.slot : 0)} ${a.win.toPrecision(17)}`),
    ];
    if (finished) console.log(fields.join(' '));
    const action = game.turn === 0 ? analysis.actions[0] : webBotAction(position, random);
    applyAction(game, action);
  }
}
