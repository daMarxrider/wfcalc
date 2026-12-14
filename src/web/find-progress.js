/**
 * The Find tab's status line under the progress bar (#300): the phase, a changing number, how long
 * ago the last update came, and a hint when it has been quiet for a while. An opt-in setting
 * (off by default): when it is off nothing here is created, so there are no paints and no timers.
 *
 * It paints on a phase change at once and otherwise on a slow tick; between paints only the newest
 * numbers are kept. The bar is not aria-live and neither is this line: a screen reader would
 * otherwise be told a number every second or two.
 */

/** localStorage key of the setting; '1' is on, anything else (or no storage) is off. */
export const STATUS_KEY = 'wfcalc.progressText';
/** How often the line repaints at most, in ms. */
export const PAINT_MS = 1500;
/** Quiet for this long (ms): the line adds a hint that the search is still working. */
export const STALL_MS = 15_000;

/** The setting: off unless the saved value is '1'. Storage can be missing (private windows). */
export function statusLineEnabled(storage) {
  try { return storage?.getItem(STATUS_KEY) === '1'; } catch { return false; }
}

const count = (value) => Math.round(value).toLocaleString('en-US');

/** "12,300 of 29,985 builds", or '' when the update has no numbers. */
export function formatCount({ done, total, unit }) {
  if (done === undefined || total === undefined || total <= 0) return '';
  const suffix = unit ? ` ${unit}` : '';
  return `${count(Math.min(done, total))} of ${count(total)}${suffix}`;
}

/** The line for the newest update, `quietMs` after it came in. */
export function statusText(update, quietMs) {
  const numbers = formatCount(update);
  const seconds = Math.floor(quietMs / 1000);
  const parts = [update.label, numbers, `last update ${seconds}s ago`].filter(Boolean);
  const stalled = quietMs >= STALL_MS
    ? `. No news for ${seconds}s: a big step can take a while. Stop cancels it.`
    : '';
  return parts.join(' · ') + stalled;
}

/**
 * The line's state: `update` takes every progress message, `stop` ends the timer. `paint` shows a
 * text. `now`, `every` and `cancel` are the clock and the timer, so tests can drive them.
 */
export function createStatusLine({ paint, now = () => performance.now(), every = setInterval, cancel = clearInterval }) {
  let latest = null;
  let heardAt = now();
  let timer = null;
  const show = () => { if (latest) paint(statusText(latest, now() - heardAt)); };
  return {
    update(next) {
      const changed = !latest || latest.label !== next.label;
      latest = next;
      heardAt = now();
      if (changed) show();
      timer ??= every(show, PAINT_MS);
    },
    stop() {
      if (timer !== null) cancel(timer);
      timer = null;
    },
  };
}
