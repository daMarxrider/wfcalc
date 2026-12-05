/**
 * Prime releases: the history, and which Warframes and weapons are likely to be primed next.
 *
 * Data is the wiki's (tools/fetch-primes.ts): every Warframe and weapon with the update that
 * introduced it and that update's date, and the same for its Prime.
 *
 * The forecast uses three things the history shows:
 *  - Order. A Prime Warframe is nearly always one of the oldest Warframes still without a Prime.
 *    `primeBacktest` counts how often: at each past release, where the primed frame stood among
 *    the unprimed ones, oldest first.
 *  - Rotation. Prime Warframes come in a male/female rhythm: two and two for years (wiki, community
 *    lore), one and one in the most recent releases. `primeRotation` reads the rhythm off the latest
 *    releases, and the forecast takes the oldest waiting frame of the sex whose turn it is.
 *  - Pace. Prime Access arrives about once a quarter; the expected dates step from the latest
 *    release by the middle gap of the last `PACE_RELEASES` releases.
 * Weapons: a frame's Prime Access usually primes weapons that were introduced in the same update
 * as the frame (its signature weapons). `primeBacktest` counts that too. Which other weapons get
 * primed is not predicted.
 */

export interface PrimeRelease {
  /** Update that introduced it, as the wiki writes it ("44.0", "32.3"). */
  version: string;
  /** That update's date, ISO. */
  date: string;
}

/** Whether the Prime's relics drop now: in the drop tables, vaulted, or never sold through relics (Excalibur Prime: Founders only). */
export type PrimeRelics = 'available' | 'vaulted' | 'never';

export interface PrimeFrame extends PrimeRelease {
  name: string;
  sex: string;
  /** Its Prime's release; absent while it has none. */
  prime?: PrimeRelease & { relics: PrimeRelics };
}

export interface PrimeItem extends PrimeRelease {
  name: string;
  /** "Primary", "Secondary", "Melee", "Arch-Gun", "Arch-Melee", "Archwing", "Companion", "Companion weapon"... */
  kind: string;
  prime?: PrimeRelease;
}

export interface PrimeData {
  source: string;
  fetchedAt: string;
  /** Every Warframe that is not itself a Prime or Umbra variant, oldest first. */
  frames: PrimeFrame[];
  /** Weapons, Archwings and companions that can have a Prime, by name. */
  items: PrimeItem[];
}

/** Releases whose gaps set the pace: three years of quarters. */
export const PACE_RELEASES = 12;
const DAY = 86_400_000;

