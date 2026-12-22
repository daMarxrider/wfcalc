/**
 * The Find tab's `mission` objective (#266, part E of #261): what its fields put into a request,
 * the chips of a result row, and when brute force may use the GPU. Plain JS, so the browser loads
 * it as is; types in mission.d.ts.
 */

/** Mission fields of a request: only for the `mission` objective; an empty field is left out (the server's default). */
export function missionRequestFields({ objective, count, respawn, noRespawn, seed, move, pack, packRadius }) {
  if (objective !== 'mission') return {};
  const given = (value) => (String(value ?? '').trim() === '' ? undefined : Number(value));
  const fields = {};
  const enemies = given(count);
  if (enemies !== undefined) fields.missionCount = enemies;
  if (noRespawn) fields.missionRespawn = null;
  else if (given(respawn) !== undefined) fields.missionRespawn = given(respawn);
  if (given(seed) !== undefined) fields.missionSeed = given(seed);
  if (given(pack) !== undefined) fields.missionPack = given(pack);
  if (given(packRadius) !== undefined) fields.missionPackRadius = given(packRadius);
  // 'auto' is the server's default: left out like an empty field.
  if (move === 'on' || move === 'off') fields.missionMove = move;
  return fields;
}

/** Marks a result with whether its room had no respawns, which decides "not cleared" (a room with respawns is never emptied). */
export function withMissionAsked(result, fields) {
  return fields.missionRespawn === null ? { ...result, missionNoRespawn: true } : result;
}

const number = (value, digits) => value.toFixed(digits).replace(/\.0+$/, '');

/**
 * The chips of a build's room result, as [{ text, title, warn? }]; none for a row without one. The card's headline is the
 * room's kills per minute, so there is no chip for it; `timeToKill` (the weapon alone on one enemy, null = never) gets a
 * labelled chip, since the headline no longer shows it.
 */
export function missionChips(row, noRespawn, timeToKill) {
  if (!row) return [];
  const chips = [];
  if (timeToKill !== undefined) chips.push({ text: timeToKill === null ? 'ttk: no kill' : `ttk ${number(timeToKill, 2)}s`, title: 'Time to kill one enemy with this weapon alone, outside the room' });
  // Whole kills: the engine's count includes the progress on the enemy being killed; the rate has the exact value.
  chips.push({ text: `${String(Math.floor(row.kills))} room kills`, title: 'Enemies killed in the 60 s of the room' });
  if (row.clearTime !== null) chips.push({ text: `cleared in ${number(row.clearTime, 1)} s`, title: 'Mean time to empty the room (no respawns)' });
  else if (noRespawn) chips.push({ text: 'not cleared', warn: true, title: 'Some layouts were not emptied within the room time' });
  if (row.spreadKills > 0) chips.push({ text: `${number(row.spreadKills, 1)} by spread`, title: 'Kills made by pellets and splash, not by the aimed shot' });
  if (row.outOfReach > 0) chips.push({ text: `${number(row.outOfReach, 1)} out of reach`, warn: true, title: 'Live enemies the weapon cannot reach at the end' });
  if (row.moving) {
    chips.push({ text: `moved ${number(row.moved, 0)} m`, title: 'Distance the player walked in the room' });
    chips.push({ text: `travel ${number(row.travelSeconds, 1)} s`, title: 'Seconds of the room spent walking between enemies' });
    for (const [name, count] of Object.entries(row.casts ?? {})) if (Math.round(count) > 0) chips.push({ text: `${name} ×${String(Math.round(count))}`, title: `Casts of ${name} in the room` });
  }
  return chips;
}

/** Where a brute force runs. The GPU path refuses `mission` (until #267), so it goes to the CPU, with a note when the GPU was wanted. */
export function bruteRoute(objective, gpuWanted) {
  if (objective !== 'mission') return { gpu: gpuWanted, note: null };
  return { gpu: false, note: gpuWanted ? 'The mission sim runs on the CPU: the GPU brute force does not support it yet.' : null };
}

/** A search result's best build on its objective, higher is better (search.ts objectiveScore); -Infinity when there is none. */
export function resultScore(result) {
  const build = result.builds?.[0];
  if (!build) return -Infinity;
  if (result.objective === 'kpm') return build.killsPerMinute || -Infinity;
  if (result.objective === 'mission') return build.missionScore ?? -Infinity;
  if (result.objective === 'group') return build.groupTimeToKill ? -build.groupTimeToKill : -Infinity;
  if (result.objective === 'dps') return build.totalDps;
  return build.timeToKill === null ? -Infinity : -build.timeToKill;
}

/** An all-rounder build's result on one enemy when it was priced in the room: its room kills/min; null without one (the card then shows the time to kill). */
export function enemyRoomText(entry) {
  if (entry.mission?.noKill) return 'no room kill';
  return entry.mission ? `${number(entry.mission.killsPerMinute, 1)} room kills/min` : null;
}

/** The lines under a build that finishes no kill in a room: how far it got, per enemy for an all-rounder (whose own room is its first enemy's). */
export function noKillLines(build) {
  if (build.enemies) return build.enemies.filter((entry) => entry.mission?.noKill).map((entry) => `${entry.enemy}: ${entry.mission.noKill}`);
  return build.mission?.noKill ? [build.mission.noKill] : [];
}
