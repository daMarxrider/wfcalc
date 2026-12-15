/**
 * Runs one part of a slow test file, so CI spreads it over several runners (#312).
 *
 *   node tools/test-shard.ts <test file> <part>      parts count from 1
 *
 * Parts 1 to n-1 run the tests whose names match their patterns; the last part runs every other
 * test of the file (skip patterns), so a new or renamed test is never left out: at worst it lands in
 * the last part and that part gets slower. The brute force already uses every core, so the parts
 * only help on separate runners, not as processes side by side.
 *
 * The patterns are balanced on CI times (runs 49200483131, 49198939096); see .github/workflows/test.yml.
 */
import { spawnSync } from 'node:child_process';

export const SHARDS: Partial<Record<string, string[][]>> = {
  // 626 s in one job: about 190, 180 and 245 s.
  'tests/bruteforce.test.ts': [
    ['^real weapon: arcanes brute forced', '^a riven with its card values'],
    ['^the simulated re-rank reports the fight', '^real weapon: the brute force is never worse'],
  ],
  // 575 s in one job: about 195, 160 and 220 s.
  'tests/gpu.test.ts': [
    ['^GPU pre-filter \\+ exact pass finds the exhaustive winner: Soma Prime vs Bombard, simulated', '^GPU pre-filter orders builds by the run of kills'],
    ['^GPU pre-filter scores like the exact ranking: [A-Ia-g]'],
  ],
  // 370 to 650 s in one job. Locally (software WebGPU): cases 1-5 about 110 s, cases 6-14 about
  // 120 s, and the last part, the riven picker (120 s alone) with the tie order, about 135 s.
  'tests/gpu-browser.test.ts': [
    ['^GPU mode, case 0[1-5]:'],
    ['^GPU mode, case (0[6-9]|1\\d):'],
  ],
};

/** The `node` arguments for one part of a sharded test file. */
export function shardArgs(file: string, part: number): string[] {
  const groups = SHARDS[file];
  if (!groups) throw new Error(`${file} is not split into parts (see SHARDS)`);
  if (!Number.isInteger(part) || part < 1 || part > groups.length + 1) throw new Error(`${file} has parts 1 to ${String(groups.length + 1)}, not ${String(part)}`);
  const patterns = part <= groups.length
    ? groups[part - 1].map((pattern) => `--test-name-pattern=${pattern}`)
    : groups.flat().map((pattern) => `--test-skip-pattern=${pattern}`);
  return ['--test', ...patterns, file];
}

if (import.meta.main) {
  const [file, part] = process.argv.slice(2);
  const { status } = spawnSync(process.execPath, shardArgs(file, Number(part)), { stdio: 'inherit' });
  process.exit(status ?? 1);
}
