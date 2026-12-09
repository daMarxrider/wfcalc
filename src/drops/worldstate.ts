/**
 * What is on offer right now, from DE's world state: Baro Ki'Teer's visit and stock, and Varzia's
 * Prime Resurgence rotation.
 *
 * Two readers give the same shape: `fromDeWorldState` reads DE's own file
 * (https://api.warframe.com/cdn/worldState.php, what the local server fetches) and
 * `fromWarframestat` reads WFCD's public API (api.warframestat.us), which the GitHub Pages build
 * asks because DE's file sends no CORS header. Item names come from a dictionary built from DE's
 * Public Export (tools/fetch-worldstate.ts); a name it lacks is spelled out from the internal path.
 *
 * `traderView` places a trader in time for a given moment, so a copy of the world state made
 * days ago can still estimate Baro's next visit: he usually comes every `BARO_PERIOD`, but not
 * always (weekly during some events, three weeks around TennoCon), and he arrives at 9:00 Eastern
 * time, so the UTC hour moves with US daylight saving. Such a view is marked `projected`.
 */

export interface TraderItem {
  name: string;
  /** Baro: ducats. Varzia: Regal Aya. */
  primePrice: number;
  /** Baro: credits. Varzia: Aya (relics). */
  regularPrice: number;
}

export interface Trader {
  /** Epoch milliseconds. */
  activation: number;
  expiry: number;
  location: string;
  /** What he or she sells; null when the world state lists none (Baro before he arrives). */
  items: TraderItem[] | null;
}

export interface WorldState {
  /** Where the world state was read. */
  source: string;
  fetchedAt: string;
  baro: Trader | null;
  resurgence: Trader | null;
}

/** data/worldstate.json: the copy made at the last data update, with the item names. */
export interface WorldStateData extends WorldState {
  /** Item name by Public Export path (without the "/StoreItems" segment). */
  names: Record<string, string>;
}

/** Baro usually comes every two weeks, Friday to Sunday; data/baro.json has 302 such gaps, 14 of one week and 2 of three. */
export const BARO_PERIOD = 14 * 86_400_000;

/** The relays a trader stands in, by world-state node (WFCD's warframe-worldstate-data solNodes.json). */
const RELAYS: Record<string, string> = {
  MercuryHUB: 'Larunda Relay (Mercury)', VenusHUB: 'Vesper Relay (Venus)', EarthHUB: 'Strata Relay (Earth)', SaturnHUB: 'Kronia Relay (Saturn)',
  ErisHUB: 'Kuiper Relay (Eris)', EuropaHUB: 'Leonov Relay (Europa)', PlutoHUB: 'Orcus Relay (Pluto)', TradeHUB1: "Maroo's Bazaar (Mars)",
};

/** A store path as the Public Export names it: "/Lotus/StoreItems/Weapons/..." is "/Lotus/Weapons/...". */
export const exportPath = (type: string): string => type.replace(/^\/Lotus\/StoreItems\//, '/Lotus/');

/** "MPVSevagothHydroidPrimeDualPack" as "Sevagoth Hydroid Prime Dual Pack": for items the dictionary lacks. */
export function spelledOut(type: string): string {
  const last = type.slice(type.lastIndexOf('/') + 1).replace(/^MPV(?=[A-Z])/, '');
  return last.replace(/(?<=[a-z])(?=[A-Z\d])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=\d)(?=[A-Za-z])/g, ' ');
}

export const itemName = (type: string, names: Record<string, string>): string => names[exportPath(type)] ?? spelledOut(type);

// ------------------------------------------------------------------ DE's world state

interface DeDate { $date: { $numberLong: string } }
interface DeItem { ItemType: string; PrimePrice?: number; RegularPrice?: number }
interface DeTrader { Activation: DeDate; Expiry: DeDate; Node: string; Character?: string; Manifest?: DeItem[] }
/** The part of DE's file read here. */
export interface DeWorldState { VoidTraders?: DeTrader[]; PrimeVaultTraders?: DeTrader[] }

const time = (date: DeDate): number => Number(date.$date.$numberLong);

function deTrader(raw: DeTrader | undefined, names: Record<string, string>): Trader | null {
  if (!raw) return null;
  return {
    activation: time(raw.Activation), expiry: time(raw.Expiry), location: RELAYS[raw.Node] ?? raw.Node,
    items: raw.Manifest ? raw.Manifest.map((item) => ({ name: itemName(item.ItemType, names), primePrice: item.PrimePrice ?? 0, regularPrice: item.RegularPrice ?? 0 })) : null,
  };
}

/**
 * Baro by name ("Baro'Ki Teel" in DE's file), not by place in the list: around TennoCon the list
 * can hold a second visit. Of several, the one at a regular relay.
 */
function baroOf(traders: DeTrader[]): DeTrader | undefined {
  const baros = traders.filter((trader) => /baro/i.test(trader.Character ?? ''));
  return baros.find((trader) => Object.hasOwn(RELAYS, trader.Node)) ?? baros[0];
}

