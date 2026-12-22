// Types for what TypeScript imports from mission.js (plain JS: the browser loads it as is).
import type { MissionRow } from '../engine/mission.ts';

export function missionRequestFields(input: { objective: string; count?: string | number; respawn?: string | number; noRespawn?: boolean; seed?: string | number; move?: string; pack?: string | number; packRadius?: string | number }): { missionCount?: number; missionRespawn?: number | null; missionSeed?: number; missionMove?: 'on' | 'off'; missionPack?: number; missionPackRadius?: number };
export function withMissionAsked<T extends object>(result: T, fields: { missionRespawn?: number | null }): T & { missionNoRespawn?: true };
export function missionChips(row: MissionRow | null | undefined, noRespawn?: boolean, timeToKill?: number | null): { text: string; title: string; warn?: true }[];
export function bruteRoute(objective: string, gpuWanted: boolean): { gpu: boolean; note: string | null };
export function resultScore(result: { objective?: string; builds?: { killsPerMinute?: number; missionScore?: number | null; groupTimeToKill?: number | null; totalDps: number; timeToKill: number | null }[] }): number;
export function enemyRoomText(entry: { mission?: MissionRow | null }): string | null;
export function noKillLines(build: { mission?: MissionRow | null; enemies?: { enemy: string; mission?: MissionRow | null }[] }): string[];
