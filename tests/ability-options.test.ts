/** The options of an ability cast through the CLI, `batch` and the HTTP API (#484). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../src/api.ts';
import { shardsFromText } from '../src/engine/shards.ts';

const BIN = fileURLToPath(new URL('../bin/wfcalc', import.meta.url));
const cli = (args: string[], input?: string) => spawnSync(BIN, args, { encoding: 'utf8', input });
const api = async (query: string) => (await handleApi('GET', new URL(`https://x/api/ability?${query}`), null))?.body as { totalDamage?: number; error?: string };

void test('Mutation stacks and Ability Damage shards reach a cast from every interface', async () => {
  const shards = 'emerald:abilityDamage:tau,violet:abilityDamage';
  // Virulence: 700 x (1 + 9) x (1 + 15% + 10%).
  const expected = 700 * 10 * 1.25;
  const line = cli(['ability', 'Virulence', '--mutation', '9', '--shards', shards, '--target-status', 'corrosive,electricity', '--json']);
  assert.equal((JSON.parse(line.stdout) as { totalDamage: number }).totalDamage, expected);
  assert.equal((await api(`name=Virulence&mutation=9&shards=${shards}&targetStatus=corrosive,electricity`)).totalDamage, expected);
  const record = { label: 'v', ability: 'Virulence', mutation: 9, shards: [{ color: 'emerald', bonus: 'abilityDamage', tauforged: true }, { color: 'violet', bonus: 'abilityDamage' }], targetStatus: ['corrosive', 'electricity'] };
  assert.equal((JSON.parse(cli(['batch', '--json'], JSON.stringify(record)).stdout) as { totalDamage: number }).totalDamage, expected);
});

void test('a wrong shard or status is refused by name', async () => {
  assert.match((await api('name=Crush&shards=emerald:nope')).error ?? '', /unknown emerald shard bonus: nope/);
  assert.match((await api('name=Crush&targetStatus=heat')).error ?? '', /unknown target status: heat/);
  assert.match(cli(['ability', 'Crush', '--shards', 'pink:other']).stderr, /unknown shard colour: pink/);
  assert.deepEqual(shardsFromText(' Violet , topaz:abilityDamage:Tau,'), [
    { color: 'violet', bonus: 'other', tauforged: false }, { color: 'topaz', bonus: 'abilityDamage', tauforged: true },
  ]);
});

void test('the text report shows the whole cast', () => {
  assert.match(cli(['ability', 'Blaze Artillery']).stdout, /full cast: 22,500/);
  assert.match(cli(['ability', 'Discharge']).stdout, /full cast: 1,800/);
});