const byDate = (a: PrimeRelease, b: PrimeRelease): number => a.date.localeCompare(b.date);
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const median = (sorted: number[]): number => (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
const addDays = (date: string, days: number): string => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
type Primed = PrimeFrame & { prime: NonNullable<PrimeFrame['prime']> };
const primedFrames = (data: PrimeData): Primed[] => data.frames.filter((frame): frame is Primed => frame.prime !== undefined).sort((a, b) => byDate(a.prime, b.prime));

export interface PrimeHistoryRow {
  frame: string;
  sex: string;
  /** The base Warframe's release. */
  released: string;
  /** The Prime's release. */
  primed: string;
  version: string;
  relics: PrimeRelics;
  /** Days from the base Warframe to its Prime. */
  waitDays: number;
  /** Where it stood among the Warframes without a Prime at its release, oldest first; 1 = the oldest. */
  rank: number;
  /** Primes of other things released in the same update; `signature` marks gear from the frame's own update. */
  with: { name: string; kind: string; signature: boolean }[];
}

/** Whether an item came out in the same update as the frame: its signature gear. */
const signatureOf = (frame: PrimeFrame, item: PrimeItem): boolean => item.version === frame.version || item.date === frame.date;

/** Where `frame` stood among the frames released before `date` that had no Prime yet, oldest first. */
function rankAt(data: PrimeData, frame: PrimeFrame, date: string): number {
  const waiting = data.frames.filter((other) => other.date < date && (!other.prime || other.prime.date >= date)).sort(byDate);
  return waiting.findIndex((other) => other.name === frame.name) + 1;
}

/** Every Prime Warframe in release order, with what was primed alongside it. */
export function primeHistory(data: PrimeData): PrimeHistoryRow[] {
  return primedFrames(data).map((frame) => ({
    frame: frame.name, sex: frame.sex, released: frame.date, primed: frame.prime.date, version: frame.prime.version, relics: frame.prime.relics,
    waitDays: daysBetween(frame.date, frame.prime.date), rank: rankAt(data, frame, frame.prime.date),
    with: data.items.filter((item) => item.prime !== undefined && (item.prime.version === frame.prime.version || item.prime.date === frame.prime.date))
      .map((item) => ({ name: item.name, kind: item.kind, signature: signatureOf(frame, item) })),
  }));
}

/** Prime items whose update primed no Warframe. */
export function standalonePrimes(data: PrimeData): (PrimeItem & { prime: PrimeRelease })[] {
  const withFrame = new Set(primedFrames(data).flatMap((frame) => [frame.prime.version, frame.prime.date]));
  return data.items.filter((item): item is PrimeItem & { prime: PrimeRelease } => item.prime !== undefined && !withFrame.has(item.prime.version) && !withFrame.has(item.prime.date))
    .sort((a, b) => byDate(a.prime, b.prime));
}

/** Days between one Prime Warframe and the next, over the last `PACE_RELEASES` releases: [middle, shortest, longest]. */
export function primePace(data: PrimeData): { days: number; shortest: number; longest: number } {
  const dates = primedFrames(data).map((frame) => frame.prime.date).slice(-(PACE_RELEASES + 1));
  const gaps = dates.slice(1).map((date, index) => daysBetween(dates[index], date)).sort((a, b) => a - b);
  return gaps.length ? { days: median(gaps), shortest: gaps[0], longest: gaps[gaps.length - 1] } : { days: 91, shortest: 91, longest: 91 };
}

/** The male/female rhythm of Prime releases: one and one, two and two, or none to be seen. */
export type PrimeRotation = 'alternating' | 'pairs' | 'none';
/** Releases the rhythm is read from. */
const ROTATION_RELEASES = 6;
const BINARY = new Set(['Male', 'Female']);
const other = (sex: string): string => (sex === 'Male' ? 'Female' : 'Male');

/**
 * The rhythm of the latest releases, read from the sexes of the Prime Warframes so far, oldest
 * first (frames that are neither male nor female are skipped): alternating if at least four of the
 * last five steps changed sex, pairs if the last six read XXYYXX or XYYXXY, else none.
 */
export function primeRotation(sexes: string[]): PrimeRotation {
  const recent = sexes.filter((sex) => BINARY.has(sex)).slice(-ROTATION_RELEASES);
  if (recent.length < ROTATION_RELEASES) return 'none';
  const changes = recent.slice(1).map((sex, index) => sex !== recent[index]);
  if (changes.filter(Boolean).length >= changes.length - 1) return 'alternating';
  // In pairs every second step changes sex.
  const paired = (offset: number): boolean => changes.every((changed, index) => changed === ((index + offset) % 2 === 1));
  return paired(0) || paired(1) ? 'pairs' : 'none';
}

/** The sex whose turn it is after these releases; '' if the rhythm does not say. */
export function sexDue(sexes: string[], rotation: PrimeRotation): string {
  const binary = sexes.filter((sex) => BINARY.has(sex));
  const last = binary[binary.length - 1] ?? '';
  if (rotation === 'none' || !last) return '';
  if (rotation === 'alternating') return other(last);
  // Pairs: the second of a pair repeats the first, then the sex changes.
  return binary[binary.length - 2] === last ? other(last) : last;
}

/**
 * The frame expected next among `waiting` (oldest first): the oldest of the sex whose turn it is.
 * A frame that is neither male nor female takes its turn by age alone, and so does the oldest
 * frame when nobody of the due sex is waiting.
 */
function nextInLine(waiting: PrimeFrame[], sexes: string[], rotation: PrimeRotation): PrimeFrame | undefined {
  if (!waiting.length) return undefined;
  const due = sexDue(sexes, rotation);
  const oldest = waiting[0];
  if (!due || !BINARY.has(oldest.sex)) return oldest;
  return waiting.find((frame) => frame.sex === due || !BINARY.has(frame.sex)) ?? oldest;
}

/** The order the waiting frames are expected to be primed in, given the releases so far. */
function lineUp(waiting: PrimeFrame[], sexes: string[], rotation: PrimeRotation): PrimeFrame[] {
  const left = [...waiting];
  const past = [...sexes];
  const order: PrimeFrame[] = [];
  for (let next = nextInLine(left, past, rotation); next; next = nextInLine(left, past, rotation)) {
    order.push(next);
    past.push(next.sex);
    left.splice(left.indexOf(next), 1);
  }
  return order;
}

export interface PrimeForecastRow {
  frame: string;
  sex: string;
  released: string;
  /** Its place in line, 1 = expected next. */
  position: number;
  /** Its place by age alone, 1 = the oldest Warframe without a Prime. */
  ageRank: number;
  /** Expected release: the latest Prime's date plus `position` times the pace. */
  expected: string;
  /** The same with every gap as short, and as long, as the recent ones got. */
  earliest: string;
  latest: string;
  /** Weapons and gear from the frame's own update that have no Prime yet. */
  releasedWith: { name: string; kind: string }[];
}

/** The Warframes without a Prime in the order they are expected to be primed: by the rotation, oldest first within it. */
export function primeForecast(data: PrimeData): PrimeForecastRow[] {
  const primed = primedFrames(data);
  if (!primed.length) return [];
  const last = primed[primed.length - 1].prime.date;
  const pace = primePace(data);
  const sexes = primed.map((frame) => frame.sex);
  const waiting = data.frames.filter((frame) => !frame.prime).sort(byDate);
  return lineUp(waiting, sexes, primeRotation(sexes)).map((frame, index) => ({
    frame: frame.name, sex: frame.sex, released: frame.date, position: index + 1, ageRank: waiting.indexOf(frame) + 1,
    expected: addDays(last, Math.round(pace.days * (index + 1))), earliest: addDays(last, pace.shortest * (index + 1)), latest: addDays(last, pace.longest * (index + 1)),
    releasedWith: data.items.filter((item) => !item.prime && signatureOf(frame, item)).map((item) => ({ name: item.name, kind: item.kind })),
  }));
}

export interface PrimeBacktest {
  /** Past releases checked: the last `releases` Prime Warframes. */
  releases: number;
  /** Share of them that were the oldest Warframe without a Prime at the time. */
  oldest: number;
  /** Share that were among the two, and the three, oldest. */
  topTwo: number;
  topThree: number;
  /** The furthest back in line a primed frame stood. */
  worstRank: number;
  /** Share the rotation rule called: the oldest waiting frame of the sex due, with the rhythm read at that time. */
  rotation: number;
  /** The rhythm the latest releases show, and the sex due next ('' if none). */
  rhythm: PrimeRotation;
  due: string;
  /** Of the releases that had gear from the frame's own update to prime, the share that primed at least one piece of it. */
  releasedWith: number;
  releasedWithReleases: number;
}

/** Whether the rotation rule, knowing only the releases before this one, named the frame that was primed. */
function rotationCalled(data: PrimeData, primed: Primed[], index: number): boolean {
  const frame = primed[index];
  const sexes = primed.slice(0, index).map((earlier) => earlier.sex);
  const waiting = data.frames.filter((entry) => entry.date < frame.prime.date && (!entry.prime || entry.prime.date >= frame.prime.date)).sort(byDate);
  return nextInLine(waiting, sexes, primeRotation(sexes))?.name === frame.name;
}

/** How the age rule, the rotation rule and the released-with rule did over the last `releases` Primes. */
export function primeBacktest(data: PrimeData, releases = 30): PrimeBacktest {
  const primed = primedFrames(data);
  const rows = primeHistory(data).slice(-releases);
  const first = primed.length - rows.length;
  const share = (count: number, of: number): number => (of ? count / of : 0);
  const within = (rank: number): number => share(rows.filter((row) => row.rank >= 1 && row.rank <= rank).length, rows.length);
  const hadGear = rows.filter((row) => {
    const frame = data.frames.find((entry) => entry.name === row.frame);
    return frame !== undefined && data.items.some((item) => signatureOf(frame, item));
  });
  const sexes = primed.map((frame) => frame.sex);
  const rhythm = primeRotation(sexes);
  return {
    releases: rows.length, oldest: within(1), topTwo: within(2), topThree: within(3), worstRank: Math.max(0, ...rows.map((row) => row.rank)),
    rotation: share(rows.filter((_, offset) => rotationCalled(data, primed, first + offset)).length, rows.length), rhythm, due: sexDue(sexes, rhythm),
    releasedWith: share(hadGear.filter((row) => row.with.some((item) => item.signature)).length, hadGear.length), releasedWithReleases: hadGear.length,
  };
}
