/**
 * The world state: DE's file and WFCD's API read into the same shape, item names, where Baro and
 * Varzia stand at a given moment, and /api/worldstate with a live read that works and one that fails.
 *
 * Fixtures are trimmed real replies: tests/fixtures/worldstate-de.json is DE's file during Baro's
 * visit of 2026-11-27 (Strata Relay), worldstate-warframestat.json WFCD's /pc/voidTrader and
 * /pc/vaultTrader of 2026-12-09, before his next visit. No network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BARO_PERIOD, checked, fromDeWorldState, fromWarframestat, spelledOut, traderView,
  type DeWorldState, type Trader, type TraderView, type WfsTrader, type WorldState,
} from '../src/drops/worldstate.ts';
import { handleDropsApi, setLiveWorldState } from '../src/drops/api.ts';
import { namesFor } from '../tools/fetch-worldstate.ts';
import { needsReload, stateText } from '../src/web/live.js';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'));
const de = fixture('worldstate-de.json') as DeWorldState;
const wfs = fixture('worldstate-warframestat.json') as { voidTrader: WfsTrader; vaultTrader: WfsTrader };

/** As tools/fetch-worldstate.ts writes them: Public Export paths, without "/StoreItems". */
const NAMES = {
  '/Lotus/Upgrades/Mods/Melee/Expert/WeaponMeleeDamageModExpert': 'Primed Pressure Point',
  '/Lotus/Weapons/Grineer/LongGuns/VoidTraderGorgon/VTGorgon': 'Prisma Gorgon',
  '/Lotus/Types/Recipes/Components/CorruptedBombardBallBlueprint': 'Corrupted Bombard Specter Blueprint',
  '/Lotus/Types/StoreItems/AvatarImages/Seasonal/AvatarImageCNY2025SnakeGlyphA': 'Giving Snake Glyph',
  '/Lotus/Powersuits/Wraith/SevagothPrime': 'Sevagoth Prime',
};
const HOUR = 3_600_000;

// ------------------------------------------------------------------ reading

void test("DE's file: Baro's visit with his stock, named from the dictionary or spelled out from the path", () => {
  const { baro } = fromDeWorldState(de, NAMES, 'test', '2026-11-28T05:23:37Z');
  assert.ok(baro);
  assert.equal(baro.activation, Date.parse('2026-11-27T14:00:00Z'));
  assert.equal(baro.expiry, Date.parse('2026-11-29T14:00:00Z'));
  assert.equal(baro.location, 'Strata Relay (Earth)');
  assert.deepEqual(baro.items, [
    { name: 'Primed Pressure Point', primePrice: 385, regularPrice: 300_000 },
    { name: 'Prisma Gorgon', primePrice: 600, regularPrice: 50_000 },
    { name: 'Corrupted Bombard Specter Blueprint', primePrice: 100, regularPrice: 50_000 },
    { name: 'Giving Snake Glyph', primePrice: 55, regularPrice: 45_000 },
    { name: 'Baro Treasure Box', primePrice: 0, regularPrice: 50_000 },
  ]);
});

void test("DE's file: Varzia's rotation, without her permanent stock", () => {
  const { resurgence } = fromDeWorldState(de, NAMES, 'test', '2026-11-28T05:23:37Z');
  assert.ok(resurgence);
  assert.equal(resurgence.location, "Maroo's Bazaar (Mars)");
  assert.equal(resurgence.expiry, Date.parse('2027-01-07T19:20:00Z'));
  const items = resurgence.items ?? [];
  assert.deepEqual(items.map((item) => item.name), ['Sevagoth Prime Single Pack', 'Sevagoth Hydroid Prime Dual Pack', 'Hydroid Prime Single Pack']);
  assert.equal(items[1].primePrice, 10);
});

void test('a world state without traders reads as none, and Baro before his arrival has no stock', () => {
  assert.deepEqual(fromDeWorldState({}, NAMES, 'test', 'now'), { source: 'test', fetchedAt: 'now', baro: null, resurgence: null });
  const [first] = de.VoidTraders ?? [];
  const { baro } = fromDeWorldState({ VoidTraders: [{ ...first, Manifest: undefined }] }, NAMES, 'test', 'now');
  assert.equal(baro?.items, null);
});