/** Baro and Varzia from DE's world state file. Varzia's permanent stock (`EvergreenManifest`) is left out: only the rotation changes. */
export function fromDeWorldState(raw: DeWorldState, names: Record<string, string>, source: string, fetchedAt: string): WorldState {
  return { source, fetchedAt, baro: deTrader(baroOf(raw.VoidTraders ?? []), names), resurgence: deTrader(raw.PrimeVaultTraders?.[0], names) };
}

// ------------------------------------------------------------------ api.warframestat.us

interface WfsItem { uniqueName: string; ducats: number | null; credits: number | null }
/** /pc/voidTrader and /pc/vaultTrader as WFCD's API sends them (the fields read here). */
export interface WfsTrader { activation: string; expiry: string; location: string; inventory: WfsItem[] }

function wfsTrader(raw: WfsTrader, names: Record<string, string>): Trader {
  return {
    activation: Date.parse(raw.activation), expiry: Date.parse(raw.expiry), location: raw.location,
    // An empty inventory is how the API says Baro has not arrived.
    items: raw.inventory.length ? raw.inventory.map((item) => ({ name: itemName(item.uniqueName, names), primePrice: item.ducats ?? 0, regularPrice: item.credits ?? 0 })) : null,
  };
}

/** Baro and Varzia from WFCD's API; names from our dictionary, the same as for DE's file. */
export function fromWarframestat(traders: { baro: WfsTrader; vault: WfsTrader }, names: Record<string, string>, source: string, fetchedAt: string): WorldState {
  return { source, fetchedAt, baro: wfsTrader(traders.baro, names), resurgence: wfsTrader(traders.vault, names) };
}

// ------------------------------------------------------------------ now

export interface TraderView {
  state: 'coming' | 'here' | 'gone';
  /** When that changes: arrival while coming, departure while here; null once gone for good. */
  until: number | null;
  activation: number;
  expiry: number;
  /** null when projected: each visit is at another relay. */
  location: string | null;
  /** Stock; null when this copy of the world state does not list it. */
  items: TraderItem[] | null;
  /** An estimate: the dates are stepped on from an older visit in this copy, not read from the world state. */
  projected: boolean;
}

/**
 * Where a trader stands at `now`. With a `period` (Baro), a visit that has ended is stepped on to
 * the next one, whose stock this copy cannot know; without one (Varzia) an ended rotation is gone.
 */
export function traderView(trader: Trader, now: number, period?: number): TraderView {
  let { activation, expiry } = trader;
  const projected = period !== undefined && now >= expiry;
  if (projected) {
    const steps = Math.ceil((now - expiry + 1) / period);
    activation += steps * period;
    expiry += steps * period;
  }
  const items = projected ? null : trader.items;
  const base = { activation, expiry, location: projected ? null : trader.location, items, projected };
  if (now < activation) return { ...base, state: 'coming', until: activation };
  if (now < expiry) return { ...base, state: 'here', until: expiry };
  return { ...base, state: 'gone', until: null };
}

// ------------------------------------------------------------------ reading it live

export const WORLD_STATE_URL = 'https://api.warframe.com/cdn/worldState.php';
export const WARFRAMESTAT_URL = 'https://api.warframestat.us/pc';
const TIMEOUT = 10_000;

/** A reply that names neither trader, or gives a date that is no date, is a broken one: the copy is shown instead. */
export function checked(state: WorldState): WorldState {
  if (!state.baro && !state.resurgence) throw new Error(`${state.source}: neither Baro Ki'Teer nor Varzia in the reply`);
  for (const trader of [state.baro, state.resurgence]) {
    if (trader && !(Number.isFinite(trader.activation) && Number.isFinite(trader.expiry))) throw new Error(`${state.source}: a trader's dates could not be read`);
  }
  return state;
}

/** DE's world state file; the local server's reader (no CORS header, so not for the browser). */
export async function readDeWorldState(names: Record<string, string>): Promise<WorldState> {
  const reply = await fetch(WORLD_STATE_URL, { headers: { 'user-agent': 'wfcalc/0.1 (local server)' }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!reply.ok) throw new Error(`${WORLD_STATE_URL}: HTTP ${String(reply.status)}`);
  return checked(fromDeWorldState(await reply.json() as DeWorldState, names, WORLD_STATE_URL, new Date().toISOString()));
}

/** WFCD's API, which sends CORS headers; the GitHub Pages build's reader. No custom headers, so no preflight. */
export async function readWarframestat(names: Record<string, string>): Promise<WorldState> {
  const get = async (path: string): Promise<WfsTrader> => {
    const url = `${WARFRAMESTAT_URL}/${path}?language=en`;
    const reply = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
    if (!reply.ok) throw new Error(`${url}: HTTP ${String(reply.status)}`);
    return reply.json() as Promise<WfsTrader>;
  };
  const [baro, vault] = await Promise.all([get('voidTrader'), get('vaultTrader')]);
  return checked(fromWarframestat({ baro, vault }, names, WARFRAMESTAT_URL, new Date().toISOString()));
}
