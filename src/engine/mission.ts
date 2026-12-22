/**
 * The `mission` objective's request fields and result rows (#263, part B of #261): what a search,
 * a brute force, the CLI and the API share. The room itself is room.ts; this file only reads the
 * options, applies the kills floor and shapes what a build reports.
 */
import { InputError } from '../errors.ts';
import { missionOptions, ROOM_SECONDS, ROOM_SIDE } from './room.ts';
import type { MissionMove, MissionOptions, MissionResult } from './room.ts';
import { DEFAULT_KILLS, type EnemyHit } from './damage.ts';
import { rangeOf } from './room-fight.ts';
import type { ResolvedBuild } from './build.ts';

/** What a search or brute force can rank builds by. `mission` is the 100 m room, the others the weapon alone. */
export type Objective = 'ttk' | 'dps' | 'kpm' | 'group' | 'mission';

/** The mission options a request can carry. `missionRespawn: null` is no respawns; absent is the default (3 s). */
export interface MissionFields {
  missionCount?: number;
  missionRespawn?: number | null;
  missionSeed?: number;
  /** `auto` (default): move with melee and short-reach weapons, stand with guns; `on`, `off`. */
  missionMove?: MissionMove;
  /** Enemies per pack (default 6; 1: spread evenly) and the metres they stand within (default 6), #378. */
  missionPack?: number;
  missionPackRadius?: number;
}

/**
 * Kills of the run the fights are priced over, at least this for the mission: with one kill every fight of the room
 * would start from a fresh magazine (docs/formulas.md, Room), and the room's fights are the run's.
 */
export const MISSION_MIN_KILLS = 10;

/** The kills the objective runs: the request's (default `fallback`), at least MISSION_MIN_KILLS for the mission. */
export function killsFor(objective: Objective | undefined, kills: number | undefined, fallback: number): number {
  const asked = kills ?? fallback;
  return objective === 'mission' ? Math.max(asked, MISSION_MIN_KILLS) : asked;
}

/**
 * A single hit as calc reports it: everything as asked (`kills` as given), and with a mission only the room priced at
 * least MISSION_MIN_KILLS (a second hit then, its `mission` and the warnings it adds are taken over).
 */
export function hitWithRoom(price: (options: { kills?: number; mission?: MissionOptions }) => EnemyHit, asked: number | undefined, mission: MissionOptions | undefined): EnemyHit {
  // calc's own default is DEFAULT_KILLS (hitEnemy's is 1), with or without a mission.
  const kills = asked ?? DEFAULT_KILLS;
  if (!mission) return price({ kills });
  if (kills >= MISSION_MIN_KILLS) {
    const hit = price({ kills, mission });
    return hit.mission ? { ...hit, mission: labelled(hit.mission) } : hit;
  }
  const plain = price({ kills });
  const room = price({ kills: MISSION_MIN_KILLS, mission });
  const added = room.warnings.filter((warning) => !plain.warnings.includes(warning));
  return { ...plain, ...(room.mission ? { mission: labelled(room.mission) } : {}), warnings: [...plain.warnings, ...added] };
}

const isGiven = (request: MissionFields): boolean =>
  request.missionCount !== undefined || request.missionRespawn !== undefined || request.missionSeed !== undefined || request.missionMove !== undefined
  || request.missionPack !== undefined || request.missionPackRadius !== undefined;

/** The fields of a request, to hand on to the searches it starts. */
export const missionFieldsOf = (request: MissionFields): MissionFields =>
  ({
    missionCount: request.missionCount, missionRespawn: request.missionRespawn, missionSeed: request.missionSeed, missionMove: request.missionMove,
    missionPack: request.missionPack, missionPackRadius: request.missionPackRadius,
  });

/** The room's options with their defaults; a value it cannot use is an InputError `invalid_argument`. */
function checkedOptions(request: MissionFields): MissionOptions {
  try {
    return missionOptions({
      count: request.missionCount, respawn: request.missionRespawn, seed: request.missionSeed, move: request.missionMove,
      pack: request.missionPack, packRadius: request.missionPackRadius,
    });
  } catch (error) {
    if (error instanceof InputError) throw new InputError(error.message, 'invalid_argument');
    throw error;
  }
}

/**
 * The room's options of a request: undefined unless the objective is `mission`. Any given field is checked, whatever the
 * objective, so a bad value is refused before any scoring.
 */
export function missionFrom(request: MissionFields, objective: Objective | undefined): MissionOptions | undefined {
  const given = isGiven(request);
  if (!given && objective !== 'mission') return undefined;
  const checked = checkedOptions(request);
  return objective === 'mission' ? checked : undefined;
}

/** The options of a request that asked for a room report (`calc`): any given field asks. */
export function missionAsked(request: MissionFields): MissionOptions | undefined {
  const given = isGiven(request);
  return given ? checkedOptions(request) : undefined;
}