void test("WFCD's API: the same shape; an empty inventory is Baro not here yet", () => {
  const { baro: here, resurgence } = fromWarframestat({ baro: wfs.voidTrader, vault: wfs.vaultTrader }, NAMES, 'test', 'now');
  assert.ok(here && resurgence);
  assert.equal(here.location, 'Larunda Relay (Mercury)');
  assert.equal(here.activation, Date.parse('2026-12-11T14:00:00Z'));
  assert.equal(here.items, null);
  assert.deepEqual(resurgence.items, [
    { name: 'Sevagoth Hydroid Prime Dual Pack', primePrice: 10, regularPrice: 0 },
    { name: 'Sevagoth Prime', primePrice: 3, regularPrice: 0 },
    { name: 'T1 Void Projection Sevagoth Hydroid Vault A Bronze', primePrice: 0, regularPrice: 1 },
  ]);
});

void test('a path the dictionary lacks is spelled out word by word', () => {
  assert.equal(spelledOut('/Lotus/Types/StoreItems/Packages/MegaPrimeVault/MPVSevagothHydroidPrimeDualPack'), 'Sevagoth Hydroid Prime Dual Pack');
  assert.equal(spelledOut('/Lotus/StoreItems/Types/Game/Projections/T4VoidProjectionBaroAkmagnusPrimeBronze'), 'T4 Void Projection Baro Akmagnus Prime Bronze');
  assert.equal(spelledOut('/Lotus/StoreItems/Types/Game/ShipScenes/CorpusShipScene'), 'Corpus Ship Scene');
});

void test("the name dictionary keeps what Baro has sold and what the world state lists, blueprints after what they build", () => {
  const entries = [
    { uniqueName: '/a/Shred', name: 'Primed Shred' },
    { uniqueName: '/a/Other', name: 'Serration' },
    { uniqueName: '/a/Now', name: 'Sevagoth Prime' },
    { uniqueName: '/a/Bombard', name: 'Corrupted Bombard Specter' },
    { uniqueName: '/a/BombardBlueprint', resultType: '/a/Bombard' },
    { uniqueName: '/a/Arch', name: '<ARCHWING> Kaszas' },
  ];
  assert.deepEqual(namesFor(entries, new Set(['primed shred', 'corrupted bombard specter blueprint', 'kaszas']), ['/a/Now']), {
    '/a/Arch': 'Kaszas', '/a/BombardBlueprint': 'Corrupted Bombard Specter Blueprint', '/a/Now': 'Sevagoth Prime', '/a/Shred': 'Primed Shred',
  });
});

// ------------------------------------------------------------------ now

const baro: Trader = { activation: Date.parse('2026-11-27T14:00:00Z'), expiry: Date.parse('2026-11-29T14:00:00Z'), location: 'Strata Relay (Earth)', items: [{ name: 'Primed Pressure Point', primePrice: 385, regularPrice: 300_000 }] };

void test('before his arrival Baro is coming, counting down to it', () => {
  const view = traderView(baro, baro.activation - HOUR, BARO_PERIOD);
  assert.equal(view.state, 'coming');
  assert.equal(view.until, baro.activation);
  assert.equal(view.projected, false);
});

void test('during the visit he is here until he leaves, with his stock', () => {
  const view = traderView(baro, baro.activation + HOUR, BARO_PERIOD);
  assert.equal(view.state, 'here');
  assert.equal(view.until, baro.expiry);
  assert.deepEqual(view.items, baro.items);
});

void test('after the visit an old copy steps on two weeks at a time, and cannot know the stock', () => {
  const next = traderView(baro, baro.expiry + HOUR, BARO_PERIOD);
  assert.deepEqual([next.state, next.until, next.projected, next.items], ['coming', baro.activation + BARO_PERIOD, true, null]);
  const third = traderView(baro, baro.activation + 2 * BARO_PERIOD + HOUR, BARO_PERIOD);
  assert.deepEqual([third.state, third.until, third.items], ['here', baro.expiry + 2 * BARO_PERIOD, null]);
  assert.equal(traderView(baro, baro.expiry, BARO_PERIOD).activation, baro.activation + BARO_PERIOD);
});

void test('an ended Prime Resurgence rotation is gone: the next one cannot be worked out', () => {
  const view = traderView({ ...baro, location: "Maroo's Bazaar (Mars)" }, baro.expiry + HOUR);
  assert.deepEqual([view.state, view.until, view.items], ['gone', null, baro.items]);
});

void test('a projected visit has no relay: a copy from his Strata visit does not send you to Strata on 10 Dec', () => {
  const view = traderView(baro, Date.parse('2026-12-10T12:00:00Z'), BARO_PERIOD);
  assert.deepEqual([view.state, view.projected, view.location], ['coming', true, null]);
  assert.equal(view.activation, Date.parse('2026-12-11T14:00:00Z'));
});

