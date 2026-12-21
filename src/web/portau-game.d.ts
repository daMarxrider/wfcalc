/** Types for portau-game.js (Portau rules and matches, issue #309). */
export declare const SUITS: readonly string[];
export declare const RANKS: readonly string[];
export declare const SLOTS: 13;
export declare const JOKER: 13;
export declare const DEAD: 14;
export declare const FULL: number;

export interface Rules { tradesPerMatch: number; tradesPerTurn: number; stealPoints: number }
export declare const RULES: Readonly<Rules>;

export interface Card { suit: string; kind: number }
export type Action =
  | { type: 'place'; kind: number; slot: number }
  | { type: 'steal'; slot: number }
  | { type: 'trade'; kind: number }
  | { type: 'tradeAll' }
  | { type: 'pass' };

export interface Game {
  rules: Rules; deck: Card[]; board: (Card | null)[]; hands: [Card[], Card[]]; scores: [number, number];
  trades: [number, number]; out: Card[]; bottomJokers: number; turn: 0 | 1; traded: number; fresh: Card[];
  passes: number; log: LogLine[];
}
export interface LogLine { player: 0 | 1; type: Action['type']; card?: Card; drawn?: Card | null; slot?: number; points: number }

export interface Position {
  board: (number | null)[]; hands: [number[], number[]]; scores: [number, number]; trades: [number, number];
  turn: 0 | 1; out?: number[]; bottomJokers?: number; traded?: number; fresh?: number[]; passes?: number; rules?: Rules; unknownOut?: number;
}

export declare function kindName(kind: number): string;
export declare function slotPoints(filled: number, slot: number): number;
export declare function rng(seed: number): () => number;
export declare function fullDeck(): Card[];
export declare function newGame(options?: { seed?: number; first?: 0 | 1; rules?: Rules }): Game;
export declare function filledMask(board: (Card | null)[]): number;
export declare function isOver(game: Game): boolean;
export declare function leader(scores: [number, number]): 0 | 1 | null;
export declare function legalActions(game: Game): Action[];
export declare function applyAction(game: Game, action: Action): LogLine;
export declare function toPosition(game: Game): Position;
export declare function deckCounts(position: Position): number[];
/** The search state of a position (bitmasks, dead ranks merged); opaque outside the solver. */
export declare function internal(position: Position): unknown;
export declare function describe(action: Action): string;