/** What a build reports of its room (the mean over the layouts). */
export interface MissionRow {
  killsPerMinute: number;
  kills: number;
  /** Mean seconds to empty the room (no respawns, every layout cleared); null otherwise. */
  clearTime: number | null;
  cleared: boolean;
  /** Kills the spread did, not aimed ones. */
  spreadKills: number;
  /** Live enemies the weapon cannot reach at the end. */
  outOfReach: number;
  /** The player moved; the three below are 0 and empty for a standing player. */
  moving: boolean;
  /** Metres travelled and seconds spent travelling (mean over the layouts). */
  moved: number;
  travelSeconds: number;
  /** Casts per movement ability (mean over the layouts). */
  casts: Record<string, number>;
  /** Only for a room without a kill in any layout: noKillLabel. */
  noKill?: string;
  /** With `noKill`: the share of the first kill dealt, 0 to under 1 (mean over the layouts). */
  progress?: number;
}

const percent = (share: number): string => (share < 0.001 ? 'under 0.1' : String(Math.floor(share * 1000 + 1e-6) / 10));

/** What to say of a room without a kill in any layout: how far it got, or why it got nowhere; undefined when there was a kill. */
export function noKillLabel(room: MissionResult): string | undefined {
  if (room.kills > 0) return undefined;
  const none = `doesn't finish a kill in ${String(ROOM_SECONDS)} s`;
  if (room.progress > 0) return `${none}: ${percent(room.progress)}% of the first kill done`;
  // The mean over the layouts, so rounded: everybody out of reach in every layout.
  if (room.outOfReach < room.count - 1e-6) return `${none}: the weapon does no damage to this enemy`;
  return `${none}: no enemy comes within reach${room.moving ? '' : ' while the player stands still'}`;
}

/** The room with its noKillLabel, when it has one. */
function labelled(room: MissionResult): MissionResult {
  const noKill = noKillLabel(room);
  return noKill === undefined ? room : { ...room, noKill };
}

export function missionRow(result: MissionResult | undefined): MissionRow | null {
  if (!result) return null;
  const { killsPerMinute, kills, clearTime, cleared, spreadKills, outOfReach, moving, moved, travelSeconds, casts } = result;
  const noKill = noKillLabel(result);
  return { killsPerMinute, kills, clearTime, cleared, spreadKills, outOfReach, moving, moved, travelSeconds, casts, ...(noKill === undefined ? {} : { noKill, progress: result.progress }) };
}

/** The score a row ranks by; null when the build damages nobody in the room (-Infinity, which JSON cannot carry). */
export function missionScoreOf(result: MissionResult | undefined): number | null {
  return result && Number.isFinite(result.score) ? result.score : null;
}

/** Why no build of a mission search has a score, from the room of one of its builds without one. */
export function noScoreReason(room: MissionRow): string {
  const hint = !room.moving && room.outOfReach > 0 ? ' Let the player move (movement "on"), or put more enemies in the room.' : '';
  return `The mods fit, but no build has a score in the mission room: it ${room.noKill ?? 'kills nobody'}.${hint}`;
}

/** What the movement setting adds to the objective's text; nothing for `off`, which is the standing room of before. */
const moveNote = (options: MissionOptions): string => (options.move === 'off' ? '' : `, movement ${options.move}`);

/** The room's settings, as the objective lines name them. */
export function missionSettings(options: MissionOptions): string {
  const respawn = options.respawn === null ? 'no respawns: scored by the clear rate' : `respawn ${String(options.respawn)} s`;
  return `${String(ROOM_SIDE)} m x ${String(ROOM_SIDE)} m room of ${String(options.count)}, ${respawn}, seed ${String(options.seed)}, mean of ${String(options.layouts)} layouts${moveNote(options)}`;
}

/** What the room assumes of a melee swing (#396; docs/formulas.md, Room swing); null when the attack fired is none. */
export function swingAssumption(build: ResolvedBuild): string | null {
  const { followThrough } = build;
  const { reach } = rangeOf(build);
  if (followThrough === null || !Number.isFinite(reach)) return null;
  return `Melee swings hit every enemy within reach (${String(reach)} m) in the half circle in front of the player, each further one for x${String(followThrough)} of the damage of the one before (follow-through); the player steps in when that takes more health per second. The half circle is an assumption: no source gives a swing's arc`;
}

/** The objective as a sentence. */
export function missionAssumption(enemy: string, level: number, options: MissionOptions): string {
  const respawn = options.respawn === null ? 'no respawns: scored by the clear rate' : `respawn ${String(options.respawn)} s`;
  return `Objective: most kills in a ${String(ROOM_SIDE)} m x ${String(ROOM_SIDE)} m room of ${String(options.count)} ${enemy} at level ${String(level)} over ${String(ROOM_SECONDS)} s `
    + `(${options.move === 'off' ? 'player in the centre' : `player starts in the centre and moves to the targets (movement ${options.move})`}, nearest first, ${respawn}; seed ${String(options.seed)}, mean of ${String(options.layouts)} layouts; fights priced over at least ${String(MISSION_MIN_KILLS)} kills in a row)`;
}