void test('a projected visit is worded as an estimate, with a date and no countdown', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const coming = stateText(traderView(baro, now, BARO_PERIOD), now);
  assert.match(coming, /^expected .*11 Dec.*usually every two weeks.*estimate/);
  assert.doesNotMatch(coming, / in \d/);
  const here = stateText(traderView(baro, baro.activation + BARO_PERIOD + HOUR, BARO_PERIOD), now);
  assert.match(here, /^probably here until .*usually every two weeks/);
  assert.match(stateText(traderView(baro, baro.activation - HOUR, BARO_PERIOD), baro.activation - HOUR), /^arrives .*, in 1 h 0 min$/);
});

void test('the card asks again while Baro is here without a listed stock, or once a countdown runs out', () => {
  const now = baro.activation + HOUR;
  const here = traderView({ ...baro, items: null }, now, BARO_PERIOD);
  assert.equal(needsReload({ baro: here, resurgence: null }, now), true, 'here, stock not published yet');
  assert.equal(needsReload({ baro: traderView(baro, now, BARO_PERIOD), resurgence: null }, now), false, 'here with his stock');
  const projected = traderView(baro, baro.activation + BARO_PERIOD + HOUR, BARO_PERIOD);
  assert.equal(needsReload({ baro: projected, resurgence: null }, now), false, 'an estimate from an old copy cannot get a stock by asking');
  const coming = traderView(baro, baro.activation - HOUR, BARO_PERIOD);
  assert.equal(needsReload({ baro: coming, resurgence: null }, baro.activation - HOUR), false);
  assert.equal(needsReload({ baro: coming, resurgence: null }, baro.activation), true, 'the countdown ran out');
});

void test('a reply with a date that is no date is refused, so the copy is shown instead of "Invalid Date"', () => {
  const vault = { ...wfs.vaultTrader, expiry: 'next Thursday' };
  assert.throws(() => checked(fromWarframestat({ baro: wfs.voidTrader, vault }, NAMES, 'test', 'now')), /dates could not be read/);
  assert.doesNotThrow(() => checked(fromWarframestat({ baro: wfs.voidTrader, vault: wfs.vaultTrader }, NAMES, 'test', 'now')));
});

void test("Baro is picked by name: another trader or a second visit listed first does not replace him", () => {
  const [regular] = de.VoidTraders ?? [];
  const tennoCon = { ...regular, Node: 'TennoConHUB2', Manifest: undefined };
  const other = { ...regular, Character: 'Someone Else', Node: 'MercuryHUB' };
  assert.equal(fromDeWorldState({ VoidTraders: [tennoCon, regular] }, NAMES, 'test', 'now').baro?.location, 'Strata Relay (Earth)');
  assert.equal(fromDeWorldState({ VoidTraders: [other, regular] }, NAMES, 'test', 'now').baro?.location, 'Strata Relay (Earth)');
  assert.equal(fromDeWorldState({ VoidTraders: [other] }, NAMES, 'test', 'now').baro, null);
});

// ------------------------------------------------------------------ /api/worldstate

interface WorldStateReply { source: string; live: boolean; error: string | null; baro: TraderView | null; resurgence: TraderView | null }

const call = async (): Promise<WorldStateReply> => {
  const reply = await handleDropsApi(new URL('https://wfcalc/api/worldstate'));
  assert.ok(reply);
  assert.equal(reply.status, 200);
  return reply.body as WorldStateReply;
};

void test('GET /api/worldstate: the live read, placed in time', async () => {
  const state: WorldState = { source: 'https://example.test/ws', fetchedAt: new Date().toISOString(), baro: { ...baro, activation: Date.now() - HOUR, expiry: Date.now() + HOUR }, resurgence: null };
  setLiveWorldState(() => Promise.resolve(state));
  const body = await call();
  assert.equal(body.live, true);
  assert.equal(body.error, null);
  assert.equal(body.source, 'https://example.test/ws');
  assert.equal(body.baro?.state, 'here');
  assert.deepEqual(body.baro.items, baro.items);
  assert.equal(body.resurgence, null);
});

void test('GET /api/worldstate: a failed live read falls back to the shipped copy and says why', async () => {
  setLiveWorldState(() => Promise.reject(new Error('network down')));
  const body = await call();
  assert.equal(body.live, false);
  assert.equal(body.error, 'network down');
  assert.equal(body.source, 'https://api.warframe.com/cdn/worldState.php');
  assert.ok(body.baro, 'the shipped copy has Baro');
  assert.ok(['coming', 'here'].includes(body.baro.state), 'Baro is always coming or here: his visits are stepped on');
  assert.equal(typeof body.baro.until, 'number');
});
